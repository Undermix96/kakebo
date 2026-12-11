import { describe, expect, it } from 'vitest';
import { catalogSlots, debtPaidOn, debtState, matchingSlot, pendingForCycle, postponeIssue, postponeMonth, previousReview } from './pending.ts';
import { lastUsedAmounts } from './cycle.ts';
import type { RecurringItem } from './types.ts';
import type { CycleRecord, Debt } from './cycle-record.ts';
import type { CycleEntry } from './types.ts';

// Invented data only.
const debt = (over: Partial<Debt> = {}): Debt => ({
  id: 'd1',
  date: '2026-11-20',
  description: 'Dentista',
  amountCents: 30000,
  paidOn: null,
  note: null,
  kind: 'debt',
  accountId: 'a',
  fromMonth: null,
  byTransfer: false,
  sourceMonth: null,
  sourceEntryId: null,
  ...over,
});

const entry = (over: Partial<CycleEntry> = {}): CycleEntry => ({
  id: 'e1',
  name: 'Dentista',
  kind: 'expense',
  accountId: 'a',
  date: '2026-12-15',
  amountCents: 30000,
  state: 'pending',
  origin: 'sporadic',
  debtId: 'd1',
  ...over,
});

const cycle = (month: string, endsOn: string, entries: CycleEntry[]): CycleRecord => ({
  id: month,
  month,
  plannedOn: `${month}-11`,
  endsOn,
  status: 'confirmed',
  imported: false,
  notes: null,
  balances: [{ accountId: 'a', amountCents: 0, asOf: `${month}-11` }],
  entries,
  transfers: [],
  confirmedAt: null,
  updatedAt: '',
  updatedBy: '',
});

describe('debtState', () => {
  it('is open with nothing in the cycles', () => {
    expect(debtState(debt(), [], '2026-12-20')).toMatchObject({ status: 'open', remainingCents: 30000 });
  });

  it('is scheduled while a direct debit is ahead, and paid once its cycle is over', () => {
    const c = cycle('2026-12', '2027-01-10', [entry()]);
    expect(debtState(debt(), [c], '2026-12-20')).toMatchObject({ status: 'scheduled', scheduledCents: 30000, remainingCents: 0 });
    // Past its day but the cycle is still running: still scheduled (a debit can slip a few days).
    expect(debtState(debt(), [c], '2027-01-05').status).toBe('scheduled');
    const done = debtState(debt(), [c], '2027-01-11');
    expect(done).toMatchObject({ status: 'paid', paidCents: 30000 });
    expect(debtPaidOn(debt(), done)).toBe('2026-12-15');
  });

  it('counts a direct debit as paid when flagged as already happened', () => {
    const c = cycle('2026-12', '2027-01-10', [entry({ state: 'included_in_balance' })]);
    expect(debtState(debt(), [c], '2026-12-20').status).toBe('paid');
  });

  it('counts a transfer as paid only by its stamp, also after the cycle', () => {
    const open = cycle('2026-12', '2027-01-10', [entry({ byTransfer: true })]);
    expect(debtState(debt(), [open], '2027-02-01').status).toBe('scheduled');
    const stamped = cycle('2026-12', '2027-01-10', [entry({ byTransfer: true, paidOn: '2026-12-14' })]);
    const st = debtState(debt(), [stamped], '2026-12-20');
    expect(st.status).toBe('paid');
    expect(debtPaidOn(debt(), st)).toBe('2026-12-14');
  });

  it('keeps the rest open after an installment', () => {
    const c = cycle('2026-12', '2027-01-10', [entry({ amountCents: 10000 })]);
    expect(debtState(debt(), [c], '2027-01-20')).toMatchObject({ status: 'open', paidCents: 10000, remainingCents: 20000 });
    expect(debtState(debt(), [c], '2026-12-20')).toMatchObject({ status: 'open', scheduledCents: 10000, remainingCents: 20000 });
  });

  it('ignores excluded (postponed) entries and follows a manual stamp', () => {
    const c = cycle('2026-12', '2027-01-10', [entry({ state: 'excluded', postponedDebtId: 'd1' })]);
    expect(debtState(debt(), [c], '2027-01-20').status).toBe('open');
    expect(debtState(debt({ paidOn: '2026-12-01' }), [c], '2027-01-20')).toMatchObject({ status: 'paid', remainingCents: 0 });
  });
});

describe('debtState, edge cases', () => {
  it('counts a transfer flagged as already in the balance as paid, even without a stamp', () => {
    const c = cycle('2026-12', '2027-01-10', [entry({ byTransfer: true, state: 'included_in_balance' })]);
    expect(debtState(debt(), [c], '2026-12-20').status).toBe('paid');
  });

  it('reopens the row of an expense that was ignored, unless it was paid after all', () => {
    const ignored = cycle('2026-12', '2027-01-10', [entry({ byTransfer: true, ignored: true })]);
    expect(debtState(debt(), [ignored], '2027-01-20')).toMatchObject({ status: 'open', remainingCents: 30000 });
    expect(pendingForCycle([debt()], [ignored], '2027-01', '2027-01-20')).toHaveLength(1);
    const paid = cycle('2026-12', '2027-01-10', [entry({ byTransfer: true, ignored: true, paidOn: '2026-12-14' })]);
    expect(debtState(debt(), [paid], '2027-01-20').status).toBe('paid');
    // Marked later as already in the balance, or as a direct debit: it counts again.
    for (const over of [{ byTransfer: true, state: 'included_in_balance' as const }, { byTransfer: false }]) {
      const c = cycle('2026-12', '2027-01-10', [entry({ ...over, ignored: true })]);
      expect(debtState(debt(), [c], '2027-01-20').status).toBe('paid');
    }
  });

  it('proposes a postponed installment again after it was ignored', () => {
    const nov = cycle('2026-11', '2026-12-10', [entry({ amountCents: 10000, state: 'excluded', postponedDebtId: 'd1' })]);
    const dec = cycle('2026-12', '2027-01-10', [entry({ amountCents: 10000, byTransfer: true, ignored: true })]);
    const [p] = pendingForCycle([debt({ kind: 'planned', fromMonth: '2026-12' })], [dec, nov], '2027-01', '2027-01-11');
    expect(p).toMatchObject({ proposedCents: 10000 });
  });

  it('does not settle a direct debit of a draft just because its month is over', () => {
    const c = { ...cycle('2026-12', '2027-01-10', [entry()]), status: 'draft' as const };
    expect(debtState(debt(), [c], '2027-02-01').status).toBe('scheduled');
  });
});

describe('pendingForCycle', () => {
  it('proposes only the installment that was postponed, not the whole debt', () => {
    const c = cycle('2026-12', '2027-01-10', [entry({ amountCents: 10000, state: 'excluded', postponedDebtId: 'd1' })]);
    const [p] = pendingForCycle([debt({ kind: 'planned', fromMonth: '2027-01' })], [c], '2027-01', '2027-01-11');
    expect(p).toMatchObject({ due: true, proposedCents: 10000 });
    expect(p!.state.remainingCents).toBe(30000);
    // Once January has taken it, February proposes what is left, not the old installment.
    const jan = cycle('2027-01', '2027-02-10', [entry({ amountCents: 10000, date: '2027-01-15' })]);
    expect(pendingForCycle([debt({ kind: 'planned', fromMonth: '2027-01' })], [jan, c], '2027-02', '2027-02-11')[0]).toMatchObject({ proposedCents: 20000 });
  });

  it('proposes rows with something left, the ones meant for this month first', () => {
    const debts = [
      debt({ id: 'old', date: '2026-01-01' }),
      debt({ id: 'jan', kind: 'planned', fromMonth: '2027-01' }),
      debt({ id: 'dec', kind: 'planned', fromMonth: '2026-12' }),
      debt({ id: 'paid', paidOn: '2026-11-30' }),
    ];
    const list = pendingForCycle(debts, [], '2026-12', '2026-12-11');
    expect(list.map((p) => [p.debt.id, p.due])).toEqual([
      ['dec', true],
      ['old', false],
      ['jan', false],
    ]);
  });

  it('leaves out the cycle being planned, so its own entries can be edited', () => {
    const c = cycle('2026-12', '2027-01-10', [entry()]);
    expect(pendingForCycle([debt()], [c], '2026-12', '2026-12-11')).toHaveLength(1);
    expect(pendingForCycle([debt()], [c], '2027-01', '2026-12-11')).toHaveLength(0);
  });
});

describe('postponing', () => {
  it('only takes expenses still to pay, with an amount', () => {
    expect(postponeIssue(entry())).toBeNull();
    expect(postponeIssue(entry({ kind: 'income' }))).not.toBeNull();
    expect(postponeIssue(entry({ origin: 'past_movement' }))).not.toBeNull();
    expect(postponeIssue(entry({ state: 'included_in_balance' }))).not.toBeNull();
    expect(postponeIssue(entry({ byTransfer: true, paidOn: '2026-12-01' }))).not.toBeNull();
    expect(postponeIssue(entry({ amountCents: null }))).not.toBeNull();
    expect(postponeIssue(entry({ amountCents: 0 }))).not.toBeNull();
  });

  it('goes to the next cycle month, or to no month among the debts', () => {
    expect(postponeMonth('2026-12', 'next')).toBe('2027-01');
    expect(postponeMonth('2026-12', 'debts')).toBeNull();
  });

  it('asks about unstamped transfers of the previous cycle and offers the other expenses', () => {
    const prev = cycle('2026-11', '2026-12-10', [
      entry({ id: 'tr', byTransfer: true, debtId: null }),
      entry({ id: 'stamped', byTransfer: true, paidOn: '2026-11-20', debtId: null }),
      entry({ id: 'ign', byTransfer: true, ignored: true, debtId: null }),
      entry({ id: 'dd', debtId: null }),
      entry({ id: 'gone', state: 'excluded', postponedDebtId: 'x', debtId: null }),
      entry({ id: 'env', debtId: null }),
      entry({ id: 'inc', kind: 'income', debtId: null }),
    ]);
    const r = previousReview(prev, (e) => e.id === 'env');
    expect(r.unstamped.map((e) => e.id)).toEqual(['tr']);
    expect(r.others.map((e) => e.id)).toEqual(['dd']);
  });
});

describe('the calendar', () => {
  it('no longer shows a row paid through a cycle as open', async () => {
    const { monthCalendar } = await import('./reminders.ts');
    const c = cycle('2026-12', '2027-01-10', [entry({ byTransfer: true, paidOn: '2026-12-14' })]);
    const src = { items: [], events: [], debts: [debt()], cycles: [c], today: '2026-12-20' };
    expect(monthCalendar('2026-11', src).filter((i) => i.type === 'debt')).toEqual([]);
  });

  it('shows an expense to plan "in the month" it is meant for, a debt on its day', async () => {
    const { monthCalendar } = await import('./reminders.ts');
    const debts = [debt({ id: 'p', kind: 'planned', fromMonth: '2027-01', date: '2026-11-20' }), debt({ id: 'd', date: '2026-11-20' })];
    const src = { items: [], events: [], debts };
    expect(monthCalendar('2027-01', src).map((i) => [i.refId, i.date])).toEqual([['p', null]]);
    expect(monthCalendar('2026-11', src).map((i) => [i.refId, i.date])).toEqual([['d', '2026-11-20']]);
  });
});

describe('filling a calendar entry (D39)', () => {
  const slot = (over: Partial<CycleEntry> = {}) =>
    entry({ id: 'cat', name: 'Tassa rifiuti', origin: 'catalog', recurringItemId: 'i1', amountCents: null, debtId: null, ...over });

  it('offers only catalog expenses with no amount and no row of their own', () => {
    const entries = [
      slot(),
      slot({ id: 'has-amount', amountCents: 100 }),
      slot({ id: 'taken', debtId: 'd9' }),
      slot({ id: 'out', state: 'excluded' }),
      slot({ id: 'in-balance', state: 'included_in_balance' }),
      slot({ id: 'inc', kind: 'income' }),
      slot({ id: 'env' }),
      entry({ id: 'spor', amountCents: null, debtId: null }),
    ];
    expect(catalogSlots(entries, (e) => e.id === 'env').map((e) => e.id)).toEqual(['cat']);
  });

  it('proposes the slot with the same name, ignoring case and spaces', () => {
    const slots = [slot({ id: 'b', date: '2026-12-20' }), slot({ id: 'a', date: '2026-12-16' }), slot({ id: 'x', name: 'Luce' })];
    expect(matchingSlot({ description: '  tassa   RIFIUTI ' }, slots)?.id).toBe('a');
    expect(matchingSlot({ description: 'Gas' }, slots)).toBeUndefined();
  });

  it('a filled slot schedules the row, then pays it once its cycle is over', () => {
    const filled = slot({ amountCents: 30000, debtId: 'd1' });
    expect(debtState(debt(), [cycle('2026-12', '2027-01-10', [filled])], '2026-12-20')).toMatchObject({ status: 'scheduled', remainingCents: 0 });
    expect(debtState(debt(), [cycle('2026-12', '2027-01-10', [filled])], '2027-01-11')).toMatchObject({ status: 'paid' });
  });

  it('the amount of a filled slot does not become the next proposal of a "last amount" item', () => {
    const item = { id: 'i1', kind: 'expense', name: 'Tassa rifiuti', accountId: 'a', day: 16, schedule: { type: 'monthly' }, amountMode: 'last', amountCents: null } as unknown as RecurringItem;
    expect(lastUsedAmounts([item], [slot({ amountCents: 30000, debtId: 'd1' })]).size).toBe(0);
    expect(lastUsedAmounts([item], [slot({ amountCents: 30000 })]).get('i1')).toBe(30000);
  });
});
