import { describe, expect, it } from 'vitest';
import {
  catalogImportSchema,
  cycleBounds,
  debtState,
  generateCycleEntries,
  planCycle,
  planStoredCycle,
  fixedTransfersOf,
  withDefaultStates,
  type CycleDraft,
  type CycleEntry,
} from '@kakebo/core';
import example from '../fixtures/catalog.example.json' with { type: 'json' };
import { CatalogStore, StoreError } from './catalog-store.ts';
import { CycleStore } from './cycle-store.ts';
import { openDatabase } from './open.ts';

// "In sospeso", postponing and the update during the cycle. Invented data only.
const BY = 'test@example.com';
const MONTH = '2026-11';
const TODAY = '2026-11-10';

function fill() {
  const opened = openDatabase({ file: ':memory:' });
  const catalog = new CatalogStore(opened.db);
  catalog.importCatalog(catalogImportSchema.parse(example), BY);
  const accounts = catalog.listAccounts();
  const items = catalog.listItems();
  const bounds = cycleBounds(MONTH, TODAY);
  const balances = accounts.map((a, i) => ({ accountId: a.id, amountCents: i === 0 ? 30000 : 0, asOf: TODAY }));
  const sporadic: CycleEntry = {
    id: 'sporadica-1',
    name: 'Visita',
    kind: 'expense',
    accountId: accounts[0]!.id,
    date: '2026-11-22',
    amountCents: 12000,
    state: 'pending',
    origin: 'sporadic',
  };
  const entries = [...withDefaultStates(generateCycleEntries(items, bounds).entries, balances), sporadic];
  const draft: CycleDraft = { plannedOn: TODAY, endsOn: bounds.end, balances, entries };
  return { ...opened, catalog, cycles: new CycleStore(opened.db), accounts, items, draft };
}

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof StoreError ? e.code : String(e);
  }
  return 'ok';
};

function confirmed(f: ReturnType<typeof fill>) {
  f.cycles.saveDraft(MONTH, f.draft, BY);
  const plan = planCycle({ accounts: f.accounts, balances: f.draft.balances, entries: f.draft.entries, today: TODAY, end: f.draft.endsOn });
  return f.cycles.confirm(MONTH, { transfers: plan.transfers }, BY).cycle;
}

describe('debts with the new fields', () => {
  it('creates, edits and reads a sporadic expense to plan', () => {
    const f = fill();
    const a = f.accounts[1]!.id;
    const d = f.cycles.createDebt({ date: '2026-12-05', description: 'Gomme', amountCents: 40000, kind: 'planned', accountId: a, fromMonth: '2027-01', byTransfer: true }, BY);
    expect(d).toMatchObject({ kind: 'planned', accountId: a, fromMonth: '2027-01', byTransfer: true, sourceMonth: null });
    const e = f.cycles.updateDebt(d.id, { fromMonth: null, accountId: null, kind: 'debt' }, BY);
    expect(e).toMatchObject({ kind: 'debt', accountId: null, fromMonth: null });
    // Old-style debts read with the defaults.
    expect(f.cycles.createDebt({ date: '2026-12-05', description: 'Mensa', amountCents: 1000 }, BY)).toMatchObject({ kind: 'debt', byTransfer: false });
  });

  it('is brought into a cycle by an entry and cannot be deleted while there', () => {
    const f = fill();
    const d = f.cycles.createDebt({ date: '2026-11-01', description: 'Dentista', amountCents: 30000 }, BY);
    const part: CycleEntry = { id: 'sosp-1', name: 'Dentista', kind: 'expense', accountId: f.accounts[0]!.id, date: '2026-11-20', amountCents: 10000, state: 'pending', origin: 'sporadic', debtId: d.id };
    const c = f.cycles.saveDraft(MONTH, { ...f.draft, entries: [...f.draft.entries, part] }, BY);
    expect(c.entries.find((e) => e.id === 'sosp-1')?.debtId).toBe(d.id);
    expect(debtState(d, [c], TODAY)).toMatchObject({ status: 'open', scheduledCents: 10000, remainingCents: 20000 });
    expect(code(() => f.cycles.deleteDebt(d.id))).toBe('conflict');
    // An unknown row is refused.
    expect(code(() => f.cycles.saveDraft(MONTH, { ...f.draft, entries: [{ ...part, debtId: 'nessuno' }] }, BY))).toBe('invalid');
  });
});

describe('postponing an entry', () => {
  it('moves an expense of a confirmed cycle to the next one, leaving it excluded', () => {
    const f = fill();
    const c = confirmed(f);
    const before = c.transfers.length;
    const { cycle, debt } = f.cycles.postponeEntry(MONTH, 'sporadica-1', 'next', BY);
    expect(cycle.status).toBe('confirmed');
    expect(cycle.transfers).toHaveLength(before);
    expect(cycle.entries.find((e) => e.id === 'sporadica-1')).toMatchObject({ state: 'excluded', postponedDebtId: debt.id });
    expect(debt).toMatchObject({ kind: 'planned', fromMonth: '2026-12', amountCents: 12000, sourceMonth: MONTH, sourceEntryId: 'sporadica-1', accountId: f.accounts[0]!.id });
    // Touched after its confirmation (Oggi proposes to recompute).
    expect(cycle.updatedAt > cycle.confirmedAt!).toBe(true);
    // Twice: refused.
    expect(code(() => f.cycles.postponeEntry(MONTH, 'sporadica-1', 'debts', BY))).toBe('invalid');
  });

  it('sends an entry that came from a row back to that row', () => {
    const f = fill();
    const d = f.cycles.createDebt({ date: '2026-11-01', description: 'Dentista', amountCents: 30000 }, BY);
    const e: CycleEntry = { id: 'sosp-1', name: 'Dentista', kind: 'expense', accountId: f.accounts[0]!.id, date: '2026-11-20', amountCents: 30000, state: 'pending', origin: 'sporadic', debtId: d.id };
    f.cycles.saveDraft(MONTH, { ...f.draft, entries: [...f.draft.entries, e] }, BY);
    const r = f.cycles.postponeEntry(MONTH, 'sosp-1', 'next', BY);
    expect(r.debt.id).toBe(d.id);
    expect(r.debt).toMatchObject({ kind: 'planned', fromMonth: '2026-12' });
    expect(f.cycles.listDebts()).toHaveLength(1);
    expect(debtState(r.debt, [r.cycle], TODAY).status).toBe('open');
  });

  it('refuses incomes, envelopes, stamped payments and entries without an amount', () => {
    const f = fill();
    const income = f.draft.entries.find((e) => e.kind === 'income' && e.state === 'pending')!;
    const envelope = f.draft.entries.find((e) => f.items.find((i) => i.id === e.recurringItemId)?.envelope && e.state === 'pending')!;
    const missing: CycleEntry = { id: 'senza', name: 'Senza', kind: 'expense', accountId: f.accounts[0]!.id, date: '2026-11-25', amountCents: null, state: 'pending', origin: 'sporadic' };
    f.cycles.saveDraft(MONTH, { ...f.draft, entries: [...f.draft.entries, missing] }, BY);
    expect(code(() => f.cycles.postponeEntry(MONTH, income.id, 'next', BY))).toBe('invalid');
    expect(code(() => f.cycles.postponeEntry(MONTH, envelope.id, 'next', BY))).toBe('invalid');
    expect(code(() => f.cycles.postponeEntry(MONTH, 'senza', 'next', BY))).toBe('invalid');
    expect(code(() => f.cycles.postponeEntry(MONTH, 'nessuna', 'next', BY))).toBe('not_found');
  });

  it('can leave an unstamped expense as it is', () => {
    const f = fill();
    confirmed(f);
    expect(f.cycles.setEntryIgnored(MONTH, 'sporadica-1', true, BY).entries.find((e) => e.id === 'sporadica-1')?.ignored).toBe(true);
    expect(f.cycles.setEntryIgnored(MONTH, 'sporadica-1', false, BY).entries.find((e) => e.id === 'sporadica-1')?.ignored).toBeUndefined();
  });
});

describe('deleting a row', () => {
  it('leaves the cycle that postponed to it still editable', () => {
    const f = fill();
    confirmed(f);
    const { debt } = f.cycles.postponeEntry(MONTH, 'sporadica-1', 'next', BY);
    f.cycles.deleteDebt(debt.id);
    const c = f.cycles.reopen(MONTH, BY);
    const e = c.entries.find((x) => x.id === 'sporadica-1')!;
    expect(e.state).toBe('excluded');
    expect(e.postponedDebtId).toBeUndefined();
    expect(code(() => f.cycles.saveDraft(MONTH, { ...f.draft, entries: c.entries }, BY))).toBe('ok');
  });

  it('is allowed once the only entry holding the row has been ignored', () => {
    const f = fill();
    const d = f.cycles.createDebt({ date: '2026-11-01', description: 'Dentista', amountCents: 30000 }, BY);
    const e: CycleEntry = { id: 'sosp-1', name: 'Dentista', kind: 'expense', accountId: f.accounts[0]!.id, date: '2026-11-20', amountCents: 30000, state: 'pending', origin: 'sporadic', debtId: d.id, byTransfer: true };
    f.cycles.saveDraft(MONTH, { ...f.draft, entries: [...f.draft.entries, e] }, BY);
    expect(code(() => f.cycles.deleteDebt(d.id))).toBe('conflict');
    f.cycles.setEntryIgnored(MONTH, 'sosp-1', true, BY);
    // Paid after all (already in the balance): the row is held again.
    f.cycles.saveDraft(MONTH, { ...f.draft, entries: [...f.draft.entries, { ...e, ignored: true, state: 'included_in_balance' }] }, BY);
    expect(code(() => f.cycles.deleteDebt(d.id))).toBe('conflict');
    f.cycles.saveDraft(MONTH, { ...f.draft, entries: [...f.draft.entries, { ...e, ignored: true }] }, BY);
    expect(code(() => f.cycles.deleteDebt(d.id))).toBe('ok');
  });

  it('refuses a row on an account that does not exist', () => {
    const f = fill();
    const d = { date: '2026-11-01', description: 'Dentista', amountCents: 100 };
    expect(code(() => f.cycles.createDebt({ ...d, accountId: 'nessuno' }, BY))).toBe('invalid');
    const ok = f.cycles.createDebt(d, BY);
    expect(code(() => f.cycles.updateDebt(ok.id, { accountId: 'nessuno' }, BY))).toBe('invalid');
  });
});

describe('updating during the cycle', () => {
  it('keeps the transfers to do until the new confirmation, which replaces them', () => {
    const f = fill();
    const c = confirmed(f);
    expect(c.transfers.length).toBeGreaterThan(1);
    const [first] = c.transfers;
    f.cycles.setTransferDone(first!.id, '2026-11-12', BY);
    const draft = f.cycles.reopen(MONTH, BY);
    expect(draft.transfers).toHaveLength(c.transfers.length);
    // Not discarded while it carries a stamp.
    expect(code(() => f.cycles.deleteDraft(MONTH))).toBe('conflict');
    const again = f.cycles.confirm(MONTH, { transfers: [] }, BY).cycle;
    expect(again.transfers.map((t) => t.id)).toEqual([first!.id]);
  });

  it('flags a transfer stamped on the balance day as in the balance, and its plan counts it once', () => {
    const f = fill();
    const c = confirmed(f);
    const t = c.transfers[0]!;
    expect(code(() => f.cycles.setTransfer(t.id, { inBalance: true }, BY))).toBe('ok');
    // Without a stamp it cannot be in a balance.
    expect(f.cycles.getCycle(MONTH).transfers.find((x) => x.id === t.id)?.inBalance).toBeUndefined();
    f.cycles.setTransfer(t.id, { doneOn: '2026-11-15', inBalance: true }, BY);
    const stamped = f.cycles.getCycle(MONTH);
    expect(stamped.transfers.find((x) => x.id === t.id)).toMatchObject({ doneOn: '2026-11-15', inBalance: true });

    // Updated with balances read on the 15th, which already include it: both legs are in them.
    const balances = f.draft.balances.map((b) => ({ ...b, asOf: '2026-11-15' }));
    const fixed = fixedTransfersOf(stamped.transfers.filter((x) => x.id === t.id), '2026-11-15', balances);
    expect(fixed[0]!.inBalanceOf?.sort()).toEqual([t.fromAccountId, t.toAccountId].sort());
    const replay = planStoredCycle({ ...stamped, balances, plannedOn: '2026-11-15', transfers: stamped.transfers.filter((x) => x.id === t.id) }, f.accounts);
    expect(replay.projection.some((r) => r.type === 'transfer')).toBe(false);
    // Removing the stamp clears the flag.
    expect(f.cycles.setTransfer(t.id, { doneOn: null }, BY).transfers.find((x) => x.id === t.id)?.inBalance).toBeUndefined();
  });
});

describe('a row filling a calendar entry with no amount (D39)', () => {
  it('schedules the row and leaves the catalog amount alone on confirmation', () => {
    const f = fill();
    const month = '2026-12';
    const today = '2026-12-10';
    const bounds = cycleBounds(month, today);
    const balances = f.accounts.map((a) => ({ accountId: a.id, amountCents: 100000, asOf: today }));
    const tax = f.items.find((i) => i.name === 'Tassa rifiuti')!;
    expect(tax).toMatchObject({ amountMode: 'last', amountCents: null });
    const d = f.cycles.createDebt({ date: '2026-12-16', description: 'Tassa rifiuti', amountCents: 18750, kind: 'planned', fromMonth: month }, BY);
    const generated = withDefaultStates(generateCycleEntries(f.items, bounds).entries, balances);
    const entries = generated.map((e) => (e.recurringItemId === tax.id ? { ...e, amountCents: 18750, debtId: d.id } : e));
    expect(entries.filter((e) => e.debtId === d.id)).toHaveLength(1);
    const draft: CycleDraft = { plannedOn: today, endsOn: bounds.end, balances, entries };
    f.cycles.saveDraft(month, draft, BY);
    const plan = planCycle({ accounts: f.accounts, balances, entries, today, end: bounds.end });
    const c = f.cycles.confirm(month, { transfers: plan.transfers }, BY).cycle;
    expect(debtState(d, [c], today)).toMatchObject({ status: 'scheduled', remainingCents: 0 });
    expect(f.catalog.listItems().find((i) => i.id === tax.id)?.amountCents).toBeNull();
  });
});
