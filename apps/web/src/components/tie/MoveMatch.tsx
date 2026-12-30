import { useState } from 'react';
import { Button, Card, ErrorNote } from '../ui';
import { answerMove, askMove } from '../../lib/ties';
import { Field, fieldCls } from './parts';

export const matchTime = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Two captains agreeing a new date: one asks, the other answers. The organiser can answer too. */
export default function MoveMatch({ token, fixtureId, move, mine, organiser, homeName, awayName, onChanged }: { token: string; fixtureId: string; move: { side: 'home' | 'away'; startsAt: string; note?: string | null } | null; mine: 'home' | 'away' | null; organiser: boolean; homeName: string; awayName: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setOpen(false);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };
  if (!mine && !(organiser && move)) return null;
  const asker = move?.side === 'home' ? homeName : awayName;
  return (
    <Card className="flex flex-col gap-3 p-4">
      {move ? (
        <>
          <p className="m-0 text-[15px]">
            {move.side === mine ? 'You asked' : `${asker} asked`} to play this on <strong>{matchTime(move.startsAt)}</strong>.
            {move.note ? <span className="block text-[14px] text-muted">{move.note}</span> : null}
          </p>
          <ErrorNote>{error}</ErrorNote>
          {move.side === mine && !organiser ? (
            <Button className="self-start" disabled={busy} onClick={() => void run(() => answerMove(token, fixtureId, false))}>Take it back</Button>
          ) : (
            <div className="flex gap-2">
              <Button variant="primary" disabled={busy} onClick={() => void run(() => answerMove(token, fixtureId, true))}>Agree</Button>
              <Button disabled={busy} onClick={() => void run(() => answerMove(token, fixtureId, false))}>Say no</Button>
            </div>
          )}
        </>
      ) : open ? (
        <>
          <Field label="New date and time">
            <input className={fieldCls} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
          </Field>
          <Field label="Why (if you want to say)">
            <input className={fieldCls} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <ErrorNote>{error}</ErrorNote>
          <div className="flex gap-2">
            <Button variant="primary" disabled={busy || !when} onClick={() => void run(() => askMove(token, fixtureId, new Date(when).toISOString(), note.trim()))}>Ask the other captain</Button>
            <Button disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </>
      ) : (
        <Button className="self-start" onClick={() => setOpen(true)}>Ask to move this match</Button>
      )}
    </Card>
  );
}
