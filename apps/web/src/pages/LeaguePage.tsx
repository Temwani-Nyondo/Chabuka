import { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Bell, Share2 } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import * as api from '../lib/leagues';
import type { AllTimeRow, ClaimState, LeagueGame, LeagueView } from '../lib/leagues';
import { runAction } from '../lib/api';
import { fetchFollowState } from '../lib/social';
import { pointsLine, standingsProfile } from '@chabuka/shared';
import LeagueTable from '../components/league/LeagueTable';
import PlayerTable from '../components/tie/PlayerTable';
import Organise from '../components/league/Organise';
import { sportLabel } from '../components/GameCard';
import { fieldCls } from '../components/CompetitionForms';
import { Badge, Button, ButtonLink, Card, Crest, EmptyState, ErrorNote, ListRow, PageHeader, Segmented, Sheet, Skeleton } from '../components/ui';

// One league, for anyone: its table (this season or all time), fixtures and teams, following it, and "this is my team".
// Organisers and scorers also get a Home tab, and their tools sit in the tab they belong to. Team names only, never players.

type Tab = 'home' | 'fixtures' | 'table' | 'teams';
// Older links: the previous tab names still land in the right place.
const OLD_TABS: Record<string, Tab> = { games: 'fixtures', history: 'table', organise: 'home' };

export default function LeaguePage() {
  const { id = '' } = useParams();
  const { session } = useAuth();
  const token = session?.access_token ?? null;
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<LeagueView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seasonId, setSeasonId] = useState<string | null>(null);
  const [divisionId, setDivisionId] = useState<string | null>(null);
  const [following, setFollowing] = useState<boolean | null>(null);
  const [alerts, setAlerts] = useState({ kickoff: false, final: true, weekly: true });
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [team, setTeam] = useState<string | null>(null);
  const [allTime, setAllTime] = useState<AllTimeRow[] | null>(null);
  const [span, setSpan] = useState<'season' | 'all'>(params.get('tab') === 'history' ? 'all' : 'season');

  const load = useCallback(() => {
    api.fetchLeague(token, id, seasonId).then(setView).catch((e: Error) => setError(e.message));
  }, [token, id, seasonId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (token) {
      fetchFollowState(token, 'league', id)
        .then((r) => {
          setFollowing(r.following);
          if (r.alerts) setAlerts(r.alerts);
        })
        .catch(() => undefined);
    }
  }, [token, id]);

  const wanted = params.get('tab') ?? '';
  const asked = OLD_TABS[wanted] ?? (['home', 'fixtures', 'table', 'teams'].includes(wanted) ? (wanted as Tab) : null);
  // Whoever runs it opens on Home; everyone else on the table.
  const tab: Tab = asked && (asked !== 'home' || view?.role) ? asked : view?.role ? 'home' : 'table';
  const setTab = (t: Tab) => {
    params.set('tab', t);
    setParams(params, { replace: true });
  };

  useEffect(() => {
    if (tab === 'table' && span === 'all' && !allTime) api.fetchAllTime(token, id).then((r) => setAllTime(r.rows)).catch(() => setAllTime([]));
  }, [tab, span, allTime, token, id]);

  if (error) return <div className="mx-auto max-w-2xl px-4 py-6"><ErrorNote>{error}</ErrorNote></div>;
  if (!view) return <div className="mx-auto max-w-2xl px-4 py-6"><Skeleton className="h-64" /></div>;

  const division = view.divisions.find((d) => d.id === divisionId) ?? view.divisions[0] ?? null;
  const names = new Map(view.teams.map((t) => [t.id, t.name]));
  const name = (teamId: string | null) => (teamId ? names.get(teamId) ?? 'Team' : 'TBC');
  const season = view.seasons.find((s) => s.id === view.seasonId);

  const toggleFollow = async () => {
    if (!token) return;
    const next = !following;
    setFollowing(next);
    await runAction(next ? 'follow' : 'unfollow', { subjectType: 'league', subjectId: id }, token).catch(() => setFollowing(!next));
  };
  const toggleAlert = (key: keyof typeof alerts) => {
    if (!token) return;
    const before = alerts;
    setAlerts({ ...before, [key]: !before[key] });
    void api.setFollowAlerts(token, id, { [key]: !before[key] }).catch(() => setAlerts(before));
  };
  const share = () => {
    const url = `${window.location.origin}/leagues/${id}`;
    if (navigator.share) void navigator.share({ title: view.league.name, url }).catch(() => undefined);
    else window.open(api.whatsappShare(`${view.league.name}: ${url}`), '_blank', 'noreferrer');
  };

  const rounds = new Map<number, LeagueGame[]>();
  for (const f of division?.fixtures ?? []) rounds.set(f.round ?? 0, [...(rounds.get(f.round ?? 0) ?? []), f]);

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 pb-24 pt-4">
      <PageHeader
        title={view.league.name}
        sub={[view.league.sport ? sportLabel(view.league.sport) : null, view.league.area, view.league.org?.name, `${view.followers} following`].filter(Boolean).join(' · ')}
        back={token ? '/leagues' : '/'}
        actions={
          <>
            {token ? (
              <Button size="sm" variant={following ? 'secondary' : 'primary'} onClick={() => void toggleFollow()}>{following ? 'Following' : 'Follow'}</Button>
            ) : (
              <ButtonLink to="/login" size="sm" variant="primary">Follow</ButtonLink>
            )}
            {following ? <Button size="sm" icon={<Bell size={15} />} aria-label="Alerts" onClick={() => setAlertsOpen(true)}>Alerts</Button> : null}
            <Button size="sm" icon={<Share2 size={15} />} onClick={share}>Share</Button>
          </>
        }
      />
      {view.seasons.length > 1 ? (
        <select className={fieldCls} aria-label="Season" value={view.seasonId ?? ''} onChange={(e) => { setSeasonId(e.target.value); setDivisionId(null); }}>
          {view.seasons.map((s) => (
            <option key={s.id} value={s.id}>{`${s.label}${s.champion ? `, won by ${s.champion}` : ''}`}</option>
          ))}
        </select>
      ) : null}
      {season?.status === 'finished' && season.champion ? <p className="m-0 rounded-xl bg-hl px-3 py-2 text-[14px] font-semibold text-hl-text">{season.champion} won {season.label}.</p> : null}
      <Segmented<Tab>
        className={view.role ? 'hidden lg:flex' : undefined}
        label="League sections"
        value={tab}
        onChange={setTab}
        options={[
          ...(view.role ? [{ value: 'home' as const, label: 'Home' }] : []),
          { value: 'fixtures', label: 'Games' },
          { value: 'table', label: 'Table' },
          { value: 'teams', label: 'Teams' },
        ]}
      />
      {view.divisions.length > 1 && !(tab === 'table' && span === 'all') ? (
        <Segmented<string> label="Division" value={division?.id ?? ''} onChange={setDivisionId} options={view.divisions.map((d) => ({ value: d.id, label: d.name ?? `Division ${d.rank}` }))} />
      ) : null}

      {tab === 'table' ? (
        <>
          {view.seasons.length > 1 ? (
            <Segmented<'season' | 'all'> label="Which table" value={span} onChange={setSpan} options={[{ value: 'season', label: season?.label ?? 'This season' }, { value: 'all', label: 'All time' }]} />
          ) : null}
          {span === 'season' ? (
            division && division.table.length ? (
              <>
                <LeagueTable rows={division.table} name={name} sport={view.league.sport} unit={division.unit} onTeam={setTeam} />
                {division.points.extra ? <p className="m-0 text-[13px] text-muted">{pointsLine(division.points, division.unit)}</p> : null}
                {division.corrections.map((c) => (
                  <p key={c.id} className="m-0 text-[13px] text-muted">{name(c.teamId)}: {c.points > 0 ? '+' : ''}{c.points} points. {c.reason}</p>
                ))}
                {division.showPlayers ? <PlayerTable token={token} competitionId={division.id} unit={standingsProfile(view.league.sport).unit} /> : null}
              </>
            ) : (
              <EmptyState title="No teams yet" />
            )
          ) : !allTime ? (
            <Skeleton className="h-40" />
          ) : (
            <>
              <Card>
                {view.seasons.map((s) => (
                  <ListRow key={s.id} title={s.label} trailing={<span className="text-[14px] text-muted">{s.champion ?? (s.status === 'open' ? 'Being played' : 'No champion')}</span>} />
                ))}
              </Card>
              <LeagueTable rows={allTime} sport={view.league.sport} name={(t) => allTime.find((r) => r.teamId === t)?.name ?? 'Team'} />
            </>
          )}
        </>
      ) : null}

      {view.role && token && division && tab !== 'table' ? <Organise part={tab} view={view} token={token} divisionId={division.id} onChanged={load} /> : null}

      {tab === 'fixtures' ? (
        rounds.size ? (
          [...rounds.entries()].map(([round, games]) => (
            <div key={round} className="flex flex-col gap-1.5">
              {round ? <strong className="text-[13px] text-muted">Round {round}</strong> : null}
              <Card>
                {games.map((g) => (
                  <ListRow
                    key={g.id}
                    to={`/match/fixture/${g.id}`}
                    chevron={false}
                    title={`${name(g.homeTeamId)} v ${name(g.awayTeamId)}`}
                    sub={[api.gameTime(g.startsAt, view.timeZone), g.venue, g.note].filter(Boolean).join(' · ')}
                    trailing={g.status === 'finished' ? <strong className="tnum">{g.homeScore}–{g.awayScore}</strong> : g.status === 'live' ? <Badge tone="live">Live</Badge> : null}
                  />
                ))}
              </Card>
            </div>
          ))
        ) : (
          <EmptyState title="No games yet" />
        )
      ) : null}

      {/* Organisers get their own list with claim links; scorers and everyone else see the teams in this division. */}
      {tab === 'teams' && view.role !== 'organiser' ? (
        division && division.table.length ? (
          <Card>
            {division.table.map((r) => (
              <ListRow key={r.teamId} title={name(r.teamId)} onClick={() => setTeam(r.teamId)} />
            ))}
          </Card>
        ) : (
          <EmptyState title="No teams yet" />
        )
      ) : null}

      <Sheet open={alertsOpen} onClose={() => setAlertsOpen(false)} title="Alerts for this league">
        <div className="flex flex-col gap-3">
          {([['kickoff', 'When a game kicks off'], ['final', 'Final scores'], ['weekly', 'A round-up each Monday']] as const).map(([key, label]) => (
            <label key={key} className="flex items-center gap-3 text-[15px]">
              <input type="checkbox" className="h-5 w-5" checked={alerts[key]} onChange={() => toggleAlert(key)} />
              {label}
            </label>
          ))}
        </div>
      </Sheet>
      <Sheet open={team !== null} onClose={() => setTeam(null)} title={name(team)}>
        {team ? <TeamSheet teamId={team} name={name(team)} token={token} colour={view.teams.find((t) => t.id === team)?.logoUrl ?? null} /> : null}
      </Sheet>
    </div>
  );
}

function TeamSheet({ teamId, name, token, colour }: { teamId: string; name: string; token: string | null; colour: string | null }) {
  const [state, setState] = useState<ClaimState | null>(null);
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (token) api.fetchClaimState(token, teamId).then(setState).catch(() => undefined);
  }, [token, teamId]);

  const claim = async () => {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      await api.claimTeam(token, teamId, message.trim());
      setSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send it.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <span className="flex items-center gap-3">
        <Crest name={name} id={teamId} src={colour} size={44} />
        <Link to={`/teams/${teamId}`} className="font-semibold text-brand-text">Open the team page</Link>
      </span>
      {!token ? (
        <p className="m-0 text-[14px]">Is this your team? <Link to="/login" className="font-semibold text-brand-text">Sign in to claim it.</Link></p>
      ) : sent || state?.requested ? (
        <p className="m-0 text-[14px]">Your request is with the organiser. You will be told when they answer.</p>
      ) : state && !state.claimed && !state.runsCompetition ? (
        <>
          <strong className="text-[15px]">Is this your team?</strong>
          <p className="m-0 text-[14px] text-muted">Claim it to pick your squad, see who is available and post scores. The organiser checks first.</p>
          <input className={fieldCls} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. I am the captain, call me on…" maxLength={300} aria-label="Message to the organiser" />
          <ErrorNote>{error}</ErrorNote>
          <Button variant="primary" disabled={busy} onClick={() => void claim()}>This is my team</Button>
        </>
      ) : null}
    </div>
  );
}
