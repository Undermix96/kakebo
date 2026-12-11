import { useState } from 'react';
import { addMonths, type CycleEntry, type Debt, type YearMonth } from '@kakebo/core';
import { usePostponeEntry } from '../api.ts';
import { Button, ErrorNote } from './kit.tsx';
import { monthName } from '../format.ts';

/**
 * "rimanda": postpones an expense still to pay to the next cycle or among the
 * debts ("In sospeso"), also in a confirmed cycle. Two clicks: open, then choose.
 */
export function PostponeButton({
  month,
  entry,
  onDone,
  before,
}: {
  month: YearMonth;
  entry: CycleEntry;
  onDone?: (r: { debt: Debt }) => void;
  /** Runs before postponing (e.g. the wizard saves its draft first). */
  before?: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const postpone = usePostponeEntry();
  const [error, setError] = useState<unknown>(null);
  const next = monthName(addMonths(month, 1)).toLowerCase();
  const go = async (to: 'next' | 'debts') => {
    setError(null);
    try {
      await before?.();
      const r = await postpone.mutateAsync({ month, id: entry.id, to });
      setOpen(false);
      onDone?.(r);
    } catch (err) {
      setError(err);
    }
  };
  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Rimanda ${entry.name}`}
        className="min-h-8 cursor-pointer border-none bg-transparent p-0 text-[13px] text-ink-2 underline"
      >
        rimanda
      </button>
    );
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button disabled={postpone.isPending} onClick={() => void go('next')}>
        a {next}
      </Button>
      <Button disabled={postpone.isPending} onClick={() => void go('debts')}>
        tra i debiti
      </Button>
      <button
        type="button"
        onClick={() => setOpen(false)}
        className="min-h-8 cursor-pointer border-none bg-transparent p-0 text-[13px] text-ink-2 underline"
      >
        annulla
      </button>
      <ErrorNote error={error} />
    </span>
  );
}
