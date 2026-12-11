import { z } from 'zod';
import type { Cents } from './money.ts';
import { addMonths, type ISODate, type YearMonth } from './dates.ts';
import type { CycleEntry, Id } from './types.ts';
import type { CycleRecord, Debt } from './cycle-record.ts';

/**
 * "In sospeso": debts and sporadic expenses waiting for a cycle. A row is brought
 * into a cycle as an entry with `debtId` (also for part of it: an installment);
 * an entry is postponed to a row with `postponedDebtId`. The state of a row is
 * never stored: it comes from the cycles.
 */

export type DebtStatus = 'open' | 'scheduled' | 'paid';

export interface DebtLink {
  month: YearMonth;
  entryId: Id;
  date: ISODate;
  amountCents: Cents;
  /** Paid: day it left the account (the stamp, or the entry's day). */
  paidOn: ISODate | null;
}

export interface DebtState {
  status: DebtStatus;
  /** Planned in a cycle and not paid yet. */
  scheduled: DebtLink[];
  paid: DebtLink[];
  scheduledCents: Cents;
  paidCents: Cents;
  /** Still to bring into a cycle (0 once fully scheduled or paid). */
  remainingCents: Cents;
}

/**
 * When an entry brought in from "In sospeso" counts as paid: a transfer by its
 * stamp; a direct debit when flagged as already happened (planning updated during
 * the cycle) or once its cycle is over, unless it was postponed again (then it
 * is excluded and does not count).
 */
export function linkPaidOn(e: CycleEntry, cycle: Pick<CycleRecord, 'endsOn' | 'status'>, today: ISODate): ISODate | null {
  if (e.state === 'excluded') return null;
  // "Already in the balance" says it happened, also for a transfer with no stamp.
  if (e.byTransfer) return e.paidOn ?? (e.state === 'included_in_balance' ? e.date : null);
  if (e.state === 'included_in_balance') return e.date;
  // A draft never confirmed pays nothing by merely getting old.
  return cycle.status === 'confirmed' && cycle.endsOn < today ? e.date : null;
}

/**
 * A transfer ignored and never paid no longer holds its row, which is open again (D38).
 * Same condition as in `CycleStore.deleteDebt`.
 */
const isDropped = (e: CycleEntry) => !!e.ignored && !!e.byTransfer && !e.paidOn && e.state === 'pending';

export function debtState(debt: Debt, cycles: Pick<CycleRecord, 'month' | 'endsOn' | 'status' | 'entries'>[], today: ISODate): DebtState {
  const scheduled: DebtLink[] = [];
  const paid: DebtLink[] = [];
  for (const c of cycles) {
    for (const e of c.entries) {
      if (e.debtId !== debt.id || e.state === 'excluded' || e.amountCents == null) continue;
      const paidOn = linkPaidOn(e, c, today);
      if (isDropped(e)) continue;
      const link = { month: c.month, entryId: e.id, date: e.date, amountCents: e.amountCents, paidOn };
      (paidOn ? paid : scheduled).push(link);
    }
  }
  const sum = (l: DebtLink[]) => l.reduce((s, x) => s + x.amountCents, 0);
  const scheduledCents = sum(scheduled);
  const paidCents = sum(paid);
  const remainingCents = debt.paidOn ? 0 : Math.max(0, debt.amountCents - scheduledCents - paidCents);
  const status: DebtStatus =
    debt.paidOn || (paidCents >= debt.amountCents && scheduledCents === 0) ? 'paid' : remainingCents === 0 && scheduledCents > 0 ? 'scheduled' : 'open';
  return { status, scheduled, paid, scheduledCents, paidCents, remainingCents };
}

/** Day a row was paid: by hand, or the last payment through the cycles. */
export const debtPaidOn = (debt: Debt, state: DebtState): ISODate | null =>
  debt.paidOn ?? (state.status === 'paid' ? (state.paid.map((p) => p.paidOn!).sort().at(-1) ?? null) : null);

export interface PendingProposal {
  debt: Debt;
  state: DebtState;
  /** A sporadic expense meant for this month (or earlier): proposed already ticked. */
  due: boolean;
  /** What to bring in: what is left, or only the installment that was postponed to this month. */
  proposedCents: Cents;
}

/**
 * Rows of "In sospeso" that a cycle can bring in: those with something left. The
 * ones meant for this month or earlier come first, ticked; debts follow, oldest first.
 */
export function pendingForCycle(debts: Debt[], cycles: CycleRecord[], month: YearMonth, today: ISODate): PendingProposal[] {
  // The cycle being planned does not count: its entries are the ones being edited.
  const others = cycles.filter((c) => c.month !== month);
  return debts
    .map((debt) => ({ debt, state: debtState(debt, others, today) }))
    .filter((p) => p.state.remainingCents > 0)
    .map((p) => ({
      ...p,
      due: p.debt.kind === 'planned' && p.debt.fromMonth != null && p.debt.fromMonth <= month,
      proposedCents: Math.min(postponedInstallment(p.debt, others) ?? p.state.remainingCents, p.state.remainingCents),
    }))
    .sort((a, b) => Number(b.due) - Number(a.due) || (a.debt.date < b.debt.date ? -1 : a.debt.date > b.debt.date ? 1 : 0));
}

/** Amount of the installment postponed to the month the row is now meant for, if that is why it is there. */
function postponedInstallment(debt: Debt, cycles: Pick<CycleRecord, 'month' | 'entries'>[]): Cents | null {
  const meant = debt.fromMonth;
  if (!meant) return null;
  // Once a cycle from that month on has taken the row, the postponement is dealt with.
  if (cycles.some((c) => c.month >= meant && c.entries.some((x) => x.debtId === debt.id && x.state !== 'excluded' && !isDropped(x)))) return null;
  const from = cycles.find((c) => addMonths(c.month, 1) === meant);
  const e = from?.entries.find((x) => x.debtId === debt.id && x.postponedDebtId === debt.id);
  return e?.amountCents ?? null;
}

// ---------- filling a calendar entry (D39) ----------

/**
 * Entries of the calendar a row of "In sospeso" can fill instead of adding a second
 * line for the same expense: catalog expenses still without an amount (e.g. a tax
 * whose amount is known only a month before) and not filled by another row yet.
 * Only pending ones: one already in the balance would pay the row at once, unseen.
 */
export function catalogSlots(entries: CycleEntry[], isEnvelope: (e: CycleEntry) => boolean = () => false): CycleEntry[] {
  return entries.filter(
    (e) => e.origin === 'catalog' && e.kind === 'expense' && e.amountCents == null && !e.debtId && e.state === 'pending' && !isEnvelope(e),
  );
}

const sameName = (a: string, b: string) => {
  const norm = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('it');
  return norm(a) === norm(b);
};

/** The slot with the same name as the row (the first by day), proposed by default. */
export function matchingSlot(debt: Pick<Debt, 'description'>, slots: CycleEntry[]): CycleEntry | undefined {
  return slots.filter((e) => sameName(e.name, debt.description)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))[0];
}

// ---------- postponing ----------

export const POSTPONE_TARGETS = ['next', 'debts'] as const;
export type PostponeTarget = (typeof POSTPONE_TARGETS)[number];

export const postponeSchema = z.object({ to: z.enum(POSTPONE_TARGETS) });
export type Postpone = z.infer<typeof postponeSchema>;

/** Why an entry cannot be postponed, or null. Envelopes are refused by the store, which knows the catalog. */
export function postponeIssue(e: CycleEntry): string | null {
  if (e.kind !== 'expense') return 'si rimandano solo le spese';
  if (e.origin === 'past_movement' || e.envelopeEntryId) return 'una spesa già fatta non si rimanda';
  if (e.state !== 'pending') return 'si rimanda solo una voce ancora da pagare';
  if (e.paidOn) return 'questa spesa è già timbrata come pagata';
  if (e.amountCents == null) return 'manca l’importo: scrivilo prima di rimandarla';
  if (e.amountCents <= 0) return 'una spesa a zero non si rimanda';
  return null;
}

/** The cycle month a postponed entry is proposed in. */
export const postponeMonth = (month: YearMonth, to: PostponeTarget): YearMonth | null => (to === 'next' ? addMonths(month, 1) : null);

// ---------- the previous cycle ----------

export interface PreviousReview {
  /** Expenses paid by transfer and never stamped: a decision is needed. */
  unstamped: CycleEntry[];
  /** Other expenses still pending (a direct debit that may have been skipped): they can be carried over. */
  others: CycleEntry[];
}

/** What the planning of a new cycle asks about the previous one. */
export function previousReview(prev: Pick<CycleRecord, 'entries'>, isEnvelope: (e: CycleEntry) => boolean = () => false): PreviousReview {
  const candidates = prev.entries.filter((e) => !isEnvelope(e) && postponeIssue(e) == null && !e.postponedDebtId);
  return {
    unstamped: candidates.filter((e) => e.byTransfer && !e.ignored),
    others: candidates.filter((e) => !e.byTransfer),
  };
}

/** Patch of an entry of the previous cycle: leave it as it is (stop asking). */
export const entryIgnoreSchema = z.object({ ignored: z.boolean() });
