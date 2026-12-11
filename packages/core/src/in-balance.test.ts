import { describe, expect, it } from 'vitest';
import { planStoredCycle, fixedTransfersOf, type StoredTransfer } from './cycle-record.ts';
import type { Account, CycleEntry } from './types.ts';

// Two invented accounts: A pays B 300 € on the 5th; the planning is updated on the 11th.
const accounts: Account[] = [
  { id: 'a', name: 'A', sort: 0, marginCents: 0, receivesLeftover: true },
  { id: 'b', name: 'B', sort: 1, marginCents: 0, receivesLeftover: false },
];
const transfer: StoredTransfer = {
  id: 't1',
  fromAccountId: 'a',
  toAccountId: 'b',
  amountCents: 30000,
  date: '2026-12-04',
  dueDate: '2026-12-05',
  doneOn: '2026-12-05',
  coversEntryIds: [],
};
const entries: CycleEntry[] = [
  { id: 'rent', name: 'Affitto', kind: 'expense', accountId: 'b', date: '2026-12-20', amountCents: 50000, state: 'pending', origin: 'catalog' },
];
const base = { plannedOn: '2026-12-11', endsOn: '2026-12-31', entries, transfers: [transfer] };

describe('stamped transfers already in the balances', () => {
  it('does not apply again a transfer made before both balance dates', () => {
    const balances = [
      { accountId: 'a', amountCents: 70000, asOf: '2026-12-11' },
      { accountId: 'b', amountCents: 30000, asOf: '2026-12-11' },
    ];
    const plan = planStoredCycle({ ...base, status: 'confirmed', balances }, accounts);
    expect(plan.daily[0]!.balances).toEqual({ a: 70000, b: 30000 });
    expect(plan.projection.some((r) => r.type === 'transfer')).toBe(false);
    // The draft suggests what B still needs, counting from the real balance.
    const draft = planStoredCycle({ ...base, status: 'draft', balances }, accounts);
    expect(draft.transfers.reduce((s, t) => s + t.amountCents, 0)).toBe(20000);
  });

  it('applies only the leg of the account whose balance is older', () => {
    const balances = [
      { accountId: 'a', amountCents: 100000, asOf: '2026-12-01' },
      { accountId: 'b', amountCents: 30000, asOf: '2026-12-11' },
    ];
    const plan = planStoredCycle({ ...base, status: 'confirmed', balances }, accounts);
    const day = (d: string) => plan.daily.find((x) => x.date === d)!.balances;
    expect(day('2026-12-04')).toEqual({ a: 100000, b: 30000 });
    expect(day('2026-12-05')).toEqual({ a: 70000, b: 30000 });
    const row = plan.projection.find((r) => r.type === 'transfer');
    expect(row).toMatchObject({ inBalanceOf: ['b'], balances: { a: 70000, b: 30000 } });
  });

  it('on the balance day counts it as in the balance only when flagged', () => {
    const balances = [
      { accountId: 'a', amountCents: 70000, asOf: '2026-12-05' },
      { accountId: 'b', amountCents: 30000, asOf: '2026-12-05' },
    ];
    expect(fixedTransfersOf([transfer], '2026-12-05', balances)[0]!.inBalanceOf).toBeUndefined();
    expect(fixedTransfersOf([{ ...transfer, inBalance: true }], '2026-12-05', balances)[0]!.inBalanceOf).toEqual(['a', 'b']);
    const flagged = planStoredCycle({ ...base, status: 'confirmed', balances, transfers: [{ ...transfer, inBalance: true }] }, accounts);
    expect(flagged.daily.at(-1)!.balances).toEqual({ a: 70000, b: -20000 });
  });

  it('keeps the old behaviour without balances or for transfers stamped after them', () => {
    const balances = [
      { accountId: 'a', amountCents: 100000, asOf: '2026-12-01' },
      { accountId: 'b', amountCents: 0, asOf: '2026-12-01' },
    ];
    expect(fixedTransfersOf([transfer], '2026-12-01')[0]!.inBalanceOf).toBeUndefined();
    expect(fixedTransfersOf([transfer], '2026-12-01', balances)[0]!.inBalanceOf).toBeUndefined();
    expect(fixedTransfersOf([{ ...transfer, doneOn: null }], '2026-12-01', balances)[0]!.inBalanceOf).toBeUndefined();
  });
});
