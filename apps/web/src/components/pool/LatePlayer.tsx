import { useEffect, useState } from 'react';
import * as api from '../../lib/pool';
import type { LatePlace, LatePlaces, PoolEventView } from '../../lib/pool';
import { Button, ErrorNote, RowsSkeleton, Sheet } from '../ui';
import { Check, Field, fieldCls } from '../tie/parts';
import { useRun } from './bits';

function Form({ v, token, onDone }: { v: PoolEventView; token: string; onDone: () => void }) {
  const [places, setPlaces] = useState<LatePlaces | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [partner, setPartner] = useState('');
  const [paid, setPaid] = useState(false);
  const [pick, setPick] = useState('');
  const { busy, error, run } = useRun();
  useEffect(() => {
    api.fetchLatePlaces(token, v.id).then((p) => {
      setPlaces(p);
      const first = p.join.length === 1 ? `join:${p.join[0] ?? ''}` : p.byes[0] ? `bye:${p.byes[0].entryId}` : '';
      setPick(first);
    }).catch((e: Error) => setFailed(e.message));
  }, [token, v.id]);
  if (failed) return <ErrorNote>{failed}</ErrorNote>;
  if (!places) return <RowsSkeleton />;
  const nameOf = (id: string) => v.entries.find((e) => e.id === id)?.name ?? 'Player';
  const doubles = v.settings.play === 'doubles';
  const none = !places.byes.length && !places.instead.length && !places.join.length;
  if (none) return <p className="m-0 text-[14px]">Every place has started playing, so nobody else can come in.</p>;
  const [kind, id = ''] = pick.split(':');
  const place: LatePlace | null = !pick ? null : kind === 'join' ? { kind: 'join', group: id || null } : { kind: kind as 'bye' | 'instead', entryId: id };
  return (
    <div className="flex flex-col gap-3">
      <Field label="Player name"><input className={fieldCls} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
      {doubles ? <Field label="Partner"><input className={fieldCls} value={partner} maxLength={80} onChange={(e) => setPartner(e.target.value)} /></Field> : null}
      <Field label="Where do they come in?">
        <select className={fieldCls} value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">Pick a place</option>
          {places.join.map((g) => <option key={g ?? 'all'} value={`join:${g ?? ''}`}>{g ? `Group ${g}: plays everyone in it` : 'Joins the league: plays everyone'}</option>)}
          {places.byes.length ? (
            <optgroup label="Plays someone who has no first match">
              {places.byes.map((b) => <option key={b.entryId} value={`bye:${b.entryId}`}>Plays {nameOf(b.entryId)}</option>)}
            </optgroup>
          ) : null}
          {places.instead.length ? (
            <optgroup label="Takes the place of someone who didn’t come">
              {places.instead.map((e) => <option key={e} value={`instead:${e}`}>Instead of {nameOf(e)}</option>)}
            </optgroup>
          ) : null}
        </select>
      </Field>
      {place?.kind === 'instead' ? <p className="m-0 text-[13px] text-muted">{nameOf(place.entryId)} is taken out.{v.entries.find((e) => e.id === place.entryId)?.paid === 'online' ? ' They paid online: refund them on WaitApp.' : ''}</p> : null}
      {v.settings.entryFee > 0 ? <Check label="Paid in cash" on={paid} onChange={setPaid} /> : null}
      {!v.settings.adultsOnly ? <p className="m-0 text-[13px] text-muted">Only type in adults.</p> : null}
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy || !place || name.trim().length < 2 || (doubles && partner.trim().length < 2)} onClick={() => void run(() => api.addLatePlayer(token, { competitionId: v.id, name, ...(doubles ? { partner } : {}), ...(paid ? { paid } : {}), place: place! })).then((ok) => ok && onDone())}>
        Add {name.trim() || 'them'}
      </Button>
    </div>
  );
}

export default function LatePlayer({ open, onClose, ...rest }: { open: boolean; onClose: () => void; v: PoolEventView; token: string; onDone: () => void }) {
  return <Sheet open={open} onClose={onClose} title="Late player">{open ? <Form {...rest} /> : null}</Sheet>;
}
