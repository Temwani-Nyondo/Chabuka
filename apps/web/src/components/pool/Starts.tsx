import { useState } from 'react';
import { matchStarts, suggestStarts } from '@chabuka/shared';
import * as api from '../../lib/pool';
import type { PoolEventView } from '../../lib/pool';
import { Button, ErrorNote, Sheet } from '../ui';
import { Num } from '../tie/parts';
import { useRun } from './bits';

function Form({ v, token, onDone }: { v: PoolEventView; token: string; onDone: () => void }) {
  const list = v.entries.filter((e) => e.status === 'confirmed');
  const most = v.settings.raceTo - 1;
  const [starts, setStarts] = useState<Record<string, number>>(() => Object.fromEntries(list.map((e) => [e.id, e.start])));
  const [per, setPer] = useState<number | null>(100);
  const { busy, error, run } = useRun();
  const rated = list.filter((e) => e.rating != null).length;
  const [x, y] = [...list].sort((p, q) => (starts[q.id] ?? 0) - (starts[p.id] ?? 0)).filter((_, i, all) => i === 0 || i === all.length - 1);
  const example = x && y && x !== y ? matchStarts(starts[x.id] ?? 0, starts[y.id] ?? 0, v.settings.raceTo) : null;
  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-[14px]">
        A weaker player can begin with frames already on the board. When two players both have a start, only the difference counts. Matches with a start don’t change ratings.
      </p>
      {example && example.a > 0 ? <p className="m-0 text-[14px] text-muted">{x!.name} against {y!.name} begins {example.a}-{example.b}.</p> : null}
      {rated >= 2 ? (
        <div className="flex items-end gap-2">
          <div className="flex-1"><Num label="One frame for every" hint={`Rating points behind the best. ${rated} of ${list.length} have a rating.`} value={per} min={10} max={500} onChange={setPer} /></div>
          <Button disabled={!per} onClick={() => setStarts({ ...starts, ...Object.fromEntries(suggestStarts(list.map((e) => ({ id: e.id, rating: e.rating ?? null })), per ?? 100, v.settings.raceTo)) })}>Suggest</Button>
        </div>
      ) : null}
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
        {list.map((e) => (
          <li key={e.id} className="flex items-center justify-between gap-3 py-1.5 text-[15px]">
            <span className="min-w-0 truncate">{e.name}{e.rating != null ? <span className="ml-1.5 text-[13px] text-muted">{e.rating}</span> : null}</span>
            <span className="flex shrink-0 items-center">
              <button type="button" aria-label={`One less for ${e.name}`} disabled={!starts[e.id]} className="grid h-11 w-11 cursor-pointer place-items-center rounded-xl border border-line bg-surface text-[18px] font-bold disabled:opacity-30" onClick={() => setStarts({ ...starts, [e.id]: (starts[e.id] ?? 0) - 1 })}>−</button>
              <span className="tnum w-10 text-center font-extrabold">{starts[e.id] ?? 0}</span>
              <button type="button" aria-label={`One more for ${e.name}`} disabled={(starts[e.id] ?? 0) >= most} className="grid h-11 w-11 cursor-pointer place-items-center rounded-xl border border-line bg-surface text-[18px] font-bold disabled:opacity-30" onClick={() => setStarts({ ...starts, [e.id]: (starts[e.id] ?? 0) + 1 })}>+</button>
            </span>
          </li>
        ))}
      </ul>
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy || !list.length} onClick={() => void run(() => api.savePoolStarts(token, v.id, list.map((e) => ({ entryId: e.id, start: Math.min(most, starts[e.id] ?? 0) })))).then((ok) => ok && onDone())}>Save the starts</Button>
    </div>
  );
}

export default function Starts({ open, onClose, ...rest }: { open: boolean; onClose: () => void; v: PoolEventView; token: string; onDone: () => void }) {
  return <Sheet open={open} onClose={onClose} title="Head starts">{open ? <Form {...rest} /> : null}</Sheet>;
}
