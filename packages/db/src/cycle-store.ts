import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import {
  EVENT_DAY_MESSAGE,
  MONTHS_LONG,
  calendarEventCreateSchema,
  calendarEventPatchSchema,
  debtCreateSchema,
  debtPatchSchema,
  eventDayIsValid,
  type CalendarEventCreate,
  type CalendarEventPatch,
  type DebtCreate,
  type DebtPatch,
  cycleConfirmSchema,
  cycleDraftSchema,
  postponeIssue,
  postponeMonth,
  transferPatchSchema,
  type PostponeTarget,
  type TransferPatch,
  entryStampSchema,
  lastUsedAmounts,
  parseYearMonth,
  type CalendarEvent,
  type CycleConfirm,
  type CycleDraft,
  type CycleRecord,
  type Debt,
  type HistoryImport,
  type ISODate,
  type YearMonth,
} from '@kakebo/core';
import {
  accounts,
  calendarEvents,
  cycleBalances,
  cycleEntries,
  cycleTransfers,
  cycles,
  debts,
  recurringItems,
} from './schema.ts';
import type { Db } from './open.ts';
import { StoreError } from './catalog-store.ts';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const nowIso = () => new Date().toISOString();
const monthName = (ym: YearMonth) => {
  const { year, month } = parseYearMonth(ym);
  return `${MONTHS_LONG[month - 1]} ${year}`;
};

/** Cycles (the monthly planning) and their transfers, plus the debts and the calendar dates. */
export class CycleStore {
  constructor(private readonly db: Db) {}

  // ---------- reading ----------

  private records(where?: ReturnType<typeof eq>): CycleRecord[] {
    const rows = this.db.select().from(cycles).where(where).orderBy(desc(cycles.month)).all();
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const bal = this.db.select().from(cycleBalances).where(inArray(cycleBalances.cycleId, ids)).all();
    const ent = this.db
      .select()
      .from(cycleEntries)
      .where(inArray(cycleEntries.cycleId, ids))
      .orderBy(asc(cycleEntries.date), asc(cycleEntries.name))
      .all();
    const trf = this.db
      .select()
      .from(cycleTransfers)
      .where(inArray(cycleTransfers.cycleId, ids))
      .orderBy(asc(cycleTransfers.dueDate), asc(cycleTransfers.date))
      .all();
    return rows.map((r) => ({
      id: r.id,
      month: r.month,
      plannedOn: r.plannedOn,
      endsOn: r.endsOn,
      status: r.status,
      imported: r.imported,
      notes: r.notes,
      confirmedAt: r.confirmedAt,
      updatedAt: r.updatedAt,
      updatedBy: r.updatedBy,
      balances: bal
        .filter((b) => b.cycleId === r.id)
        .map((b) => ({ accountId: b.accountId, amountCents: b.amountCents, asOf: b.asOf })),
      entries: ent
        .filter((e) => e.cycleId === r.id)
        .map((e) => ({
          id: e.id,
          recurringItemId: e.recurringItemId,
          name: e.name,
          kind: e.kind,
          accountId: e.accountId,
          date: e.date,
          amountCents: e.amountCents,
          state: e.state,
          origin: e.origin,
          plannedDate: e.plannedDate,
          envelopeEntryId: e.envelopeEntryId,
          // §13 phase 5c: only present when set, so older cycles read exactly as before.
          ...(e.byTransfer ? { byTransfer: true } : {}),
          ...(e.paidOn ? { paidOn: e.paidOn } : {}),
          ...(e.debtId ? { debtId: e.debtId } : {}),
          ...(e.postponedDebtId ? { postponedDebtId: e.postponedDebtId } : {}),
          ...(e.ignored ? { ignored: true } : {}),
        })),
      transfers: trf
        .filter((t) => t.cycleId === r.id)
        .map((t) => ({
          id: t.id,
          fromAccountId: t.fromAccountId,
          toAccountId: t.toAccountId,
          amountCents: t.amountCents,
          date: t.date || t.dueDate,
          dueDate: t.dueDate,
          doneOn: t.doneOn,
          coversEntryIds: t.coversEntryIds,
          ...(t.inBalance ? { inBalance: true } : {}),
        })),
    }));
  }

  /** All cycles, the most recent first. */
  listCycles(): CycleRecord[] {
    return this.records();
  }

  getCycle(month: YearMonth): CycleRecord {
    const r = this.records(eq(cycles.month, month))[0];
    if (!r) throw new StoreError('not_found', `nessuna programmazione per ${monthName(month)}`);
    return r;
  }

  // ---------- planning ----------

  private assertAccounts(tx: Tx | Db, ids: string[]) {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return;
    const found = tx.select({ id: accounts.id }).from(accounts).where(inArray(accounts.id, wanted)).all();
    if (found.length !== wanted.length) throw new StoreError('invalid', 'uno dei conti non esiste più: ricarica la pagina');
  }

  /**
   * Saves the draft of the four steps: replaces balances and entries. Stamped
   * transfers (of a reopened cycle) are kept. A confirmed cycle must be reopened first.
   */
  saveDraft(month: YearMonth, input: CycleDraft, by: string): CycleRecord {
    const d = cycleDraftSchema.parse(input);
    this.db.transaction((tx) => {
      this.assertAccounts(tx, [...d.balances.map((b) => b.accountId), ...d.entries.map((e) => e.accountId)]);
      const itemIds = [...new Set(d.entries.map((e) => e.recurringItemId).filter((x): x is string => !!x))];
      const found = itemIds.length
        ? tx.select({ id: recurringItems.id, envelope: recurringItems.envelope }).from(recurringItems).where(inArray(recurringItems.id, itemIds)).all()
        : [];
      if (found.length !== itemIds.length) throw new StoreError('invalid', 'una delle voci non è più nel catalogo: ricarica la pagina');
      // Expenses already made out of an envelope must point to an envelope of the catalog.
      const envelopes = new Set(found.filter((f) => f.envelope).map((f) => f.id));
      const entryById = new Map(d.entries.map((e) => [e.id, e]));
      for (const e of d.entries) {
        if (!e.envelopeEntryId) continue;
        const target = entryById.get(e.envelopeEntryId);
        if (!target?.recurringItemId || !envelopes.has(target.recurringItemId))
          throw new StoreError('invalid', `«${target?.name ?? e.name}» non è una busta del catalogo`);
      }
      for (const e of d.entries) {
        if (e.byTransfer && e.state !== 'excluded' && e.recurringItemId && envelopes.has(e.recurringItemId))
          throw new StoreError('invalid', `«${e.name}» è una busta: non si paga con un bonifico`);
      }
      const debtIds = [...new Set(d.entries.flatMap((e) => [e.debtId, e.postponedDebtId]).filter((x): x is string => !!x))];
      if (debtIds.length && tx.select({ id: debts.id }).from(debts).where(inArray(debts.id, debtIds)).all().length !== debtIds.length)
        throw new StoreError('invalid', 'una delle voci in sospeso non esiste più: ricarica la pagina');

      let cycle = tx.select().from(cycles).where(eq(cycles.month, month)).get();
      if (cycle?.status === 'confirmed') {
        throw new StoreError('conflict', `${monthName(month)} è già confermato: riaprilo per cambiarlo`);
      }
      if (!cycle) {
        const id = randomUUID();
        tx.insert(cycles)
          .values({ id, month, plannedOn: d.plannedOn, endsOn: d.endsOn, notes: d.notes ?? null, createdBy: by, updatedBy: by })
          .run();
        cycle = tx.select().from(cycles).where(eq(cycles.id, id)).get()!;
      } else {
        tx.update(cycles)
          .set({ plannedOn: d.plannedOn, endsOn: d.endsOn, notes: d.notes ?? cycle.notes, updatedAt: nowIso(), updatedBy: by })
          .where(eq(cycles.id, cycle.id))
          .run();
      }
      const cycleId = cycle.id;
      tx.delete(cycleBalances).where(eq(cycleBalances.cycleId, cycleId)).run();
      tx.delete(cycleEntries).where(eq(cycleEntries.cycleId, cycleId)).run();
      for (const b of d.balances) tx.insert(cycleBalances).values({ cycleId, ...b, createdBy: by, updatedBy: by }).run();
      for (const e of d.entries) {
        tx.insert(cycleEntries)
          .values({ cycleId, ...e, recurringItemId: e.recurringItemId ?? null, plannedDate: e.plannedDate ?? null, envelopeEntryId: e.envelopeEntryId ?? null, byTransfer: e.byTransfer ?? false, paidOn: e.paidOn ?? null, debtId: e.debtId ?? null, postponedDebtId: e.postponedDebtId ?? null, ignored: e.ignored ?? false, createdBy: by, updatedBy: by })
          .run();
      }
    });
    return this.getCycle(month);
  }

  /**
   * Confirms a draft with its transfers. Stamped transfers already stored are kept,
   * the others are replaced. The amounts used for "last amount" items become the
   * new proposals in the catalog.
   */
  confirm(month: YearMonth, input: CycleConfirm, by: string): { cycle: CycleRecord; updatedItems: number } {
    const { transfers } = cycleConfirmSchema.parse(input);
    let updatedItems = 0;
    this.db.transaction((tx) => {
      const cycle = tx.select().from(cycles).where(eq(cycles.month, month)).get();
      if (!cycle) throw new StoreError('not_found', `nessuna bozza per ${monthName(month)}: salva prima i passi`);
      if (cycle.status === 'confirmed') throw new StoreError('conflict', `${monthName(month)} è già confermato`);
      this.assertAccounts(tx, transfers.flatMap((t) => [t.fromAccountId, t.toAccountId]));
      const inCycle = new Set(
        tx.select({ a: cycleBalances.accountId }).from(cycleBalances).where(eq(cycleBalances.cycleId, cycle.id)).all().map((r) => r.a),
      );
      for (const t of transfers) {
        if (!inCycle.has(t.fromAccountId) || !inCycle.has(t.toAccountId))
          throw new StoreError('invalid', 'un bonifico usa un conto senza saldo in questo ciclo');
        if (t.date > cycle.endsOn || t.dueDate > cycle.endsOn) throw new StoreError('invalid', 'un bonifico cade dopo la fine del ciclo');
      }

      tx.delete(cycleTransfers).where(and(eq(cycleTransfers.cycleId, cycle.id), isNull(cycleTransfers.doneOn))).run();
      for (const t of transfers) {
        tx.insert(cycleTransfers)
          .values({
            id: randomUUID(),
            cycleId: cycle.id,
            fromAccountId: t.fromAccountId,
            toAccountId: t.toAccountId,
            amountCents: t.amountCents,
            date: t.date,
            dueDate: t.dueDate,
            doneOn: t.doneOn ?? null,
            coversEntryIds: t.coversEntryIds,
            createdBy: by,
            updatedBy: by,
          })
          .run();
      }
      const now = nowIso();
      tx.update(cycles)
        .set({ status: 'confirmed', confirmedAt: now, updatedAt: now, updatedBy: by })
        .where(eq(cycles.id, cycle.id))
        .run();

      // "Last amount" items: the amount used this cycle becomes the next proposal.
      // Imported cycles do not touch the catalog.
      if (!cycle.imported) {
        const items = tx.select().from(recurringItems).all();
        const entries = tx.select().from(cycleEntries).where(eq(cycleEntries.cycleId, cycle.id)).all();
        const last = lastUsedAmounts(items, entries);
        for (const [itemId, cents] of last) {
          const item = items.find((i) => i.id === itemId)!;
          if (item.amountCents === cents) continue;
          tx.update(recurringItems)
            .set({ amountCents: cents, updatedAt: now, updatedBy: by })
            .where(eq(recurringItems.id, itemId))
            .run();
          updatedItems++;
        }
      }
    });
    return { cycle: this.getCycle(month), updatedItems };
  }

  /**
   * Back to draft to change it (also to update it during the cycle). Stamped
   * transfers stay; the others are kept until the new confirmation replaces them,
   * so that the update can ask whether they were made.
   */
  reopen(month: YearMonth, by: string): CycleRecord {
    this.db.transaction((tx) => {
      const cycle = tx.select().from(cycles).where(eq(cycles.month, month)).get();
      if (!cycle) throw new StoreError('not_found', `nessuna programmazione per ${monthName(month)}`);
      if (cycle.status !== 'confirmed') return;
      tx.update(cycles)
        .set({ status: 'draft', confirmedAt: null, updatedAt: nowIso(), updatedBy: by })
        .where(eq(cycles.id, cycle.id))
        .run();
    });
    return this.getCycle(month);
  }

  /** Throws away a draft that was never confirmed. */
  deleteDraft(month: YearMonth): void {
    const cycle = this.db.select().from(cycles).where(eq(cycles.month, month)).get();
    if (!cycle) throw new StoreError('not_found', `nessuna bozza per ${monthName(month)}`);
    if (cycle.status !== 'draft') throw new StoreError('conflict', 'una programmazione confermata non si cancella');
    if (this.db.select({ id: cycleTransfers.id }).from(cycleTransfers).where(and(eq(cycleTransfers.cycleId, cycle.id), isNotNull(cycleTransfers.doneOn))).get())
      throw new StoreError('conflict', 'questa bozza ha bonifici già timbrati: non si cancella');
    this.db.delete(cycles).where(eq(cycles.id, cycle.id)).run();
  }

  /** Stamps a transfer as done (or removes the stamp with null). */
  setTransferDone(id: string, doneOn: ISODate | null, by: string): CycleRecord {
    return this.setTransfer(id, { doneOn }, by);
  }

  /**
   * Stamps a transfer (`doneOn`, null removes the stamp) and/or says whether a
   * transfer stamped on a balance day is already in that balance (`inBalance`).
   */
  setTransfer(id: string, input: TransferPatch, by: string): CycleRecord {
    const p = transferPatchSchema.parse(input);
    const t = this.db.select().from(cycleTransfers).where(eq(cycleTransfers.id, id)).get();
    if (!t) throw new StoreError('not_found', 'bonifico non trovato');
    const doneOn = p.doneOn === undefined ? t.doneOn : p.doneOn;
    // Without a stamp it cannot be in a balance.
    const inBalance = doneOn ? (p.inBalance ?? t.inBalance) : false;
    this.db
      .update(cycleTransfers)
      .set({ doneOn, inBalance, updatedAt: nowIso(), updatedBy: by })
      .where(eq(cycleTransfers.id, id))
      .run();
    const month = this.db.select({ m: cycles.month }).from(cycles).where(eq(cycles.id, t.cycleId)).get()!.m;
    return this.getCycle(month);
  }

  /**
   * Stamps an expense paid by a transfer with the day it was made (or removes the
   * stamp with null), in a draft or a confirmed cycle (§13 phase 5c). The day goes
   * from the balance date of its account to the end of the cycle: a later day is
   * a transfer scheduled at the bank.
   */
  setEntryPaid(month: YearMonth, entryId: string, paidOn: ISODate | null, by: string): CycleRecord {
    ({ paidOn } = entryStampSchema.parse({ paidOn }));
    this.db.transaction((tx) => {
      const cycle = tx.select().from(cycles).where(eq(cycles.month, month)).get();
      if (!cycle) throw new StoreError('not_found', `nessuna programmazione per ${monthName(month)}`);
      const where = and(eq(cycleEntries.cycleId, cycle.id), eq(cycleEntries.id, entryId));
      const e = tx.select().from(cycleEntries).where(where).get();
      if (!e) throw new StoreError('not_found', 'voce non trovata');
      if (paidOn) {
        if (e.kind !== 'expense' || !e.byTransfer) throw new StoreError('invalid', 'si timbra solo una spesa pagata con bonifico');
        const item = e.recurringItemId
          ? tx.select({ envelope: recurringItems.envelope }).from(recurringItems).where(eq(recurringItems.id, e.recurringItemId)).get()
          : undefined;
        if (item?.envelope) throw new StoreError('invalid', `«${e.name}» è una busta: non si paga con un bonifico`);
        if (e.state !== 'pending') throw new StoreError('invalid', `«${e.name}» non è da pagare in questo ciclo`);
        const balance = tx
          .select({ asOf: cycleBalances.asOf })
          .from(cycleBalances)
          .where(and(eq(cycleBalances.cycleId, cycle.id), eq(cycleBalances.accountId, e.accountId)))
          .get();
        const from = balance?.asOf ?? cycle.plannedOn;
        if (paidOn < from || paidOn > cycle.endsOn)
          throw new StoreError('invalid', 'il giorno del pagamento va dalla data del saldo alla fine del ciclo');
      }
      tx.update(cycleEntries).set({ paidOn, updatedAt: nowIso(), updatedBy: by }).where(where).run();
    });
    return this.getCycle(month);
  }

  /**
   * Postpones an expense still to pay, in a draft or a confirmed cycle: to the next
   * cycle ('next', proposed already ticked there) or among the debts ('debts'). The
   * entry stays in its cycle, excluded, pointing to the row of "In sospeso". An entry
   * that came from a row goes back to that row; otherwise a new row is made.
   * Transfers are not touched: the planning can be updated to recompute them.
   */
  postponeEntry(month: YearMonth, entryId: string, to: PostponeTarget, by: string): { cycle: CycleRecord; debt: Debt } {
    let debtId = '';
    this.db.transaction((tx) => {
      const cycle = tx.select().from(cycles).where(eq(cycles.month, month)).get();
      if (!cycle) throw new StoreError('not_found', `nessuna programmazione per ${monthName(month)}`);
      const where = and(eq(cycleEntries.cycleId, cycle.id), eq(cycleEntries.id, entryId));
      const e = tx.select().from(cycleEntries).where(where).get();
      if (!e) throw new StoreError('not_found', 'voce non trovata');
      const issue = e.postponedDebtId ? 'questa voce è già stata rimandata' : postponeIssue(e);
      if (issue) throw new StoreError('invalid', issue);
      const item = e.recurringItemId
        ? tx.select({ envelope: recurringItems.envelope }).from(recurringItems).where(eq(recurringItems.id, e.recurringItemId)).get()
        : undefined;
      if (item?.envelope) throw new StoreError('invalid', `«${e.name}» è una busta: non si rimanda`);

      const fromMonth = postponeMonth(month, to);
      const kind = to === 'next' ? 'planned' : 'debt';
      const now = nowIso();
      const origin = e.debtId ? tx.select().from(debts).where(eq(debts.id, e.debtId)).get() : undefined;
      if (origin) {
        debtId = origin.id;
        tx.update(debts).set({ fromMonth, kind, paidOn: null, updatedAt: now, updatedBy: by }).where(eq(debts.id, origin.id)).run();
      } else {
        debtId = randomUUID();
        tx.insert(debts)
          .values({
            id: debtId,
            date: e.date,
            description: e.name,
            amountCents: e.amountCents!,
            kind,
            accountId: e.accountId,
            fromMonth,
            byTransfer: e.byTransfer,
            sourceMonth: month,
            sourceEntryId: e.id,
            createdBy: by,
            updatedBy: by,
          })
          .run();
      }
      tx.update(cycleEntries).set({ state: 'excluded', postponedDebtId: debtId, updatedAt: now, updatedBy: by }).where(where).run();
      // Changed after its confirmation: Oggi proposes to recompute the transfers still to do.
      tx.update(cycles).set({ updatedAt: now, updatedBy: by }).where(eq(cycles.id, cycle.id)).run();
    });
    return { cycle: this.getCycle(month), debt: this.getDebt(debtId) };
  }

  /** Leaves an unstamped expense of a past cycle as it is (the next planning stops asking), or asks again. */
  setEntryIgnored(month: YearMonth, entryId: string, ignored: boolean, by: string): CycleRecord {
    const cycle = this.db.select().from(cycles).where(eq(cycles.month, month)).get();
    if (!cycle) throw new StoreError('not_found', `nessuna programmazione per ${monthName(month)}`);
    const where = and(eq(cycleEntries.cycleId, cycle.id), eq(cycleEntries.id, entryId));
    if (!this.db.select({ id: cycleEntries.id }).from(cycleEntries).where(where).get()) throw new StoreError('not_found', 'voce non trovata');
    this.db.update(cycleEntries).set({ ignored, updatedAt: nowIso(), updatedBy: by }).where(where).run();
    return this.getCycle(month);
  }

  // ---------- debts and dates ----------

  listDebts(): Debt[] {
    return this.db.select().from(debts).orderBy(asc(debts.date), asc(debts.createdAt)).all().map(toDebt);
  }

  getDebt(id: string): Debt {
    const d = this.db.select().from(debts).where(eq(debts.id, id)).get();
    if (!d) throw new StoreError('not_found', 'debito non trovato');
    return toDebt(d);
  }

  createDebt(input: DebtCreate, by: string): Debt {
    const d = debtCreateSchema.parse(input);
    if (d.accountId) this.assertAccounts(this.db, [d.accountId]);
    const id = randomUUID();
    this.db
      .insert(debts)
      .values({
        id,
        ...d,
        paidOn: d.paidOn ?? null,
        note: d.note || null,
        kind: d.kind ?? 'debt',
        accountId: d.accountId ?? null,
        fromMonth: d.fromMonth ?? null,
        byTransfer: d.byTransfer ?? false,
        createdBy: by,
        updatedBy: by,
      })
      .run();
    return this.getDebt(id);
  }

  /** Edits a debt; `paidOn` marks it as paid (null reopens it). */
  updateDebt(id: string, input: DebtPatch, by: string): Debt {
    const p = debtPatchSchema.parse(input);
    this.getDebt(id);
    if (p.accountId) this.assertAccounts(this.db, [p.accountId]);
    const nul = (k: 'paidOn' | 'accountId' | 'fromMonth') => (k in p ? { [k]: p[k] ?? null } : {});
    const set = { ...p, ...('note' in p ? { note: p.note || null } : {}), ...nul('paidOn'), ...nul('accountId'), ...nul('fromMonth') };
    this.db.update(debts).set({ ...set, updatedAt: nowIso(), updatedBy: by }).where(eq(debts.id, id)).run();
    return this.getDebt(id);
  }

  deleteDebt(id: string): void {
    this.getDebt(id);
    const used = this.db
      .select({ id: cycleEntries.id })
      .from(cycleEntries)
      // A transfer ignored and never paid does not hold the row (D38, `isDropped` in core).
      .where(
        and(
          eq(cycleEntries.debtId, id),
          sql`${cycleEntries.state} <> 'excluded'`,
          sql`not (${cycleEntries.ignored} and ${cycleEntries.byTransfer} and ${cycleEntries.paidOn} is null and ${cycleEntries.state} = 'pending')`,
        ),
      )
      .get();
    if (used) throw new StoreError('conflict', 'è già in un ciclo: toglila prima dalla programmazione');
    // Entries that only remember the row (postponed to it, or taken out of their cycle) forget it:
    // a reference to a missing row would make their cycle impossible to save. They stay excluded.
    this.db.transaction((tx) => {
      tx.update(cycleEntries).set({ postponedDebtId: null }).where(eq(cycleEntries.postponedDebtId, id)).run();
      tx.update(cycleEntries).set({ debtId: null }).where(eq(cycleEntries.debtId, id)).run();
      tx.delete(debts).where(eq(debts.id, id)).run();
    });
  }

  listCalendarEvents(): CalendarEvent[] {
    return this.db
      .select()
      .from(calendarEvents)
      .orderBy(asc(calendarEvents.month), asc(calendarEvents.day), asc(calendarEvents.title))
      .all()
      .map(toEvent);
  }

  getCalendarEvent(id: string): CalendarEvent {
    const e = this.db.select().from(calendarEvents).where(eq(calendarEvents.id, id)).get();
    if (!e) throw new StoreError('not_found', 'data non trovata');
    return toEvent(e);
  }

  createCalendarEvent(input: CalendarEventCreate, by: string): CalendarEvent {
    const e = calendarEventCreateSchema.parse(input);
    const id = randomUUID();
    this.db
      .insert(calendarEvents)
      .values({ id, ...e, note: e.note || null, createdBy: by, updatedBy: by })
      .run();
    return this.getCalendarEvent(id);
  }

  updateCalendarEvent(id: string, input: CalendarEventPatch, by: string): CalendarEvent {
    const p = calendarEventPatchSchema.parse(input);
    const current = this.getCalendarEvent(id);
    // The day is checked against the month it ends up in.
    if (!eventDayIsValid({ month: p.month ?? current.month, day: p.day === undefined ? current.day : p.day }))
      throw new StoreError('invalid', EVENT_DAY_MESSAGE);
    const set = { ...p, ...('note' in p ? { note: p.note || null } : {}) };
    this.db.update(calendarEvents).set({ ...set, updatedAt: nowIso(), updatedBy: by }).where(eq(calendarEvents.id, id)).run();
    return this.getCalendarEvent(id);
  }

  deleteCalendarEvent(id: string): void {
    this.getCalendarEvent(id);
    this.db.delete(calendarEvents).where(eq(calendarEvents.id, id)).run();
  }

  // ---------- history import ----------

  /**
   * Loads past cycles, debts and calendar dates from a history file (made by
   * tools/import-xlsx). Accounts and catalog items are matched by name. All or
   * nothing: a month that already exists stops the whole import.
   */
  importHistory(file: HistoryImport, by: string): { cycles: number; debts: number; calendarEvents: number } {
    this.db.transaction((tx) => {
      const accountIds = new Map(tx.select().from(accounts).all().map((a) => [a.name.toLowerCase(), a.id]));
      const names = file.cycles.flatMap((c) => [
        ...c.balances.map((b) => b.account),
        ...c.entries.map((e) => e.account),
        ...c.transfers.flatMap((t) => [t.from, t.to]),
      ]);
      const unknown = [...new Set(names.filter((n) => !accountIds.has(n.toLowerCase())))];
      if (unknown.length) throw new StoreError('invalid', `conti sconosciuti nel file: ${unknown.join(', ')}`);
      const acc = (name: string) => accountIds.get(name.toLowerCase())!;
      const items = tx.select().from(recurringItems).all();
      const itemId = (name: string | null | undefined, accountId: string) => {
        if (!name) return null;
        const same = items.filter((i) => i.name.toLowerCase() === name.toLowerCase());
        return (same.find((i) => i.accountId === accountId) ?? same[0])?.id ?? null;
      };

      const existing = tx
        .select({ m: cycles.month })
        .from(cycles)
        .where(inArray(cycles.month, file.cycles.map((c) => c.month).concat([''])))
        .all()
        .map((r) => r.m);
      if (existing.length) {
        throw new StoreError('conflict', `esistono già: ${existing.map(monthName).join(', ')}. Lo storico si carica solo per mesi vuoti`);
      }
      if (file.debts.length && tx.select({ n: sql<number>`count(*)` }).from(debts).get()!.n > 0)
        throw new StoreError('conflict', 'ci sono già dei debiti: lo storico li caricherebbe due volte');
      if (file.calendarEvents.length && tx.select({ n: sql<number>`count(*)` }).from(calendarEvents).get()!.n > 0)
        throw new StoreError('conflict', 'ci sono già delle date nel calendario: lo storico le caricherebbe due volte');

      for (const c of file.cycles) {
        const cycleId = randomUUID();
        const now = nowIso();
        tx.insert(cycles)
          .values({
            id: cycleId,
            month: c.month,
            plannedOn: c.plannedOn,
            endsOn: c.endsOn,
            status: c.status,
            notes: c.notes ?? null,
            imported: true,
            confirmedAt: c.status === 'confirmed' ? now : null,
            createdBy: by,
            updatedBy: by,
          })
          .run();
        for (const b of c.balances) {
          tx.insert(cycleBalances)
            .values({ cycleId, accountId: acc(b.account), amountCents: b.amountCents, asOf: b.asOf, createdBy: by, updatedBy: by })
            .run();
        }
        c.entries.forEach((e, n) => {
          const accountId = acc(e.account);
          const { account: _a, item, ...rest } = e;
          const recurringItemId = itemId(item, accountId);
          if (rest.byTransfer && items.find((i) => i.id === recurringItemId)?.envelope)
            throw new StoreError('invalid', `«${e.name}» è una busta: non si paga con un bonifico`);
          tx.insert(cycleEntries)
            .values({ cycleId, id: `imp-${n + 1}`, ...rest, accountId, recurringItemId, createdBy: by, updatedBy: by })
            .run();
        });
        for (const t of c.transfers) {
          tx.insert(cycleTransfers)
            .values({
              id: randomUUID(),
              cycleId,
              fromAccountId: acc(t.from),
              toAccountId: acc(t.to),
              amountCents: t.amountCents,
              date: t.date,
              dueDate: t.dueDate,
              doneOn: t.doneOn ?? null,
              createdBy: by,
              updatedBy: by,
            })
            .run();
        }
      }

      for (const d of file.debts) {
        tx.insert(debts)
          .values({ id: randomUUID(), ...d, paidOn: d.paidOn ?? null, note: d.note ?? null, createdBy: by, updatedBy: by })
          .run();
      }
      for (const e of file.calendarEvents) {
        tx.insert(calendarEvents)
          .values({ id: randomUUID(), ...e, day: e.day ?? null, note: e.note ?? null, createdBy: by, updatedBy: by })
          .run();
      }
    });
    return { cycles: file.cycles.length, debts: file.debts.length, calendarEvents: file.calendarEvents.length };
  }
}

type DebtRow = typeof debts.$inferSelect;
type EventRow = typeof calendarEvents.$inferSelect;

const toDebt = (d: DebtRow): Debt => ({
  id: d.id,
  date: d.date,
  description: d.description,
  amountCents: d.amountCents,
  paidOn: d.paidOn,
  note: d.note,
  kind: d.kind,
  accountId: d.accountId,
  fromMonth: d.fromMonth,
  byTransfer: d.byTransfer,
  sourceMonth: d.sourceMonth,
  sourceEntryId: d.sourceEntryId,
});

const toEvent = (e: EventRow): CalendarEvent => ({ id: e.id, type: e.type, title: e.title, month: e.month, day: e.day, note: e.note });
