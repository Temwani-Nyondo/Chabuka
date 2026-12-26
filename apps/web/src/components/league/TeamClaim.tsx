import { useCallback, useEffect, useState } from 'react';
import * as api from '../../lib/leagues';
import type { ClaimState } from '../../lib/leagues';
import { fieldCls } from '../CompetitionForms';
import SquadSheet from './SquadSheet';
import { Button, Card, ErrorNote, ListRow, Section } from '../ui';

// On a team's page: "this is my team", taking a wrong claim back, and the competitions it is in with its squads.
export default function TeamClaim({ token, team, member, onChanged }: { token: string; team: { id: string; name: string }; member: boolean; onChanged: () => void }) {
  const [state, setState] = useState<ClaimState | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [squadIn, setSquadIn] = useState<string | null>(null);

  const load = useCallback(() => {
    api.fetchClaimState(token, team.id).then(setState).catch(() => setState(null));
  }, [token, team.id]);
  useEffect(load, [load]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  if (!state) return null;
  const squads = member || state.runsCompetition;
  return (
    <>
      {!member && !state.claimed && !state.runsCompetition && state.competitions.length ? (
        <Card className="flex flex-col gap-2 p-3.5">
          {state.requested ? (
            <p className="m-0 text-[14px]">Your request is with the organiser. You will be told when they answer.</p>
          ) : (
            <>
              <strong className="text-[15px]">Is this your team?</strong>
              <p className="m-0 text-[14px] text-muted">Claim it to pick your squad, see who is available and post scores. The organiser checks first.</p>
              <input className={fieldCls} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. I am the captain, call me on…" maxLength={300} aria-label="Message to the organiser" />
              <Button variant="primary" disabled={busy} onClick={() => void act(() => api.claimTeam(token, team.id, message.trim()))}>This is my team</Button>
            </>
          )}
        </Card>
      ) : null}
      {state.canUndoClaim ? (
        <Button disabled={busy} onClick={() => window.confirm(`Take ${team.name} back from whoever claimed it?`) && void act(() => api.reverseClaim(token, team.id))}>
          Undo the claim on this team
        </Button>
      ) : null}
      <ErrorNote>{error}</ErrorNote>
      {state.competitions.length ? (
        <Section title="Competitions">
          <Card>
            {state.competitions.map((c) => (
              <ListRow key={c.id} to={c.leagueId ? `/leagues/${c.leagueId}` : `/competitions/${c.id}`} title={c.name} chevron={false} />
            ))}
          </Card>
          {squads ? (
            <div className="flex flex-wrap gap-2">
              {state.competitions.filter((c) => c.status !== 'finished').map((c) => (
                <Button key={c.id} size="sm" onClick={() => setSquadIn(c.id)}>Squad for {c.name}</Button>
              ))}
            </div>
          ) : null}
        </Section>
      ) : null}
      <SquadSheet token={token} competitionId={squadIn ?? ''} team={squadIn ? team : null} onClose={() => setSquadIn(null)} />
    </>
  );
}
