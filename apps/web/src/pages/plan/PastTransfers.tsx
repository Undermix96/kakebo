import { useState } from 'react';
import { type AccountRecord, type ISODate, type StoredTransfer } from '@kakebo/core';
import { useSetTransferInBalance, useStampTransfer } from '../../api.ts';
import { Button, ErrorNote, cx, fieldClass } from '../../ui/kit.tsx';
import { Glyph } from '../../ui/cycle.tsx';
import { formatDay, money, theDay } from '../../format.ts';

/**
 * Step 2 when the planning is updated during the cycle: the transfers of the cycle
 * up to today. One still to do may have been made (stamp it); one made on the
 * day of a balance may already be in it (say so). Made before: already in the balances.
 */
export function PastTransfers({
  transfers,
  byId,
  asOfOf,
  today,
}: {
  transfers: StoredTransfer[];
  byId: Map<string, AccountRecord>;
  asOfOf: (accountId: string) => ISODate;
  today: ISODate;
}) {
  const stamp = useStampTransfer();
  const inBalance = useSetTransferInBalance();
  const latest = (t: StoredTransfer) => [asOfOf(t.fromAccountId), asOfOf(t.toAccountId)].sort().at(-1)!;
  const shown = transfers
    .filter((t) => (t.doneOn ? t.doneOn <= latest(t) : t.date <= today))
    .sort((a, b) => ((a.doneOn ?? a.date) < (b.doneOn ?? b.date) ? -1 : 1));
  if (shown.length === 0) return null;

  return (
    <section aria-labelledby="bonifici-passati" className="mt-8">
      <h2 id="bonifici-passati" className="m-0 font-display text-lg font-bold">
        I bonifici fino a oggi
      </h2>
      <p className="mt-1 mb-0 text-[14px] text-ink-2">
        Timbra quelli che hai già fatto. Quelli fatti prima della data del saldo sono già nel saldo; quelli fatti proprio quel giorno dimmelo tu.
      </p>
      <ErrorNote error={stamp.error ?? inBalance.error} />
      <div className="mt-2 border-t border-ink">
        {shown.map((t) => (
          <TransferRow
            key={t.id}
            t={t}
            byId={byId}
            asOfOf={asOfOf}
            today={today}
            busy={stamp.isPending || inBalance.isPending}
            onStamp={(doneOn) => stamp.mutate({ id: t.id, doneOn })}
            onInBalance={(v) => inBalance.mutate({ id: t.id, inBalance: v })}
          />
        ))}
      </div>
    </section>
  );
}

function TransferRow({
  t,
  byId,
  asOfOf,
  today,
  busy,
  onStamp,
  onInBalance,
}: {
  t: StoredTransfer;
  byId: Map<string, AccountRecord>;
  asOfOf: (accountId: string) => ISODate;
  today: ISODate;
  busy: boolean;
  onStamp: (doneOn: ISODate | null) => void;
  onInBalance: (v: boolean) => void;
}) {
  const [day, setDay] = useState<ISODate>(t.dueDate < today ? t.dueDate : today);
  const from = byId.get(t.fromAccountId);
  const to = byId.get(t.toAccountId);
  const onBalanceDay = !!t.doneOn && (t.doneOn === asOfOf(t.fromAccountId) || t.doneOn === asOfOf(t.toAccountId));
  const before = !!t.doneOn && t.doneOn < asOfOf(t.fromAccountId) && t.doneOn < asOfOf(t.toAccountId);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-rule py-2.5">
      <span className="min-w-0 flex-[1_1_220px]">
        <span className="flex items-center gap-1.5 font-bold">
          <Glyph account={from} /> {from?.name} → <Glyph account={to} /> {to?.name}
          <span className="ml-auto font-mono">{money(t.amountCents)}</span>
        </span>
        <span className="text-[13px] text-ink-2">
          {t.doneOn
            ? `fatto ${theDay(t.doneOn)}${before ? ' · già nei saldi' : ''}`
            : `da fare entro ${theDay(t.dueDate)}: non lo trovo timbrato`}
        </span>
      </span>
      {t.doneOn ? (
        <span className="flex flex-wrap items-center gap-3">
          {onBalanceDay && (
            <label className="flex cursor-pointer items-center gap-2 text-[14px]">
              <input
                type="checkbox"
                checked={!!t.inBalance}
                disabled={busy}
                onChange={(e) => onInBalance(e.target.checked)}
                className="m-0 size-5 accent-(--k-ink)"
              />
              già nel saldo
            </label>
          )}
          <Button variant="danger" disabled={busy} onClick={() => onStamp(null)}>
            non fatto
          </Button>
        </span>
      ) : (
        <span className="flex items-center gap-2">
          <label className="sr-only" htmlFor={`fatto-${t.id}`}>
            Giorno del bonifico
          </label>
          <input
            id={`fatto-${t.id}`}
            type="date"
            max={today}
            value={day}
            onChange={(e) => setDay(e.target.value)}
            className={cx(fieldClass, 'w-[150px] font-mono text-sm')}
          />
          <Button disabled={busy || !day} onClick={() => onStamp(day)} aria-label={`Fatto ${formatDay(day)}`}>
            fatto
          </Button>
        </span>
      )}
    </div>
  );
}
