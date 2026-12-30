import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { nextWeekly } from '@chabuka/shared';
import * as api from '../../lib/pool';
import type { PoolEventView } from '../../lib/pool';
import { Button, ErrorNote, Sheet } from '../ui';
import { Check } from '../tie/parts';
import { DateTime, fromInstant, toInstant, useRun } from './bits';

type Props = { v: PoolEventView; token: string };

function Move({ v, token, onDone }: Props & { onDone: () => void }) {
  const [at, setAt] = useState(() => fromInstant(v.wentBy ? nextWeekly(v.settings.startsAt) : v.settings.startsAt));
  const { busy, error, run } = useRun();
  return (
    <div className="flex flex-col gap-3">
      <DateTime value={at} onChange={setAt} />
      <p className="m-0 text-[14px] text-muted">
        Everyone who entered is told.{v.matches.length ? ' Matches not yet played move by the same amount.' : ''}
        {v.onSale ? ' Entries are on sale on WaitApp: change the date there too.' : ''}
      </p>
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy || !at.date || !at.time} onClick={() => void run(() => api.movePool(token, v.id, toInstant(at))).then((ok) => ok && onDone())}>Move it</Button>
    </div>
  );
}
export function MovePool({ open, onClose, ...rest }: Props & { open: boolean; onClose: () => void; onDone: () => void }) {
  return <Sheet open={open} onClose={onClose} title="New date">{open ? <Move {...rest} /> : null}</Sheet>;
}

function Again({ v, token }: Props) {
  const navigate = useNavigate();
  const people = v.entries.filter((e) => e.status === 'confirmed' && !e.mine);
  const typed = people.filter((e) => e.typed && e.open).length;
  const members = people.length - typed;
  const [at, setAt] = useState(() => fromInstant(nextWeekly(v.settings.startsAt)));
  const [invite, setInvite] = useState(true);
  const [names, setNames] = useState(true);
  const { busy, error, run } = useRun();
  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-[14px]">The same game, rules, place and tables, with a new date.</p>
      <DateTime value={at} onChange={setAt} />
      {members ? <Check label={`Tell last time’s players (${members})`} hint="They get it in the app and enter themselves." on={invite} onChange={setInvite} /> : null}
      {typed ? <Check label={`Bring the names you typed (${typed})`} hint="They have no account, so they can’t be told." on={names} onChange={setNames} /> : null}
      {v.settings.entryFee > 0 ? <p className="m-0 text-[13px] text-muted">The entry fee is the same. Nobody is marked as paid, and online entry is off until you open it.</p> : null}
      <ErrorNote>{error}</ErrorNote>
      <Button
        variant="primary"
        disabled={busy || !at.date || !at.time}
        onClick={() =>
          void run(async () => {
            const r = await api.runPoolAgain(token, { competitionId: v.id, startsAt: toInstant(at), invite: invite && members > 0, bringNames: names && typed > 0 });
            navigate(`/pool/${r.competitionId}`);
          })
        }
      >
        Create it
      </Button>
    </div>
  );
}
export function RunAgain({ open, onClose, ...rest }: Props & { open: boolean; onClose: () => void }) {
  return <Sheet open={open} onClose={onClose} title={`Run ${rest.v.name} again`}>{open ? <Again {...rest} /> : null}</Sheet>;
}
