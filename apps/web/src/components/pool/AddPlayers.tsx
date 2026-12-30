import { useMemo, useState } from 'react';
import { parsePlayers } from '@chabuka/shared';
import * as api from '../../lib/pool';
import type { PoolEventView } from '../../lib/pool';
import { Button, ErrorNote, Sheet } from '../ui';
import { Field, fieldCls } from '../tie/parts';
import { useRun } from './bits';

function Form({ v, token, onDone }: { v: PoolEventView; token: string; onDone: () => void }) {
  const doubles = v.settings.play === 'doubles';
  const [text, setText] = useState('');
  const [full, setFull] = useState<{ places: number; needed: number } | null>(null);
  const { busy, error, run } = useRun();
  const list = useMemo(() => parsePlayers(text, doubles), [text, doubles]);
  const here = new Set(v.entries.map((e) => e.name.toLowerCase()));
  const isHere = (p: (typeof list)[number]) => here.has((p.partner ? `${p.name} & ${p.partner}` : p.name).toLowerCase());
  const fresh = list.filter((p) => !isHere(p));
  const alone = doubles && list.some((p) => !p.partner);
  const save = (makeRoom: boolean) =>
    void run(async () => {
      const r = await api.addPoolPlayers(token, v.id, list, makeRoom);
      if (r.state === 'full') setFull({ places: r.places ?? 0, needed: r.needed ?? 0 });
      else onDone();
    });
  return (
    <div className="flex flex-col gap-3">
      <Field label={doubles ? 'Pairs, one to a line' : 'Names, one to a line'} hint={`Paste the list from your group as it is: numbers are taken off, and a tick or “paid” marks who has paid.${doubles ? ' Write a pair as “Sandy & Rob”.' : ''}`}>
        <textarea
          className={`${fieldCls} min-h-[160px]`}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setFull(null);
          }}
          placeholder={doubles ? 'Sandy & Rob\nMutale & Chanda' : 'Chanda\nMutale\nKelvin'}
        />
      </Field>
      {!v.settings.adultsOnly ? <p className="m-0 text-[13px] text-muted">Only type in adults. Anyone under 18 enters from their own account.</p> : null}
      {list.length ? (
        <ul className="m-0 flex max-h-[240px] list-none flex-col divide-y divide-line overflow-y-auto rounded-xl border border-line p-0 text-[14px]">
          {list.map((p, i) => (
            <li key={`${p.name}-${i}`} className="flex justify-between gap-3 px-3 py-2">
              <span className={isHere(p) ? 'text-muted' : ''}>{p.partner ? `${p.name} & ${p.partner}` : p.name}</span>
              <span className="shrink-0 text-[13px] text-muted">{isHere(p) ? 'Already in' : doubles && !p.partner ? 'Needs a partner' : p.paid ? 'Paid cash' : ''}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <ErrorNote>{error}</ErrorNote>
      {full ? (
        <>
          <p className="m-0 text-[14px]">There {full.places === 1 ? 'is 1 place' : `are ${full.places} places`} left. Adding everyone makes it {full.needed} players.</p>
          <Button variant="primary" disabled={busy} onClick={() => save(true)}>Make room for all {full.needed}</Button>
        </>
      ) : (
        <Button variant="primary" disabled={busy || !fresh.length || alone} onClick={() => save(false)}>{fresh.length ? `Add ${fresh.length} ${fresh.length === 1 ? (doubles ? 'pair' : 'player') : doubles ? 'pairs' : 'players'}` : 'Add players'}</Button>
      )}
    </div>
  );
}

export default function AddPlayers({ open, onClose, ...rest }: { open: boolean; onClose: () => void; v: PoolEventView; token: string; onDone: () => void }) {
  return <Sheet open={open} onClose={onClose} title="Add players">{open ? <Form {...rest} /> : null}</Sheet>;
}
