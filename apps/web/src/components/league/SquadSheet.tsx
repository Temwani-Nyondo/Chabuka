import { useCallback, useEffect, useState } from 'react';
import { namesFromRows, parseTeamList } from '@chabuka/shared';
import FileUpload, { appendLines } from '../FileUpload';
import * as api from '../../lib/leagues';
import type { Squad } from '../../lib/leagues';
import { fieldCls } from '../CompetitionForms';
import { Button, Card, ErrorNote, ListRow, Sheet, Skeleton } from '../ui';

// A team's registered players for one competition. The captain picks from the team; an organiser types names for a team
// nobody has claimed yet (never an under-18 one).
export default function SquadSheet({ token, competitionId, team, onClose }: { token: string; competitionId: string; team: { id: string; name: string } | null; onClose: () => void }) {
  return (
    <Sheet open={team !== null} onClose={onClose} title={team ? `${team.name} squad` : 'Squad'}>
      {team ? <Body key={`${competitionId}:${team.id}`} token={token} competitionId={competitionId} teamId={team.id} /> : null}
    </Sheet>
  );
}

function Body({ token, competitionId, teamId }: { token: string; competitionId: string; teamId: string }) {
  const [squad, setSquad] = useState<Squad | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [linking, setLinking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.fetchSquad(token, competitionId, teamId).then(setSquad).catch((e: Error) => setError(e.message));
  }, [token, competitionId, teamId]);
  useEffect(load, [load]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setPicked([]);
      setText('');
      setLinking(null);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  if (!squad) return error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-32" />;
  const names = parseTeamList(text);
  const size = squad.min && squad.max ? `${squad.min} to ${squad.max} players` : squad.max ? `Up to ${squad.max} players` : squad.min ? `At least ${squad.min} players` : null;

  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-[14px] text-muted">
        {squad.players.length} registered{size ? `. ${size}` : ''}
        {!squad.open ? '. Squads are locked until the next transfer window.' : squad.lockAt ? `. Locks on ${new Date(squad.lockAt).toLocaleDateString('en-GB')}.` : '.'}
      </p>
      {squad.players.length ? (
        <Card>
          {squad.players.map((p) => (
            <div key={p.id} className="[&+&]:border-t [&+&]:border-line">
              <ListRow
                title={p.name}
                trailing={
                  <span className="flex gap-1.5">
                    {squad.canLink && !p.userId && squad.members.length ? <Button size="sm" disabled={busy} onClick={() => setLinking(linking === p.id ? null : p.id)}>This is…</Button> : null}
                    {squad.canEdit ? <Button size="sm" disabled={busy} onClick={() => window.confirm(`Take ${p.name} out of the squad?`) && void act(() => api.releaseFromSquad(token, p.id))}>Remove</Button> : null}
                  </span>
                }
              />
              {linking === p.id ? (
                <div className="flex flex-col gap-1.5 px-3.5 pb-3">
                  <span className="text-[13px] text-muted">Who is {p.name}? Their games move to that person’s account.</span>
                  {squad.members.map((m) => (
                    <Button key={m.id} size="sm" className="self-start" disabled={busy} onClick={() => window.confirm(`Is ${p.name} the same person as ${m.name}?`) && void act(() => api.linkSquadPlayer(token, p.id, m.id))}>{m.name}</Button>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </Card>
      ) : null}
      {squad.canEdit && squad.choices.length ? (
        <>
          <strong className="text-[14px]">Add from the team</strong>
          {squad.choices.map((c) => (
            <label key={c.id} className="flex items-center gap-2 text-[14px]">
              <input type="checkbox" className="h-5 w-5" checked={picked.includes(c.id)} onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, c.id] : cur.filter((x) => x !== c.id)))} />
              {c.name}
            </label>
          ))}
        </>
      ) : null}
      {squad.canTypeNames ? <textarea className={`${fieldCls} h-32 py-2`} value={text} onChange={(e) => setText(e.target.value)} placeholder="One player name per line" aria-label="Player names" /> : null}
      {squad.canTypeNames && squad.claimed ? <p className="m-0 text-[13px] text-muted">They don’t need Chabuka to play. When they join your team, tap “This is…” to give them their games.</p> : null}
      {squad.canTypeNames ? <FileUpload onRows={(rows) => setText((t) => appendLines(t, namesFromRows(rows).join('\n')))} /> : null}
      {!squad.claimed && squad.youth ? <p className="m-0 text-[13px] text-muted">Names can't be typed in for under-18 teams. Their captain or coach adds them after claiming the team.</p> : null}
      <ErrorNote>{error}</ErrorNote>
      {squad.canEdit ? (
        <Button variant="primary" disabled={busy || (!picked.length && !names.length)} onClick={() => void act(() => api.registerSquad(token, competitionId, teamId, picked, names))}>
          Register {picked.length + names.length || ''}
        </Button>
      ) : null}
    </div>
  );
}
