import { useState } from 'react';
import * as api from '../../lib/pool';
import type { PoolEntryView, PoolEventView } from '../../lib/pool';
import { Badge, Button, Card, ErrorNote } from '../ui';
import { useRun } from './bits';

/** Who is in. The organiser also sees who has paid, answers "that's me", and can take a name out before the draw. */
export default function Entries({ v, token, onChanged }: { v: PoolEventView; token: string | null; onChanged: () => void }) {
  const { busy, error, run } = useRun();
  const [open, setOpen] = useState<string | null>(null);
  const act = (work: () => Promise<unknown>) => void run(work).then((ok) => ok && onChanged());
  const list = [...v.entries].sort((x, y) => (x.seed ?? 999) - (y.seed ?? 999));
  const asking = v.organiser ? list.filter((e) => e.claim) : [];
  const fee = v.settings.entryFee > 0;
  const paid = list.filter((e) => e.paid).length;
  const canAsk = !!token && !v.organiser && !v.myEntries.length && !list.some((e) => e.asked);
  const waiting = (e: PoolEntryView) => e.status !== 'confirmed';
  const pay = (e: PoolEntryView) => (e.paid === 'online' ? 'Paid online' : e.paid === 'cash' ? 'Paid cash' : waiting(e) ? 'Payment pending' : 'Not paid');
  return (
    <div className="flex flex-col gap-3">
      {asking.map((e) => (
        <Card key={e.id} className="flex flex-col gap-2 p-3.5">
          <p className="m-0 text-[14px]"><strong>{e.claim}</strong> says they are the <strong>{e.name}</strong> you added.</p>
          <div className="flex gap-2">
            <Button size="sm" variant="primary" disabled={busy} onClick={() => act(() => api.answerPoolName(token!, e.id, true))}>Yes, it’s them</Button>
            <Button size="sm" disabled={busy} onClick={() => act(() => api.answerPoolName(token!, e.id, false))}>No</Button>
          </div>
        </Card>
      ))}
      <ErrorNote>{error}</ErrorNote>
      {v.organiser && (fee || paid) && list.length ? <p className="m-0 text-[13px] text-muted">{paid} of {list.length} paid. Cash is only your own note: no money moves.</p> : null}
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-0 text-[14px]">
        {list.map((e) => (
          <li key={e.id} className="py-1.5">
            <div className="flex min-h-9 items-center justify-between gap-3">
              <span className="min-w-0">
                {e.seed ? <span className="tnum mr-1.5 text-muted">{e.seed}</span> : null}
                {e.name}
                {e.mine ? ' (you)' : ''}
                {e.start ? <Badge className="ml-2">Starts on {e.start}</Badge> : null}
              </span>
              {v.organiser ? (
                <button type="button" aria-expanded={open === e.id} className="min-h-9 shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[13px] font-semibold text-muted underline underline-offset-2" onClick={() => setOpen(open === e.id ? null : e.id)}>
                  {fee || e.paid ? pay(e) : 'Edit'}
                </button>
              ) : waiting(e) ? (
                <span className="text-[13px] text-muted">Payment pending</span>
              ) : e.asked ? (
                <span className="text-[13px] text-muted">Asked the organiser</span>
              ) : e.open && canAsk ? (
                <button type="button" disabled={busy} className="min-h-9 shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[13px] font-semibold text-brand-text" onClick={() => act(() => api.askForPoolName(token, e.id))}>That’s me</button>
              ) : null}
            </div>
            {v.organiser && open === e.id ? (
              <div className="flex flex-wrap gap-2 pb-1.5 pt-1">
                {e.paid !== 'online' ? <Button size="sm" disabled={busy} onClick={() => act(() => api.markPoolCash(token!, e.id, !e.paid))}>{e.paid ? 'Not paid after all' : 'Paid in cash'}</Button> : null}
                {v.status === 'registration' ? (
                  <Button size="sm" variant="danger" disabled={busy} onClick={() => { if (window.confirm(`Take ${e.name} out?${e.paid === 'online' ? ' They paid online: refund them on WaitApp.' : ''}`)) act(() => api.cancelPoolEntry(token!, e.id)); }}>Take out</Button>
                ) : (
                  <span className="self-center text-[13px] text-muted">The draw is made.</span>
                )}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
