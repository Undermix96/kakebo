import { useEffect, useRef, useState, type FormEvent } from 'react';
import { debtPaidOn, debtState, formatEuro, isYearMonth, todayInRome, type CycleRecord, type Debt, type DebtState, type ISODate } from '@kakebo/core';
import { useCatalog, useCreateDebt, useCycles, useDebts, useDeleteDebt, useUpdateDebt } from '../api.ts';
import { AmountField, Button, ErrorNote, Field, Hand, Loading, Segmented, cx, inputClass, readAmount } from '../ui/kit.tsx';
import { Glyph } from '../ui/cycle.tsx';
import { debtAge, formatDay, fromDay, money, monthName } from '../format.ts';
import { currentCycle, storedPlan } from '../cycles.ts';

/**
 * "In sospeso": debts to pay when a cycle has some room, and sporadic (or postponed)
 * expenses to plan in a later cycle. The planning brings them in; their state
 * (open / planned in a cycle / paid) comes from the cycles.
 */
export function DebtsPage() {
  const debts = useDebts();
  const cycles = useCycles();
  const today = todayInRome();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  if (debts.isPending || cycles.isPending) return <Loading />;
  if (debts.isError || cycles.isError)
    return (
      <div className="flex flex-col items-start gap-4 py-8">
        <ErrorNote error={debts.error ?? cycles.error} />
        <Button onClick={() => (debts.refetch(), cycles.refetch())}>Riprova</Button>
      </div>
    );

  const rows = debts.data.map((d) => ({ d, st: debtState(d, cycles.data, today) }));
  const byDate = (a: Row, b: Row) => (a.d.date < b.d.date ? -1 : a.d.date > b.d.date ? 1 : 0);
  const live = rows.filter((r) => r.st.status !== 'paid');
  const planned = live.filter((r) => r.d.kind === 'planned').sort((a, b) => (a.d.fromMonth ?? '').localeCompare(b.d.fromMonth ?? '') || byDate(a, b));
  const open = live.filter((r) => r.d.kind === 'debt').sort(byDate);
  const paid = rows
    .filter((r) => r.st.status === 'paid')
    .map((r) => ({ ...r, on: debtPaidOn(r.d, r.st) ?? r.d.date }))
    .sort((a, b) => (a.on < b.on ? 1 : -1));
  const total = live.reduce((s, r) => s + r.st.remainingCents + r.st.scheduledCents, 0);
  const editor = (d?: Debt) => <DebtEditor debt={d} today={today} onClose={() => (d ? setEditing(null) : setAdding(false))} />;
  const list = (items: Row[]) =>
    items.map((r) =>
      editing === r.d.id ? (
        <div key={r.d.id} className="mt-3">
          {editor(r.d)}
        </div>
      ) : (
        <OpenRow key={r.d.id} debt={r.d} state={r.st} cycles={cycles.data} today={today} onEdit={() => (setEditing(r.d.id), setAdding(false))} />
      ),
    );

  return (
    <div className="flex flex-wrap gap-x-16 gap-y-8 md:pt-4 md:pl-6">
      <Summary open={open.map((r) => ({ ...r.d, amountCents: r.st.remainingCents + r.st.scheduledCents }))} planned={planned.length} total={total} today={today} />

      <section aria-label="Elenco delle voci in sospeso" className="min-w-0 flex-[999_1_560px]">
        <div className="flex items-center justify-between gap-3 border-b-2 border-ink pb-2">
          <h2 className="m-0 font-display text-xl font-bold">Da programmare</h2>
          {!adding && (
            <Button variant="dashed" onClick={() => (setAdding(true), setEditing(null))}>
              + Aggiungi
            </Button>
          )}
        </div>
        {adding && <div className="mt-3">{editor()}</div>}
        {list(planned)}
        {planned.length === 0 && (
          <p className="m-0 border-b border-rule py-4 text-[15px] text-ink-2">
            Le spese sporadiche da ricordare (e quelle rimandate) finiscono qui: te le propongo nella programmazione del mese giusto.
          </p>
        )}

        <h2 className="mt-[30px] mb-0 border-b-2 border-ink pb-2 font-display text-xl font-bold">Debiti</h2>
        {list(open)}
        {open.length === 0 && (
          <p className="m-0 border-b border-rule py-[22px] font-display text-[22px]">
            {rows.some((r) => r.d.kind === 'debt') ? 'Niente in sospeso. Bel lavoro.' : 'Nessun debito segnato.'}
          </p>
        )}

        {paid.length > 0 && (
          <>
            <h2 className="mt-[30px] mb-0 border-b border-ink pb-2 font-display text-lg font-bold text-ink-2">Saldati</h2>
            {paid.map((r) =>
              editing === r.d.id ? (
                <div key={r.d.id} className="mt-3">
                  {editor(r.d)}
                </div>
              ) : (
                <PaidRow key={r.d.id} debt={r.d} paidOn={r.on} manual={!!r.d.paidOn} onEdit={() => (setEditing(r.d.id), setAdding(false))} />
              ),
            )}
          </>
        )}
      </section>
    </div>
  );
}

type Row = { d: Debt; st: DebtState };

function Summary({ open, planned, total, today }: { open: Debt[]; planned: number; total: number; today: ISODate }) {
  const catalog = useCatalog();
  const cycles = useCycles();
  const overdue = open.filter((d) => d.date < today);
  const oldest = open[0];

  // What the current cycle leaves at the end: is there room for the oldest debt?
  let room: string | null = null;
  const current = cycles.data && currentCycle(cycles.data, today);
  if (oldest && current && catalog.data && today <= current.endsOn) {
    const sp = storedPlan(current, catalog.data.accounts, catalog.data.settings);
    if (sp) {
      const left = sp.plan.leftover.totalCents;
      room =
        left >= oldest.amountCents
          ? `Questo ciclo chiude con ${money(left)} €: c’è margine per saldare ${oldest.description} (${money(oldest.amountCents)} €).`
          : `Questo ciclo chiude con ${money(left)} €: meglio aspettare il prossimo stipendio prima di saldarne uno.`;
    }
  }

  return (
    <div className="max-w-[380px] flex-[1_1_300px]">
      <h1 className="m-0 font-display text-[36px] leading-[1.02] font-bold md:text-[52px]">In sospeso</h1>
      <p className="mt-3.5 mb-0 text-[17px] leading-[1.55]">
        {open.length === 0
          ? 'Qui si segnano le cose da pagare che non entrano nella programmazione: si ricordano, e si timbrano quando sono saldate.'
          : overdue.length === open.length
            ? `${open.length === 1 ? 'È scaduto' : 'Sono tutti scaduti'}, ma non scappano. Quando un ciclo chiude con un po’ di margine, ne togli uno e lo timbri.`
            : 'Non scappano: quando un ciclo chiude con un po’ di margine, ne togli uno e lo timbri.'}
      </p>
      {room && <p className="mt-3.5 mb-0 text-[15px] leading-normal text-ink-2">{room}</p>}
      <div className="mt-[26px] border-t border-ink pt-3">
        <div className="text-sm text-ink-2">in sospeso</div>
        <div className="mt-1 inline-block border-b-4 border-double border-ink pb-1 font-mono text-[36px] font-semibold md:text-[44px]">
          {money(total)} €
        </div>
        <div className="mt-2 text-sm text-ink-2">
          {open.length === 0
            ? 'nessun debito aperto'
            : `${open.length === 1 ? '1 debito' : `${open.length} debiti`}, il più vecchio ${fromDay(oldest!.date)}`}
          {planned > 0 && ` · ${planned === 1 ? '1 spesa' : `${planned} spese`} da programmare`}
          {overdue.length > 0 && overdue.length < open.length && ` · ${overdue.length} ${overdue.length === 1 ? 'scaduto' : 'scaduti'}`}
        </div>
      </div>
      {open.length > 1 && <Hand className="mt-[22px] block origin-left -rotate-[1.5deg] text-[22px]">uno alla volta, partendo dal più vecchio.</Hand>}
    </div>
  );
}

const ROW = 'grid grid-cols-[86px_minmax(0,1fr)_auto] items-center gap-x-4 border-b border-rule md:grid-cols-[120px_minmax(0,1fr)_110px_190px]';

/** Where a row stands in the cycles: "programmata in dicembre, il 15", "restano 300". */
function statusLine(d: Debt, st: DebtState): string | null {
  const parts: string[] = [];
  for (const l of st.scheduled) parts.push(`programmata in ${monthName(l.month).toLowerCase()}, ${formatDay(l.date)} (${money(l.amountCents)})`);
  if (st.paidCents > 0) parts.push(`già pagati ${money(st.paidCents)}`);
  if (st.status === 'open' && (st.paidCents > 0 || st.scheduledCents > 0)) parts.push(`restano ${money(st.remainingCents)}`);
  if (st.status === 'open' && d.kind === 'planned' && d.fromMonth) parts.push(`da ${monthName(d.fromMonth).toLowerCase()}`);
  return parts.length ? parts.join(' · ') : null;
}

function OpenRow({ debt: d, state: st, cycles, today, onEdit }: { debt: Debt; state: DebtState; cycles: CycleRecord[]; today: ISODate; onEdit: () => void }) {
  const update = useUpdateDebt();
  const late = d.date < today;
  const catalog = useCatalog();
  const account = catalog.data?.accounts.find((a) => a.id === d.accountId);
  const line = statusLine(d, st);
  const source = d.sourceMonth && cycles.some((c) => c.month === d.sourceMonth) ? `rimandata da ${monthName(d.sourceMonth).toLowerCase()}` : null;
  const shown = st.remainingCents + st.scheduledCents;
  return (
    <div className={cx(ROW, 'gap-y-2 py-3.5')}>
      <span className="font-mono leading-tight">
        <span className="block text-[15px] font-semibold">{formatDay(d.date)}</span>
        {d.kind === 'debt' && <span className={cx('block font-sans text-xs', late ? 'text-ink-2' : 'text-verm')}>{debtAge(d.date, today)}</span>}
      </span>
      <span className="min-w-0">
        <button
          type="button"
          onClick={onEdit}
          aria-label={`Modifica ${d.description}`}
          className="cursor-pointer border-none bg-transparent p-0 text-left font-sans text-[17px] font-medium text-ink hover:underline"
        >
          {d.description}
        </button>
        {(account || d.byTransfer || source) && (
          <span className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-ink-2">
            {account && (
              <>
                <Glyph account={account} /> {account.name}
              </>
            )}
            {d.byTransfer && <span>· con bonifico</span>}
            {source && <span>· {source}</span>}
          </span>
        )}
        {line && <span className={cx('block text-[13px]', st.status === 'scheduled' ? 'text-ink' : 'text-ink-2')}>{line}</span>}
        {d.note && <span className="block text-[13px] text-ink-2">{d.note}</span>}
      </span>
      <span className="text-right font-mono text-lg font-semibold">{money(shown)}</span>
      <Button
        className="col-span-full justify-self-stretch md:col-span-1 md:justify-self-end"
        disabled={update.isPending}
        aria-label={`Segna come saldato: ${d.description} del ${formatDay(d.date)}, ${money(shown)} euro`}
        onClick={() => update.mutate({ id: d.id, patch: { paidOn: today } })}
      >
        Segna come saldato
      </Button>
      {update.error && (
        <div className="col-span-full">
          <ErrorNote error={update.error} />
        </div>
      )}
    </div>
  );
}

function PaidRow({ debt: d, paidOn, manual, onEdit }: { debt: Debt; paidOn: ISODate; manual: boolean; onEdit: () => void }) {
  const update = useUpdateDebt();
  return (
    <div className={cx(ROW, 'gap-y-1.5 py-3')}>
      <span className="font-mono text-sm leading-tight text-ink-2">
        {formatDay(d.date)}
        <span className="block font-sans text-xs">
          saldato {formatDay(paidOn)}
          {!manual && ' · dal ciclo'}
        </span>
      </span>
      <button
        type="button"
        onClick={onEdit}
        aria-label={`Modifica ${d.description}, saldato`}
        className="min-w-0 cursor-pointer border-none bg-transparent p-0 text-left font-sans text-base text-ink-2 line-through"
      >
        {d.description}
      </button>
      <span className="text-right font-mono text-base text-ink-2 line-through">{money(d.amountCents)}</span>
      <span className="col-span-full flex items-center justify-end gap-3 md:col-span-1">
        <span
          aria-hidden="true"
          className="flex size-[50px] flex-col items-center justify-center rounded-full border-[3px] border-verm bg-verm-bg font-display leading-none font-extrabold text-verm motion-safe:animate-hanko motion-reduce:-rotate-12"
        >
          <span className="text-xl">済</span>
          <span className="mt-0.5 text-[8px] tracking-[0.06em]">SALDATO</span>
        </span>
        {manual && <Button
          variant="danger"
          className="px-1.5 text-[13.5px] text-ink-2"
          disabled={update.isPending}
          aria-label={`Annulla il saldo di ${d.description}`}
          onClick={() => update.mutate({ id: d.id, patch: { paidOn: null } })}
        >
          annulla
        </Button>}
      </span>
    </div>
  );
}

function DebtEditor({ debt, today, onClose }: { debt?: Debt; today: ISODate; onClose: () => void }) {
  const [date, setDate] = useState(debt?.date ?? today);
  const [description, setDescription] = useState(debt?.description ?? '');
  const [amount, setAmount] = useState(debt ? formatEuro(debt.amountCents, { symbol: false }) : '');
  const [note, setNote] = useState(debt?.note ?? '');
  const [kind, setKind] = useState<Debt['kind']>(debt?.kind ?? 'debt');
  const [accountId, setAccountId] = useState(debt?.accountId ?? '');
  const [fromMonth, setFromMonth] = useState(debt?.fromMonth ?? '');
  const [byTransfer, setByTransfer] = useState(debt?.byTransfer ?? false);
  const catalog = useCatalog();
  const accounts = (catalog.data?.accounts ?? []).filter((a) => a.active || a.id === accountId);
  const [problem, setProblem] = useState<string | null>(null);
  const create = useCreateDebt();
  const update = useUpdateDebt();
  const del = useDeleteDebt();
  const ref = useRef<HTMLInputElement>(null);
  const pending = create.isPending || update.isPending || del.isPending;

  useEffect(() => ref.current?.focus(), []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const cents = readAmount(amount);
    if (!description.trim()) return setProblem('scrivi di cosa si tratta');
    if (!date) return setProblem('manca la data');
    if (cents == null || cents <= 0) return setProblem('scrivi l’importo: una voce senza importo non si segna');
    if (kind === 'planned' && !isYearMonth(fromMonth)) return setProblem('scegli il mese in cui programmarla');
    setProblem(null);
    const value = {
      date,
      description: description.trim(),
      amountCents: cents,
      note: note.trim() || null,
      kind,
      accountId: accountId || null,
      fromMonth: kind === 'planned' ? fromMonth : null,
      byTransfer,
    };
    if (debt) update.mutate({ id: debt.id, patch: value }, { onSuccess: onClose });
    else create.mutate(value, { onSuccess: onClose });
  };

  return (
    <form
      aria-label={debt ? `Modifica ${debt.description}` : 'Nuova voce in sospeso'}
      onSubmit={submit}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
      className="mb-1.5 animate-open border-[1.5px] border-ink bg-page px-4 pt-5 pb-[18px] md:px-[22px]"
    >
      <Segmented
        label="Tipo"
        size="sm"
        options={[
          ['debt', 'debito'],
          ['planned', 'spesa da programmare'],
        ]}
        value={kind}
        onChange={setKind}
      />
      <div className="mt-4 flex flex-wrap items-end gap-x-5 gap-y-4">
        <Field label="cosa" className="flex-[3_1_220px]">
          <input ref={ref} className={inputClass} value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label={kind === 'debt' ? 'scaduto il' : 'giorno (indicativo)'} className="flex-[0_1_180px]">
          <input type="date" className={inputClass} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="importo" className="flex-[0_1_150px]">
          <span className="flex items-baseline gap-1.5 border-b-[1.5px] border-ink">
            <AmountField value={amount} onChange={setAmount} aria-label="Importo" className="h-11 w-full text-[17px]" />
            <span className="text-[15px] text-ink-2">€</span>
          </span>
        </Field>
      </div>
      <div className="mt-3.5 flex flex-wrap items-end gap-x-5 gap-y-4">
        {kind === 'planned' && (
          <Field label="programmala da" className="flex-[0_1_180px]">
            <input type="month" className={inputClass} value={fromMonth} onChange={(e) => setFromMonth(e.target.value)} />
          </Field>
        )}
        <Field label="conto (facoltativo)" className="flex-[0_1_200px]">
          <select className={inputClass} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">—</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </Field>
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[15px]">
          <input type="checkbox" checked={byTransfer} onChange={(e) => setByTransfer(e.target.checked)} className="m-0 size-5 accent-(--k-ink)" />
          con bonifico
        </label>
      </div>
      <Field label="nota (facoltativa)" className="mt-3.5">
        <input className={cx(inputClass, 'text-[15px]')} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <div className="mt-3">
        <ErrorNote error={problem ?? create.error ?? update.error ?? del.error} />
      </div>
      <div className="mt-[18px] flex flex-wrap items-center gap-2.5">
        <Button variant="primary" type="submit" disabled={pending} className="min-h-[46px] px-5">
          {pending ? 'Salvo…' : 'Salva'}
        </Button>
        <Button onClick={onClose} className="min-h-[46px]">
          Annulla
        </Button>
        <span className="flex-1" />
        {debt && (
          <Button
            variant="danger"
            className="min-h-[46px]"
            disabled={pending}
            onClick={() => {
              if (window.confirm(`Elimino “${debt.description}”? Non resta traccia, nemmeno tra i saldati.`))
                del.mutate(debt.id, { onSuccess: onClose });
            }}
          >
            Elimina
          </Button>
        )}
      </div>
    </form>
  );
}
