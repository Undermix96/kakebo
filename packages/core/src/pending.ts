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
export function linkPaidOn(e: CycleEntry, cycle: Pick<CycleRecord, 'endsOn'>, today: ISODate): ISODate | null {
  if (e.state === 'excluded') return null;
  if (e.byTransfer) return e.paidOn ?? null;
  if (e.state === 'included_in_balance') return e.date;
  return cycle.endsOn < today ? e.date : null;
}

export function debtState(debt: Debt, cycles: CycleRecord[], today: ISODate): DebtState {
  const scheduled: DebtLink[] = [];
  const paid: DebtLink[] = [];
  for (const c of cycles) {
    for (const e of c.entries) {
      if (e.debtId !== debt.id || e.state === 'excluded' || e.amountCents == null) continue;
      const paidOn = linkPaidOn(e, c, today);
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
    .map((p) => ({ ...p, due: p.debt.kind === 'planned' && p.debt.fromMonth != null && p.debt.fromMonth <= month }))
    .sort((a, b) => Number(b.due) - Number(a.due) || (a.debt.date < b.debt.date ? -1 : a.debt.date > b.debt.date ? 1 : 0));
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
