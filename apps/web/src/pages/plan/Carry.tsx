import { useState } from 'react';
import {
  addMonths,
  pendingForCycle,
  previousReview,
  type AccountRecord,
  type CycleEntry,
  type CycleRecord,
  type Debt,
  type ISODate,
  type YearMonth,
} from '@kakebo/core';
import { useIgnoreEntry, usePostponeEntry, useStampEntry } from '../../api.ts';
import { Button, ErrorNote, cx, inputClass } from '../../ui/kit.tsx';
import { Glyph } from '../../ui/cycle.tsx';
import { formatDay, money, monthName } from '../../format.ts';

const lower = (ym: YearMonth) => monthName(ym).toLowerCase();

/** The day an entry brought in from "In sospeso" falls on: its own day if inside the cycle, else the first day. */
export const pendingDay = (d: Debt, start: ISODate, endsOn: ISODate) => (d.date >= start && d.date <= endsOn ? d.date : start);

/** What the previous cycle left: expenses paid by transfer never stamped (to decide), and others to carry over. */
export function PreviousMonth({
  previous,
  byId,
  isEnvelope,
  today,
  onPostponed,
}: {
  previous: CycleRecord;
  byId: Map<string, AccountRecord>;
  isEnvelope: (e: CycleEntry) => boolean;
  today: ISODate;
  /** A row was postponed to the next cycle: bring it into this one. */
  onPostponed: (debt: Debt, amountCents: number) => void;
}) {
  const { unstamped, others } = previousReview(previous, isEnvelope);
  const [showOthers, setShowOthers] = useState(false);
  const postpone = usePostponeEntry();
  const stamp = useStampEntry();
  const ignore = useIgnoreEntry();
  const busy = postpone.isPending || stamp.isPending || ignore.isPending;
  const prev = lower(previous.month);
  const next = lower(addMonths(previous.month, 1));
  const move = async (e: CycleEntry, to: 'next' | 'debts') => {
    try {
      const r = await postpone.mutateAsync({ month: previous.month, id: e.id, to });
      // Only what was postponed: the row may be a debt paid in installments.
      if (to === 'next') onPostponed(r.debt, e.amountCents!);
    } catch {
      /* shown below */
    }
  };
  if (unstamped.length === 0 && others.length === 0) return null;

  return (
    <section aria-labelledby="mese-scorso" className="mt-6 border-[1.5px] border-ink bg-page px-4 py-4 md:px-5">
      <h2 id="mese-scorso" className="m-0 font-display text-lg font-bold">
        Da {prev}
      </h2>
      {unstamped.length > 0 && (
        <>
          <p className="mt-1 mb-0 text-[14px] text-ink-2">
            Questi pagamenti con bonifico non sono timbrati. Dimmi cosa ne faccio: finché restano qui non passo al risultato.
          </p>
          <div className="mt-2 border-t border-rule">
            {unstamped.map((e) => (
              <UnstampedRow
                key={e.id}
                e={e}
                account={byId.get(e.accountId)}
                previous={previous}
                next={next}
                busy={busy}
                today={today}
                onDone={(d) => stamp.mutate({ month: previous.month, id: e.id, paidOn: d })}
                onMove={(to) => void move(e, to)}
                onIgnore={() => ignore.mutate({ month: previous.month, id: e.id, ignored: true })}
              />
            ))}
          </div>
        </>
      )}
      {others.length > 0 && (
        <div className="mt-3">
          <button
            type="button"
            aria-expanded={showOthers}
            onClick={() => setShowOthers((v) => !v)}
            className="min-h-9 cursor-pointer border-none bg-transparent p-0 text-left text-[14px] text-ink-2 underline"
          >
            {showOthers ? 'Nascondi' : 'Un addebito di ' + prev + ' non è passato? Riportalo in ' + next}
          </button>
          {showOthers && (
            <div className="mt-2 border-t border-rule">
              {others.map((e) => (
                <div key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-rule py-2">
                  <span className="w-[52px] font-mono text-sm text-ink-2">{formatDay(e.date)}</span>
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <Glyph account={byId.get(e.accountId)} />
                    <span className="font-medium">{e.name}</span>
                  </span>
                  <span className="font-mono">{money(e.amountCents ?? 0)}</span>
                  <Button disabled={busy} onClick={() => void move(e, 'next')}>
                    riporta in {next}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <ErrorNote error={postpone.error ?? stamp.error ?? ignore.error} />
    </section>
  );
}

function UnstampedRow({
  e,
  account,
  previous,
  next,
  busy,
  today,
  onDone,
  onMove,
  onIgnore,
}: {
  e: CycleEntry;
  account: AccountRecord | undefined;
  previous: CycleRecord;
  next: string;
  busy: boolean;
  today: ISODate;
  onDone: (d: ISODate) => void;
  onMove: (to: 'next' | 'debts') => void;
  onIgnore: () => void;
}) {
  const min = previous.balances.find((b) => b.accountId === e.accountId)?.asOf ?? previous.plannedOn;
  const max = previous.endsOn < today ? previous.endsOn : today;
  const [day, setDay] = useState<ISODate>(e.date < min ? min : e.date > max ? max : e.date);
  return (
    <div className="border-b border-rule py-2.5">
      <div className="flex flex-wrap items-center gap-x-3">
        <span className="w-[52px] font-mono text-sm text-ink-2">{formatDay(e.date)}</span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <Glyph account={account} />
          <span className="font-bold">{e.name}</span>
        </span>
        <span className="font-mono font-semibold">{money(e.amountCents ?? 0)}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor={`fatta-${e.id}`}>
          Giorno del bonifico per {e.name}
        </label>
        <input
          id={`fatta-${e.id}`}
          type="date"
          min={min}
          max={max}
          value={day}
          onChange={(ev) => setDay(ev.target.value)}
          className={cx(inputClass, 'w-[150px] font-mono text-sm')}
        />
        <Button disabled={busy || !day} onClick={() => onDone(day)}>
          fatta
        </Button>
        <Button disabled={busy} onClick={() => onMove('next')}>
          in {next}
        </Button>
        <Button disabled={busy} onClick={() => onMove('debts')}>
          tra i debiti
        </Button>
        <Button variant="danger" disabled={busy} onClick={onIgnore}>
          ignora
        </Button>
      </div>
    </div>
  );
}

/** Rows of "In sospeso" this cycle can bring in: ticked = in the cycle (also for part of the amount). */
export function PendingRows({
  debts,
  cycles,
  month,
  today,
  entries,
  accounts,
  byId,
  onAdd,
  onRemove,
}: {
  debts: Debt[];
  cycles: CycleRecord[];
  month: YearMonth;
  today: ISODate;
  entries: CycleEntry[];
  accounts: AccountRecord[];
  byId: Map<string, AccountRecord>;
  onAdd: (d: Debt, accountId: string, amountCents: number) => void;
  onRemove: (debtId: string) => void;
}) {
  const proposals = pendingForCycle(debts, cycles, month, today);
  const inCycle = new Map(entries.filter((e) => e.debtId && e.state !== 'excluded').map((e) => [e.debtId!, e]));
  const [accountOf, setAccountOf] = useState<Record<string, string>>({});
  if (proposals.length === 0) return null;
  return (
    <section aria-labelledby="in-sospeso" className="mt-6 border-[1.5px] border-dashed border-ink-2 px-4 py-4 md:px-5">
      <h2 id="in-sospeso" className="m-0 font-display text-lg font-bold">
        Da «In sospeso»
      </h2>
      <p className="mt-1 mb-0 text-[14px] text-ink-2">
        Spunta quello che paghi in questo ciclo. Se ne paghi solo una parte, cambia l’importo nella lista: il resto rimane in sospeso.
      </p>
      <div className="mt-2 border-t border-rule">
        {proposals.map(({ debt: d, state, due, proposedCents }) => {
          const entry = inCycle.get(d.id);
          const accountId = entry?.accountId ?? d.accountId ?? accountOf[d.id] ?? '';
          const label = d.kind === 'debt' ? 'debito' : d.sourceMonth ? `rimandata da ${lower(d.sourceMonth)}` : 'da programmare';
          return (
            <div key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-rule py-2">
              <label className="flex min-w-0 flex-[1_1_240px] cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  checked={!!entry}
                  disabled={!entry && !accountId}
                  onChange={() => (entry ? onRemove(d.id) : onAdd(d, accountId, proposedCents))}
                  className="m-0 size-5 cursor-pointer accent-(--k-ink)"
                />
                <span className="min-w-0">
                  <span className="block font-medium">{d.description}</span>
                  <span className="text-[12px] tracking-[0.06em] text-ink-2 uppercase">
                    {label}
                    {due && !entry && ' · per questo mese'}
                    {state.paidCents + state.scheduledCents > 0 && ` · già pagati ${money(state.paidCents + state.scheduledCents)}`}
                  </span>
                </span>
              </label>
              {!entry && !d.accountId ? (
                <select
                  aria-label={`Conto per ${d.description}`}
                  value={accountOf[d.id] ?? ''}
                  onChange={(e) => setAccountOf((m) => ({ ...m, [d.id]: e.target.value }))}
                  className={cx(inputClass, 'w-[150px] text-sm')}
                >
                  <option value="">conto…</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="flex items-center gap-1.5 text-sm text-ink-2">
                  <Glyph account={byId.get(accountId)} />
                  {byId.get(accountId)?.name}
                </span>
              )}
              <span className="w-[90px] text-right font-mono">{money(state.remainingCents)}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
