import { useState } from 'react';
import {
  addMonths,
  matchingSlot,
  pendingForCycle,
  previousReview,
  type AccountRecord,
  type CycleEntry,
  type CycleRecord,
  type Debt,
  type ISODate,
  type PendingProposal,
  type YearMonth,
} from '@kakebo/core';
import { useIgnoreEntry, usePostponeEntry, useStampEntry } from '../../api.ts';
import { Button, ErrorNote, cx, fieldClass } from '../../ui/kit.tsx';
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
          className={cx(fieldClass, 'w-[150px] font-mono text-sm')}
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
  slots,
  accounts,
  byId,
  onAdd,
  onFill,
  onRemove,
}: {
  debts: Debt[];
  cycles: CycleRecord[];
  month: YearMonth;
  today: ISODate;
  entries: CycleEntry[];
  /** Calendar entries with no amount a row can fill instead of adding a line (D39). */
  slots: CycleEntry[];
  accounts: AccountRecord[];
  byId: Map<string, AccountRecord>;
  onAdd: (d: Debt, accountId: string, amountCents: number) => void;
  onFill: (d: Debt, slotId: string, amountCents: number) => void;
  onRemove: (debtId: string) => void;
}) {
  const proposals = pendingForCycle(debts, cycles, month, today);
  const inCycle = new Map(entries.filter((e) => e.debtId && e.state !== 'excluded').map((e) => [e.debtId!, e]));
  const [accountOf, setAccountOf] = useState<Record<string, string>>({});
  /** Where an unticked row goes: '' = a line of its own, else the id of a calendar entry. */
  const [targetOf, setTargetOf] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(true);
  if (proposals.length === 0) return null;
  const ticked = proposals.filter((p) => inCycle.has(p.debt.id)).length;
  const groups = [
    { key: 'planned', title: 'Da programmare', rows: proposals.filter((p) => p.debt.kind !== 'debt') },
    { key: 'debt', title: 'Debiti', rows: proposals.filter((p) => p.debt.kind === 'debt') },
  ].filter((g) => g.rows.length > 0);

  const row = ({ debt: d, state, due, proposedCents }: PendingProposal) => {
    const entry = inCycle.get(d.id);
    // Only an expense to plan can fill a calendar entry, not a debt.
    const fillable = d.kind !== 'debt' ? slots : [];
    const chosen = targetOf[d.id];
    const target = chosen != null && (chosen === '' || fillable.some((s) => s.id === chosen)) ? chosen : (matchingSlot(d, fillable)?.id ?? '');
    const slot = target ? fillable.find((s) => s.id === target) : undefined;
    const accountId = entry?.accountId ?? slot?.accountId ?? d.accountId ?? accountOf[d.id] ?? '';
    const tags = [
      d.sourceMonth ? `rimandata da ${lower(d.sourceMonth)}` : null,
      due && !entry ? 'per questo mese' : null,
      state.paidCents + state.scheduledCents > 0 ? `già pagati ${money(state.paidCents + state.scheduledCents)}` : null,
      entry?.origin === 'catalog' ? `nella voce ${entry.name} del calendario` : null,
    ].filter(Boolean);
    return (
      <div key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-rule py-2">
        <label className="flex min-w-0 flex-[1_1_240px] cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={!!entry}
            disabled={!entry && !slot && !accountId}
            onChange={() => (entry ? onRemove(d.id) : slot ? onFill(d, slot.id, proposedCents) : onAdd(d, accountId, proposedCents))}
            className="m-0 size-5 cursor-pointer accent-(--k-ink)"
          />
          <span className="min-w-0">
            <span className="block font-medium">{d.description}</span>
            {tags.length > 0 && <span className="text-[12px] tracking-[0.06em] text-ink-2 uppercase">{tags.join(' · ')}</span>}
          </span>
        </label>
        {!entry && fillable.length > 0 && (
          <select
            aria-label={`Dove mettere ${d.description}: in una riga nuova o in una voce del calendario senza importo`}
            value={target}
            onChange={(e) => setTargetOf((m) => ({ ...m, [d.id]: e.target.value }))}
            className={cx(fieldClass, 'w-[170px] text-sm')}
          >
            <option value="">riga nuova</option>
            {fillable.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} · {formatDay(s.date)}
              </option>
            ))}
          </select>
        )}
        {!entry && !slot && !d.accountId ? (
          <select
            aria-label={`Conto per ${d.description}`}
            value={accountOf[d.id] ?? ''}
            onChange={(e) => setAccountOf((m) => ({ ...m, [d.id]: e.target.value }))}
            className={cx(fieldClass, 'w-[150px] text-sm')}
          >
            <option value="">conto…</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="flex w-[150px] items-center gap-1.5 text-sm text-ink-2">
            <Glyph account={byId.get(accountId)} />
            {byId.get(accountId)?.name}
          </span>
        )}
        <span className="ml-auto w-[90px] text-right font-mono">{money(state.remainingCents)}</span>
      </div>
    );
  };

  return (
    <section aria-labelledby="in-sospeso" className="mt-6 border-[1.5px] border-dashed border-ink-2 px-4 py-4 md:px-5">
      <h2 className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="in-sospeso-righe"
          onClick={() => setOpen((v) => !v)}
          className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 border-none bg-transparent p-0 text-left font-display text-lg font-bold text-ink"
        >
          <span id="in-sospeso">Da «In sospeso»</span>
          <span className="font-sans text-[14px] font-normal text-ink-2 underline">
            {open ? 'Nascondi' : `Mostra · ${ticked} di ${proposals.length} spuntate`}
          </span>
        </button>
      </h2>
      <div id="in-sospeso-righe" hidden={!open}>
          <p className="mt-1 mb-0 text-[14px] text-ink-2">
            Spunta quello che paghi in questo ciclo. Se ne paghi solo una parte, cambia l’importo nella lista: il resto rimane in sospeso.
          </p>
          {groups.map((g) => (
            <div key={g.key} className="mt-4">
              <h3 className="m-0 text-[12px] font-semibold tracking-[0.08em] text-ink-2 uppercase">{g.title}</h3>
              <div className="mt-1 border-t border-ink">{g.rows.map(row)}</div>
            </div>
          ))}
      </div>
    </section>
  );
}
