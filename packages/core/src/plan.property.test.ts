import fc from 'fast-check';
import { describe, it } from 'vitest';
import { addDays } from './dates.ts';
import { planCycle, type PlanInput } from './plan.ts';
import { checkInvariants } from './test-utils.ts';
import type { CycleEntry } from './types.ts';

const TODAY = '2026-11-10';
const END = '2026-12-10';
const DAYS = 31;

/** Random cycles: 2–5 accounts, margins, balances (some dated before today), entries, options. */
const arbInput: fc.Arbitrary<PlanInput> = fc
  .integer({ min: 2, max: 5 })
  .chain((nAccounts) => {
    const ids = Array.from({ length: nAccounts }, (_, i) => `acc${i}`);
    const accountId = fc.constantFrom(...ids);
    const entry = fc.record({
      accountId,
      offset: fc.integer({ min: -5, max: DAYS }),
      income: fc.boolean(),
      amount: fc.integer({ min: 1, max: 300_000 }),
      state: fc.constantFrom('pending', 'pending', 'pending', 'included_in_balance', 'excluded'),
    });
    return fc.record({
      ids: fc.constant(ids),
      margins: fc.array(fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 20_000 })), {
        minLength: nAccounts,
        maxLength: nAccounts,
      }),
      balances: fc.array(fc.integer({ min: -50_000, max: 300_000 }), { minLength: nAccounts, maxLength: nAccounts }),
      asOfOffsets: fc.array(fc.integer({ min: -5, max: 0 }), { minLength: nAccounts, maxLength: nAccounts }),
      entries: fc.array(entry, { maxLength: 30 }),
      rounding: fc.constantFrom(0, 0, 100, 500, 1000),
      lead: fc.constantFrom(0, 1, 1, 2),
      leftover: fc.option(fc.integer({ min: 0, max: nAccounts - 1 })),
    });
  })
  .map(({ ids, margins, balances, asOfOffsets, entries, rounding, lead, leftover }) => ({
    accounts: ids.map((id, i) => ({
      id,
      name: id,
      sort: i,
      marginCents: margins[i]!,
      receivesLeftover: leftover === i,
    })),
    balances: ids.map((id, i) => ({ accountId: id, amountCents: balances[i]!, asOf: addDays(TODAY, asOfOffsets[i]!) })),
    entries: entries.map(
      (e, k): CycleEntry => ({
        id: `e${k}`,
        name: `e${k}`,
        kind: e.income ? 'income' : 'expense',
        accountId: e.accountId,
        date: addDays(TODAY, e.offset),
        amountCents: e.amount,
        state: e.state as CycleEntry['state'],
        origin: 'catalog',
      }),
    ),
    today: TODAY,
    end: END,
    options: { roundingCents: rounding, leadDays: lead },
  }));

describe('planCycle invariants (property-based)', () => {
  it('holds on random cycles', () => {
    fc.assert(
      fc.property(arbInput, (input) => {
        checkInvariants(input, planCycle(input));
      }),
      { numRuns: 400 },
    );
  });

  it('is deterministic', () => {
    fc.assert(
      fc.property(arbInput, (input) => {
        const a = JSON.stringify(planCycle(input));
        const b = JSON.stringify(planCycle(structuredClone(input)));
        if (a !== b) throw new Error('two runs differ');
      }),
      { numRuns: 50 },
    );
  });
});

// §13 phase 5c: expenses paid by a transfer, stamped with the day they were paid.
describe('expenses paid by a transfer (property-based)', () => {
  /** Some expenses flagged, some of those stamped on a day of the cycle. */
  const arbStamped = arbInput.chain((input) =>
    fc
      .array(fc.record({ flag: fc.boolean(), stamp: fc.option(fc.integer({ min: -5, max: DAYS })) }), {
        minLength: input.entries.length,
        maxLength: input.entries.length,
      })
      .map((marks) => ({
        input,
        stamped: {
          ...input,
          entries: input.entries.map((e, k): CycleEntry => {
            const m = marks[k]!;
            if (e.kind !== 'expense' || !m.flag) return e;
            return { ...e, byTransfer: true, ...(m.stamp == null ? {} : { paidOn: addDays(TODAY, m.stamp) }) };
          }),
        },
      })),
  );

  /** The plan without the row fields that only say where a row comes from. */
  const numbers = (p: ReturnType<typeof planCycle>) =>
    JSON.stringify({
      ...p,
      projection: p.projection.map(({ balances, totalCents, date, amountCents, type }) => ({ balances, totalCents, date, amountCents, type })),
    });

  it('changes nothing while no expense is stamped', () => {
    fc.assert(
      fc.property(arbStamped, ({ input, stamped }) => {
        const unstamped = { ...stamped, entries: stamped.entries.map(({ paidOn: _p, ...e }) => e) };
        if (JSON.stringify(planCycle(input)) !== JSON.stringify(planCycle(unstamped))) throw new Error('the flag alone changed the plan');
      }),
      { numRuns: 200 },
    );
  });

  it('counts a stamped expense exactly as if it were dated on the day it was paid', () => {
    fc.assert(
      fc.property(arbStamped, ({ stamped }) => {
        const moved = { ...stamped, entries: stamped.entries.map(({ paidOn, ...e }) => (paidOn ? { ...e, date: paidOn } : e)) };
        if (numbers(planCycle(stamped)) !== numbers(planCycle(moved))) throw new Error('a stamp is not the same as the paid day');
      }),
      { numRuns: 300 },
    );
  });

  it('keeps the invariants with stamped expenses', () => {
    fc.assert(
      fc.property(arbStamped, ({ stamped }) => {
        checkInvariants(stamped, planCycle(stamped));
      }),
      { numRuns: 300 },
    );
  });
});

// D41: the leftover account holds only the leftover.
describe('the leftover account (property-based, D41)', () => {
  const withLeftover = arbInput.filter((i) => i.accounts.some((a) => a.receivesLeftover));

  it('never sends later money that it already holds: what leaves it after a day arrives after that day', () => {
    fc.assert(
      fc.property(withLeftover, (raw) => {
        // Exact cents: with rounding an installment may wait for a round figure.
        const input = { ...raw, options: { ...raw.options, roundingCents: 0 } };
        const plan = planCycle(input);
        const l = input.accounts.find((a) => a.receivesLeftover)!.id;
        const asOf = input.balances.find((b) => b.accountId === l)!.asOf;
        for (let d = input.today; d < input.end; d = addDays(d, 1)) {
          const out = plan.transfers
            .filter((t) => t.kind === 'cover' && t.fromAccountId === l && t.date > d)
            .reduce((s, t) => s + t.amountCents, 0);
          if (out === 0) continue;
          const inTransfers = plan.transfers.filter((t) => t.toAccountId === l && t.date > d).reduce((s, t) => s + t.amountCents, 0);
          const incomes = input.entries
            .filter((e) => e.accountId === l && e.kind === 'income' && e.state === 'pending' && e.amountCents != null)
            .filter((e) => (e.date > asOf ? e.date : asOf) > d && e.date <= input.end)
            .reduce((s, e) => s + e.amountCents!, 0);
          if (out > inTransfers + incomes) throw new Error(`${l} sends ${out} after ${d} but receives ${inTransfers + incomes}`);
        }
      }),
      { numRuns: 400 },
    );
  });

  it('is never offered another account\'s leftover before it covers someone itself', () => {
    fc.assert(
      fc.property(withLeftover, (raw) => {
        // Exact cents: rounding up a transfer can over-cover an account by a few cents,
        // which then come back as leftover.
        const input = { ...raw, options: { ...raw.options, roundingCents: 0 } };
        const plan = planCycle(input);
        const l = input.accounts.find((a) => a.receivesLeftover)!.id;
        const lastOut = plan.transfers.filter((t) => t.kind === 'cover' && t.fromAccountId === l).at(-1)?.date;
        if (!lastOut) return;
        const early = plan.leftover.suggestions.find((s) => s.date <= lastOut);
        if (early) throw new Error(`leftover of ${early.fromAccountId} offered on ${early.date}, ${l} covers until ${lastOut}`);
      }),
      { numRuns: 400 },
    );
  });
});
