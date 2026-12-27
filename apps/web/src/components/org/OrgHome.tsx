import { useCallback, useEffect, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import * as api from '../../lib/orgs';
import type { HomeGame, OrgHomeView } from '../../lib/orgs';
import { gameTime } from '../../lib/leagues';
import { Badge, Button, Card, EmptyState, ErrorNote, ListRow, Section, Skeleton } from '../ui';

// What a school or club opens on: what needs an answer, today's games, what is coming and the latest results.
export default function OrgHome({ token, orgId }: { token: string; orgId: string }) {
  const [home, setHome] = useState<OrgHomeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.fetchOrgHome(token, orgId).then(setHome).catch((e: Error) => setError(e.message));
  }, [token, orgId]);
  useEffect(load, [load]);

  const decide = async (userId: string, role: 'coach' | 'admin' | null) => {
    setError(null);
    try {
      await api.orgAction(token, 'staff/ask/decide', { orgId, userId, role });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    }
  };

  if (!home) return error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-40" />;
  const games = (title: string, list: HomeGame[]) =>
    list.length ? (
      <Section title={title}>
        <Card>
          {list.map((g) => (
            <ListRow
              key={g.id}
              to={`/match/fixture/${g.id}`}
              chevron={false}
              title={`${g.home} v ${g.away}`}
              sub={gameTime(g.startsAt)}
              trailing={g.status === 'live' ? <Badge tone="live">Live</Badge> : g.homeScore != null ? <strong className="tnum">{g.homeScore}–{g.awayScore}</strong> : null}
            />
          ))}
        </Card>
      </Section>
    ) : null;

  return (
    <div className="flex flex-col gap-4">
      <ErrorNote>{error}</ErrorNote>
      {home.staffRequests.map((r) => (
        <Card key={r.userId} className="flex flex-col gap-2 p-3.5">
          <span className="text-[14px]">
            <strong>{r.name}</strong> asks to help run this{r.message ? <span className="text-muted">: {r.message}</span> : null}
          </span>
          <span className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" onClick={() => void decide(r.userId, 'coach')}>Add as coach</Button>
            <Button size="sm" onClick={() => void decide(r.userId, 'admin')}>Add as admin</Button>
            <Button size="sm" variant="ghost" onClick={() => void decide(r.userId, null)}>Decline</Button>
          </span>
        </Card>
      ))}
      {home.joinRequests ? (
        <Card>
          <ListRow to={`/orgs/${orgId}?tab=players`} title={`${home.joinRequests} asking to join`} />
        </Card>
      ) : null}
      {games('Today', home.today)}
      {games('Coming up', home.coming)}
      {games('Latest results', home.results)}
      {!home.today.length && !home.coming.length && !home.results.length ? (
        <EmptyState
          icon={<CalendarDays size={22} />}
          title="No games yet"
          body={home.teams ? "Enter an activity or a league and your teams' games show here." : home.role === 'coach' || home.role === 'lead' ? 'You are not coaching a team yet. Ask your director to add you to one.' : 'Add your teams, then enter an activity or a league.'}
        />
      ) : null}
    </div>
  );
}
