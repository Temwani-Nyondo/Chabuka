import { useCallback, useEffect, useState } from 'react';
import { useDataChanged } from '../lib/dataChanged';
import { Link } from 'react-router-dom';
import { CalendarDays, Radio, Ticket, Trophy } from 'lucide-react';
import GameCard, { NextGameHero, dayLabel, dayShort, seriesLine, sportLabel, timeLabel } from '../components/GameCard';
import MatchFoundOverlay from '../components/MatchFoundOverlay';
import { requestCreate } from '../components/AppShell';
import { Button, ButtonLink, Card, Crest, EmptyState, ErrorNote, ListRow, Section, SectionLink, Skeleton } from '../components/ui';
import { activityNoun, collapseSeries } from '@chabuka/shared';
import { useSportNames } from '../lib/useSports';
import { useAuth } from '../auth/AuthContext';
import { fetchMyMatches, fetchOpenMatches } from '../lib/matches';
import type { MatchListing } from '../lib/matches';
import { fetchForYouProfile, pickForYou } from '../lib/forYou';
import { peekPendingInvite } from '../lib/pendingInvite';
import { useMatchActions } from '../lib/useMatchActions';
import { fetchCircleUpdates, fetchTeamSummaries } from '../lib/today';
import { fetchMyRaces } from '../lib/races';
import type { MyRace } from '../lib/races';
import NeedsYouList from '../components/NeedsYouList';
import SetUpNext from '../components/SetUpNext';
import MoneyDue from '../components/MoneyDue';
import SportsDayEntries from '../components/SportsDayEntries';
import { PlaceRows } from '../components/PlaceList';
import { usePlaces } from '../lib/places';
import { savedIntents } from '../lib/intent';
import { fetchFollowing } from '../lib/social';
import { fetchFollowedLeagues } from '../lib/leagues';
import type { FeedItem } from '../lib/social';
import { FeedCard } from './CirclesPage';
import type { CircleUpdate, TeamSummary } from '../lib/today';
import type { NeedsItem } from '@chabuka/shared';
import { fetchNeedsYou } from '../lib/api';

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

const longDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

export default function HomePage() {
  const { user, profile, session, sportsCount } = useAuth();
  const token = session?.access_token;
  const firstName = profile?.name ? profile.name.split(' ')[0] : null;
  const [upcoming, setUpcoming] = useState<MatchListing[]>([]);
  const [nearby, setNearby] = useState<MatchListing[]>([]);
  const [needs, setNeeds] = useState<NeedsItem[]>([]);
  const [races, setRaces] = useState<MyRace[]>([]);
  const [teams, setTeams] = useState<TeamSummary[]>([]);
  const [circleUpdates, setCircleUpdates] = useState<CircleUpdate[]>([]);
  const [inCircles, setInCircles] = useState(0);
  // Each section shows as soon as its own data lands; none waits on another.
  const [loading, setLoading] = useState(true);
  const [circlesLoading, setCirclesLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingInvite, setPendingInvite] = useState<string | null>(null);

  useEffect(() => setPendingInvite(peekPendingInvite(user)), [user]);
  const { places, loaded: placesLoaded } = usePlaces();

  const reload = useCallback(async () => {
    if (!user) return;
    const mineP = fetchMyMatches(user.id);
    const joinedP = mineP.then((m) => new Set(m.map((l) => l.match.id))).catch(() => new Set<string>());
    const teamsP = fetchTeamSummaries(user.id).catch(() => [] as TeamSummary[]);

    const upcomingDone = mineP.then((mine) => {
      setUpcoming(mine.filter((l) => l.match.status !== 'cancelled'));
      setLoading(false);
    });
    const nearbyDone = Promise.all([fetchOpenMatches(user.id).catch(() => [] as MatchListing[]), fetchForYouProfile(user.id).catch(() => null), joinedP]).then(
      ([open, tuned, joined]) => {
        const area = (profile?.area ?? '').toLowerCase();
        setNearby(tuned ? pickForYou(open, tuned, area, joined, 6) : open.filter((l) => !joined.has(l.match.id)).slice(0, 6));
      },
    );
    const teamsDone = teamsP.then((rows) => {
      setTeams(rows);
    });
    const circlesDone = Promise.all([fetchCircleUpdates(user.id).catch(() => ({ circles: [], updates: [] })), joinedP]).then(([circles, joined]) => {
      setCircleUpdates(circles.updates.filter((u) => !joined.has(u.match.id)));
      setInCircles(circles.circles.length);
      setCirclesLoading(false);
    });
    const needsDone = token ? fetchNeedsYou(token).then(setNeeds).catch(() => undefined) : null;
    const racesDone = token
      ? fetchMyRaces(token)
          .then((all) => {
            // Races still to come (and today's), soonest first.
            const since = Date.now() - 86_400_000;
            const due = all.filter((r) => r.race && r.race.status !== 'cancelled' && r.race.status !== 'finished' && r.distance && Date.parse(r.distance.startsAt) > since);
            setRaces(due.sort((a, b) => a.distance!.startsAt.localeCompare(b.distance!.startsAt)));
          })
          .catch(() => undefined)
      : null;
    await Promise.all([upcomingDone, nearbyDone, teamsDone, circlesDone, needsDone, racesDone]);
  }, [user, profile?.area, token]);
  useDataChanged(useCallback(() => { void reload().catch(() => undefined); }, [reload]));

  useEffect(() => {
    reload()
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load your day.'))
      .finally(() => {
        setLoading(false);
          setCirclesLoading(false);
      });
  }, [reload]);

  const { busyId, actionError, onJoin, celebration, dismissCelebration } = useMatchActions(reload);
  const sportName = useSportNames();
  const join = (l: MatchListing) => onJoin(l.match.id, l.joinedCount, l.match.title);

  // Someone who only runs things is not shown games to join. Anyone new, or who plays, is.
  const plays = !placesLoaded || places.length === 0 || upcoming.length > 0 || (sportsCount ?? 0) > 0 || savedIntents(user).includes('play');
  const teamLine = (base: string) => {
    const t = teams.find((x) => base === `/teams/${x.team.id}`);
    if (!t) return undefined;
    const sport = sportName(t.team.sport_id);
    const line = t.next
      ? `Next: ${t.next.opponent}${t.next.when ? ` · ${dayLabel(t.next.when)} ${timeLabel(t.next.when)}` : ''}`
      : t.last
        ? `Last: ${resultWord(t.last.us, t.last.them)} ${t.last.us}–${t.last.them} vs ${t.last.opponent}`
        : 'No games yet';
    return [sport ? sportLabel(sport) : null, line].filter(Boolean).join(' · ');
  };

  return (
    <div className="mx-auto flex max-w-[720px] flex-col gap-6 px-4 pt-4">
      {celebration ? <MatchFoundOverlay title={celebration.title} onClose={dismissCelebration} /> : null}

      <div>
        <p className="m-0 text-[13px] font-semibold text-muted">{longDate.format(new Date())}</p>
        <h1 className="m-0">
          {greeting()}
          {firstName ? `, ${firstName}` : ''}
        </h1>
      </div>

      <ErrorNote>{error ?? actionError}</ErrorNote>

      {pendingInvite && !loading ? (
        <Card className="flex items-center gap-3 p-3.5">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-hl text-hl-text">
            <Ticket size={20} />
          </span>
          <span className="flex-1">
            <strong>You have an invite</strong>
            <br />
            <span className="text-[13px] text-muted">Someone asked you to join them.</span>
          </span>
          <ButtonLink to={`/i/${encodeURIComponent(pendingInvite)}`} variant="primary" size="sm">
            Open
          </ButtonLink>
        </Card>
      ) : null}

      {needs.length > 0 && token ? <NeedsYouList items={needs} token={token} onChange={setNeeds} /> : null}

      {placesLoaded && places.length > 0 ? (
        <Section title="Your places" action={<SectionLink to="/places">All</SectionLink>}>
          <PlaceRows places={places.slice(0, 6)} sub={(p) => (p.type === 'team' ? teamLine(p.base) : undefined)} />
        </Section>
      ) : null}

      {races.length > 0 ? (
        <Section title="Your races">
          <Card className="overflow-hidden">
            {races.map((r) => (
              <ListRow
                key={r.entryId}
                to={`/races/${r.race!.id}`}
                title={r.race!.name}
                sub={[new Date(r.distance!.startsAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), r.distance!.name, r.runner, r.bib ? `Bib ${r.bib}` : null, r.status === 'pending_payment' ? 'Waiting for payment' : null].filter(Boolean).join(' · ')}
              />
            ))}
          </Card>
        </Section>
      ) : null}

      {pendingInvite ? null : <SetUpNext />}
      {token ? <MoneyDue token={token} /> : null}
      {token ? <SportsDayEntries token={token} /> : null}

      {plays ? (
        <>
      {/* Sports are no longer asked before you're in: a short nudge until some are picked. */}
      {sportsCount === 0 && !pendingInvite ? (
        <Card className="flex items-center gap-3 p-3.5">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-soft text-brand-text">
            <Trophy size={20} />
          </span>
          <span className="flex-1">
            <strong>Pick your sports</strong>
            <br />
            <span className="text-[13px] text-muted">So we can show you games and teams near you.</span>
          </span>
          <ButtonLink to="/you/settings#sports" variant="primary" size="sm">
            Pick
          </ButtonLink>
        </Card>
      ) : null}

      {loading ? (
        <Skeleton className="h-[330px]" />
      ) : upcoming.length === 0 ? (
        races.length > 0 ? null : (
        <Section title="Your next game">
          <EmptyState
            icon={<CalendarDays size={22} />}
            title="Nothing on the calendar"
            body="Join a game near you or host one. It shows up here with everything you need on the day."
            action={
              <div className="flex gap-2">
                <ButtonLink to="/explore" variant="primary" size="sm">
                  Find a game
                </ButtonLink>
              </div>
            }
          />
        </Section>
        )
      ) : (
        (() => {
          // One row per weekly series: its soonest game carries the later dates.
          const rows = collapseSeries(upcoming, (l) => ({ seriesId: l.match.series_id, startsAt: l.match.starts_at }));
          const [first, ...rest] = rows;
          return (
            <>
              <Section title={`Your next ${first && first.item.match.kind === 'players' ? activityNoun(first.item.sport?.name) : 'game'}`} action={<SectionLink to="/you#schedule">Schedule</SectionLink>}>
                {first ? <NextGameHero listing={first.item} laterDates={first.laterDates} /> : null}
              </Section>
              {rest.length > 0 ? (
                <Section title="Later">
                  <Card className="overflow-hidden">
                    {rest.map(({ item: l, laterDates }) => (
                      <ListRow
                        key={l.match.id}
                        to={`/games/${l.match.id}`}
                        leading={
                          <span className="flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-xl bg-surface-2 leading-none">
                            <span className="text-[10px] font-bold uppercase text-brand-text">{dayShort(l.match.starts_at, l.match.time_zone)}</span>
                            <span className="tnum text-[13px] font-extrabold">{timeLabel(l.match.starts_at, l.match.time_zone)}</span>
                          </span>
                        }
                        title={l.match.title}
                        sub={[l.sport ? sportLabel(l.sport.name) : null, laterDates.length ? seriesLine(l.match.starts_at, laterDates, l.match.time_zone) : dayLabel(l.match.starts_at, l.match.time_zone)].filter(Boolean).join(' · ')}
                      />
                    ))}
                  </Card>
                </Section>
              ) : null}
            </>
          );
        })()
      )}

        </>
      ) : null}

      {token ? <TodayLeagues token={token} /> : null}
      {token ? <TodayFollowing token={token} /> : null}

      {circlesLoading ? null : (
        <Section title="From your circles" action={<SectionLink to="/circles">{inCircles > 0 ? 'Circles' : 'Find circles'}</SectionLink>}>
          {circleUpdates.length === 0 ? (
            <Card className="flex items-center gap-3 p-3.5">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-text">
                <Radio size={20} />
              </span>
              <span className="text-[14px] text-muted">
                {inCircles > 0 ? 'Nothing new in your circles this week.' : 'Join a circle for your sport and area to hear what’s on first.'}
              </span>
            </Card>
          ) : (
            <Card className="overflow-hidden">
              {circleUpdates.map((u) => (
                <ListRow
                  key={u.match.id}
                  to={`/games/${u.match.id}`}
                  leading={
                    <span className="flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-xl bg-surface-2 leading-none">
                      <span className="text-[10px] font-bold uppercase text-brand-text">{dayShort(u.match.starts_at, u.match.time_zone)}</span>
                      <span className="tnum text-[13px] font-extrabold">{timeLabel(u.match.starts_at, u.match.time_zone)}</span>
                    </span>
                  }
                  title={u.match.title}
                  sub={u.circle.name}
                />
              ))}
            </Card>
          )}
        </Section>
      )}

      {plays && nearby.length > 0 ? (
        <Section title="Near you" action={<SectionLink to="/explore">Find more</SectionLink>}>
          <div className="flex flex-col gap-2.5">
            {nearby.map((l) => (
              <GameCard key={l.match.id} listing={l} onJoin={join} busy={busyId === l.match.id} />
            ))}
          </div>
        </Section>
      ) : null}

      {plays && !loading && upcoming.length === 0 && nearby.length === 0 ? (
        <Button variant="primary" block onClick={() => requestCreate('match')}>
          Host the first game in your area
        </Button>
      ) : null}
      <p className="m-0 pb-2 text-center text-[12px] text-muted">
        <Link to="/notifications" className="text-muted">
          Notifications
        </Link>
      </p>
    </div>
  );
}

function resultWord(us: number | null, them: number | null): string {
  if (us == null || them == null) return '';
  return us > them ? 'Won' : us < them ? 'Lost' : 'Drew';
}

// So a fan who plays for nobody still has their leagues one tap away.
function TodayLeagues({ token }: { token: string }) {
  const [leagues, setLeagues] = useState<{ id: string; name: string; logo_url: string | null }[]>([]);
  useEffect(() => {
    fetchFollowedLeagues(token).then((r) => setLeagues(r.leagues)).catch(() => setLeagues([]));
  }, [token]);
  if (!leagues.length) return null;
  return (
    <Section title="Leagues you follow" action={<SectionLink to="/leagues">All</SectionLink>}>
      <Card className="overflow-hidden">
        {leagues.slice(0, 5).map((l) => (
          <ListRow key={l.id} to={`/leagues/${l.id}`} leading={<Crest id={l.id} name={l.name} src={l.logo_url} />} title={l.name} />
        ))}
      </Card>
    </Section>
  );
}

// The latest three things from the creators, teams and events you follow. Hidden until you follow something.
function TodayFollowing({ token }: { token: string }) {
  const [items, setItems] = useState<FeedItem[] | null>(null);
  useEffect(() => {
    fetchFollowing(token)
      .then((f) => setItems(f.items.slice(0, 3)))
      .catch(() => setItems([]));
  }, [token]);
  if (!items || items.length === 0) return null;
  return (
    <Section title="Following" action={<SectionLink to="/circles?tab=following">All</SectionLink>}>
      <div className="flex flex-col gap-3">
        {items.map((it, i) => (
          <FeedCard key={i} item={it} />
        ))}
      </div>
    </Section>
  );
}
