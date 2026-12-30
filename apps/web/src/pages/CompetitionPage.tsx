import { useDataChanged } from '../lib/dataChanged';
import { directionsTo } from '../lib/directions';
import SquadSheet from '../components/league/SquadSheet';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  Globe,
  HandHeart,
  MessageCircle,
  MapPin,
  Phone,
  Plus,
  ScrollText,
  Share2,
  Shirt as ShirtIcon,
  Trophy,
  Users,
} from 'lucide-react';
import { CATEGORY_LABELS, competitionStatusLabel, formatLabel, SPONSOR_TIERS, SPONSOR_TIER_LABELS, roundName, isDrawFormat, madeOfGames, pointsLine, pointsRuleOf, scoreUnit, standingsProfile, tiebreakLabel, tiebreakLine, tiebreakOrder, TIEBREAK_KEYS, tieRulesOf } from '@chabuka/shared';
import type { Fixture, StandingsColumn, StandingsProfile, TiebreakKey } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { usePlaces } from '../lib/places';
import { addEntryTeamAction, captainLinksAction, followCompetitionAction, groupInviteLinkAction, runAction } from '../lib/api';
import LinkShare from '../components/LinkShare';
import SpectatorTickets from '../components/SpectatorTickets';
import EntryFee from '../components/EntryFee';
import Fundraising from '../components/Fundraising';
import Sponsorship from '../components/Sponsorship';
import ImpactTools from '../components/ImpactTools';
import EventVenue from '../components/EventVenue';
import { fetchCompetitionView, fetchOrganiserEntries } from '../lib/competitions';
import type { CompetitionView, PrivateEntry } from '../lib/competitions';
import { sportBackdrop, sportLabel } from '../components/GameCard';
import ResultSheet from '../components/ResultSheet';
import DrawView from '../components/draw/DrawView';
import DrawSetup from '../components/draw/DrawSetup';
import DayBoard from '../components/day/DayBoard';
import MatchSetup from '../components/tie/MatchSetup';
import { Num } from '../components/tie/parts';
import PointsForm from '../components/tie/PointsForm';
import PlayerTable from '../components/tie/PlayerTable';
import { leagueAction } from '../lib/leagues';
import { fetchCourtNames, fetchPerformers } from '../lib/courts';
import type { Performer } from '../lib/courts';
import type { DrawPreview } from '../lib/pool';
import { boxesFromFixtures } from '../lib/draw';
import SpacePicker from '../components/SpacePicker';
import {
  EventDetailsFields,
  Field,
  RegistrationFields,
  SponsorManager,
  detailsToInput,
  fieldCls,
  registrationToInput,
} from '../components/CompetitionForms';
import type { EventDetails, RegistrationSettings } from '../components/CompetitionForms';
import { Badge, Button, ButtonLink, Card, Crest, EmptyState, ErrorNote, Section, Segmented, Sheet, Skeleton, buttonClass, cx } from '../components/ui';
import PublishToCircle from '../components/PublishToCircle';

type Tab = 'overview' | 'table' | 'fixtures' | 'teams' | 'news' | 'manage';

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

function dateRange(start: string, end?: string | null): string {
  const s = new Date(start);
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };
  if (!end || end === start) return s.toLocaleDateString(undefined, opts);
  return `${s.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} – ${new Date(end).toLocaleDateString(undefined, opts)}`;
}

function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function CompetitionPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const here = usePlaces().here;
  const { user, session } = useAuth();
  const token = session?.access_token;
  const [view, setView] = useState<CompetitionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [walkoverFor, setWalkoverFor] = useState<Fixture | null>(null);
  const [walkoverBy, setWalkoverBy] = useState<number | null>(null);
  const [resultFor, setResultFor] = useState<Fixture | null>(null);
  const [scheduleFor, setScheduleFor] = useState<Fixture | null>(null);
  const [squadFor, setSquadFor] = useState<{ id: string; name: string } | null>(null);
  // Court, table and pitch names, to show on the draw and the fixtures.
  const [courtNames, setCourtNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (!token || !id || !view?.fixtures.length) return;
    fetchCourtNames(token, id)
      .then((list) => setCourtNames(new Map(list.map((c) => [c.id, c.label]))))
      .catch(() => undefined);
  }, [token, id, view?.fixtures.length]);

  const [performers, setPerformers] = useState<Performer[]>([]);
  useEffect(() => {
    if (!token || !id) return;
    fetchPerformers(token, id).then(setPerformers).catch(() => undefined);
  }, [token, id, view?.fixtures.length]);

  const reload = useCallback(async () => {
    if (!user) return;
    setView(await fetchCompetitionView(id, user.id));
  }, [id, user]);
  useDataChanged(reload);

  useEffect(() => {
    reload().catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load this competition.'));
  }, [reload]);

  // Races have their own page (distances, courses, finish line, results).
  useEffect(() => {
    if (view?.competition.kind === 'race') navigate(`/races/${view.competition.id}`, { replace: true });
    if ((view?.competition.kind as string) === 'golf_day') navigate(`/golf/${view!.competition.id}`, { replace: true });
  }, [view, navigate]);

  const tabParam = params.get('tab') as Tab | null;
  const setTab = (t: Tab) => {
    params.set('tab', t);
    setParams(params, { replace: true });
  };

  const act = async (fn: (t: string) => Promise<unknown>, done: string) => {
    if (!token) return false;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn(token);
      await reload();
      if (done) setNotice(done);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const openResult = (f: Fixture) => {
    setError(null);
    setResultFor(f);
  };

  // From "Needs you" or a scoreboard: open that game's result straight away, once.
  const wanted = params.get('result');
  useEffect(() => {
    if (!wanted || !view) return;
    const f = view.fixtures.find((x) => x.id === wanted);
    if (f && f.home_team_id && f.away_team_id) setResultFor(f);
    params.delete('result');
    setParams(params, { replace: true });
  }, [wanted, view, params, setParams]);

  if (!view) {
    return (
      <div className="mx-auto flex max-w-[960px] flex-col gap-3 px-4 pt-4">
        {error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-56" />}
      </div>
    );
  }

  const c = view.competition;
  const hasOwnBar = here?.base === `/competitions/${c.id}`;
  const approved = view.entries.filter((e) => e.status === 'approved');
  const pending = view.entries.filter((e) => e.status === 'pending');
  const hasTable = view.fixtures.length > 0 && (view.tables.length > 0 || !!view.knockout);
  const tabs: { value: Tab; label: string }[] = [
    { value: 'overview', label: 'Overview' },
    ...(hasTable || view.isOrganiser ? [{ value: 'table' as Tab, label: isDrawFormat(c.format) ? 'Draw' : 'Table' }] : []),
    ...(view.fixtures.length || view.isOrganiser ? [{ value: 'fixtures' as Tab, label: 'Games' }] : []),
    { value: 'teams', label: `Teams ${approved.length}` },
    { value: 'news', label: 'News' },
    ...(view.isOrganiser ? [{ value: 'manage' as Tab, label: pending.length ? `Manage · ${pending.length}` : 'Manage' }] : []),
  ];
  const tab: Tab = tabs.some((t) => t.value === tabParam) ? (tabParam as Tab) : 'overview';
  const banner = c.banner_url || sportBackdrop(view.sport?.name);
  const closesAt = c.registration_closes_at ? new Date(c.registration_closes_at) : null;
  const open = c.status === 'registration' && (!closesAt || closesAt.getTime() > Date.now());
  const full = approved.length + pending.length >= c.max_entries;
  const walkoverScore = tieRulesOf(c.tie_rules).target ?? 3;
  const teamName = (tid: string | null | undefined) => (tid ? (view.teams.get(tid)?.name ?? 'Team') : 'To be decided');

  const share = async () => {
    // Public events share the page anyone can open without signing in; private ones share the in-app page.
    const url = c.visibility === 'private' ? `${window.location.origin}/competitions/${c.id}` : `${window.location.origin}/e/${c.id}`;
    try {
      if (navigator.share) await navigator.share({ title: c.name, url });
      else {
        await navigator.clipboard.writeText(url);
        setNotice('Link copied.');
      }
    } catch {
      // Share dismissed.
    }
  };

  const cta = (() => {
    if (view.myEntry?.status === 'approved') return <Badge tone="brand">Your team is in</Badge>;
    if (view.myEntry?.status === 'pending') return <Badge tone="hl">Entry waiting for approval</Badge>;
    if (open && !full) {
      return (
        <ButtonLink to={`/competitions/${c.id}/register`} variant="primary" size="lg">
          Enter a team
        </ButtonLink>
      );
    }
    if (c.status === 'registration') return <Badge tone="muted">{full ? 'Entries full' : 'Entries closed'}</Badge>;
    return null;
  })();

  return (
    <div className="mx-auto flex max-w-[960px] flex-col gap-5 pb-10">
      {/* Event header */}
      <section className="relative overflow-hidden bg-cover bg-center text-white lg:mt-4 lg:rounded-3xl" style={{ backgroundImage: `url(${banner})` }}>
        <div className="absolute inset-0 bg-black/55" aria-hidden="true" />
        <div className="relative flex flex-col gap-3 px-4 pb-5 pt-2 sm:px-6 sm:pb-7">
          <div className="-mx-2.5 flex h-12 items-center justify-between">
            <button type="button" aria-label="Back" onClick={() => navigate(-1)} className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl border-0 bg-transparent text-white">
              <ChevronLeft size={22} />
            </button>
            <button type="button" aria-label="Share" onClick={() => void share()} className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl border-0 bg-transparent text-white">
              <Share2 size={19} />
            </button>
          </div>
          <div className="mt-8 flex flex-wrap gap-1.5">
            <span className="rounded-full bg-white/90 px-2.5 py-0.5 text-[12px] font-bold text-[#0e1411]">{CATEGORY_LABELS[c.category]}</span>
            <span className="rounded-full bg-black/35 px-2.5 py-0.5 text-[12px] font-bold">{formatLabel(c.format)}</span>
            {view.sport ? <span className="rounded-full bg-black/35 px-2.5 py-0.5 text-[12px] font-bold">{sportLabel(view.sport.name)}</span> : null}
            <span className="rounded-full bg-black/35 px-2.5 py-0.5 text-[12px] font-bold">{competitionStatusLabel(c.status, c.starts_on)}</span>
          </div>
          <h1 className="m-0 max-w-[22ch] text-[30px] leading-tight text-white sm:text-[38px]">{c.name}</h1>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[14px] text-white/90">
            <span className="inline-flex items-center gap-1.5">
              <CalendarDays size={15} /> {dateRange(c.starts_on, c.ends_on)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <MapPin size={15} /> {view.venueName ?? c.location ?? c.area}
              {directionsTo(c.location_lat, c.location_lng) ? <a className="font-semibold text-brand-text" href={directionsTo(c.location_lat, c.location_lng)!} target="_blank" rel="noreferrer">Directions</a> : null}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Users size={15} /> {approved.length}/{c.max_entries} teams
            </span>
          </div>
          {c.host_name || view.organiserName ? (
            <div className="flex items-center gap-2 text-[14px]">
              {c.host_logo_url ? <img src={c.host_logo_url} alt="" className="h-8 w-8 rounded-lg bg-white object-contain p-0.5" /> : null}
              <span className="text-white/85">
                Hosted by <strong className="text-white">{c.host_name || view.organiserName}</strong>
              </span>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {cta}
            {!view.following && !view.isOrganiser ? (
              <Button size="lg" disabled={busy} onClick={() => void act((t) => followCompetitionAction(c.id, t), 'You’ll get the results and news.')}>
                Follow
              </Button>
            ) : view.following ? (
              <span className="rounded-full bg-black/35 px-3 py-1.5 text-[13px] font-semibold">Following</span>
            ) : null}
          </div>
        </div>
      </section>

      <div className="flex flex-col gap-5 px-4">
        <div className={cx('no-scrollbar -mx-4 overflow-x-auto px-4', hasOwnBar && 'hidden lg:block')}>
          <Segmented label="Competition sections" value={tab} onChange={setTab} options={tabs} className="min-w-max" />
        </div>
        {notice ? <p className="m-0 text-[14px] font-semibold text-brand-text" role="status">{notice}</p> : null}
        <ErrorNote>{error}</ErrorNote>

        {tab === 'overview' ? <Overview view={view} open={open} closesAt={closesAt} /> : null}
        {tab === 'overview' && token && (c.kind === 'tournament' || c.kind === 'league') ? <EntryFee token={token} competitionId={c.id} /> : null}
        {tab === 'overview' && token ? <Fundraising token={token} competitionId={c.id} manage={false} /> : null}

        {tab === 'table' && !hasTable ? <p className="m-0 text-[14px] text-muted">The table appears once the games are made.</p> : null}
        {tab === 'fixtures' && !view.fixtures.length ? <p className="m-0 text-[14px] text-muted">No games yet. Add the teams, then make the games under Manage.</p> : null}

        {tab === 'table' ? (
          <div className="flex flex-col gap-5">
            {performers.length > 0 ? (
              <Section title="Top performers">
                <Card className="overflow-x-auto">
                  <table className="tnum w-full border-collapse text-[13px]">
                    <thead>
                      <tr className="text-[11px] font-bold text-muted"><th className="px-3 py-2 text-left">Player</th><th className="px-2 text-center">Goals</th><th className="px-2 text-center">Assists</th><th className="px-2 pr-3 text-center">MVP</th></tr>
                    </thead>
                    <tbody>
                      {performers.map((p) => (
                        <tr key={p.userId} className="border-t border-line">
                          <td className="px-3 py-2"><span className="font-bold">{p.name}</span>{p.teamName ? <span className="text-muted"> · {p.teamName}</span> : null}</td>
                          <td className="px-2 text-center">{p.goals}</td><td className="px-2 text-center">{p.assists}</td><td className="px-2 pr-3 text-center">{p.mvps}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Card>
              </Section>
            ) : null}
            {view.tables.map((t) => (
              <Section key={t.label ?? 'league'} title={t.label ? `Group ${t.label}` : 'Table'}>
                <LeagueTable rows={t.rows} view={view} advance={c.format === 'groups_knockout' ? (c.advance_per_group ?? 2) : 0} />
              </Section>
            ))}
            {c.ties && tieRulesOf(c.tie_rules).showPlayers ? <PlayerTable token={token ?? null} competitionId={c.id} unit={standingsProfile(view.sport?.name).unit} /> : null}
            {view.knockout ? (
              <Section title={view.tables.length ? 'Knockout' : 'The draw'}>
                <DrawView
                  onOpen={(b) => navigate(`/match/fixture/${b.id}`)}
                  boxes={boxesFromFixtures(view.fixtures, view.teams, {
                    mine: view.myTeams.map((m) => m.team.id),
                    seeds: new Map(view.entries.filter((e) => e.seed != null).map((e) => [e.team_id, e.seed as number])),
                    courts: courtNames,
                  })}
                />
              </Section>
            ) : c.format === 'groups_knockout' ? (
              <p className="m-0 text-[14px] text-muted">The knockout is drawn when the group games are done.</p>
            ) : null}
          </div>
        ) : null}

        {tab === 'fixtures' && view.fixtures.length ? (
          <FixtureList
            view={view}
            courtNames={courtNames}
            teamName={teamName}
            onReport={openResult}
            onConfirm={(f) => void act((t) => runAction('confirm_result', { fixtureId: f.id }, t), 'Result confirmed.')}
            onSchedule={(f) => setScheduleFor(f)}
            onWalkover={(f) => setWalkoverFor(f)}
            busy={busy}
          />
        ) : null}

        {tab === 'teams' ? (
          approved.length === 0 ? (
            <EmptyState icon={<Users size={22} />} title="No teams yet" body={open ? 'Be the first to enter.' : 'Entries are closed.'} />
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {approved.map((e) => {
                const team = view.teams.get(e.team_id);
                const squads = !!token && (c.kind === 'league' || madeOfGames(c)) && (view.isOrganiser || view.myTeams.some((m) => m.team.id === e.team_id));
                return (
                  <div key={e.team_id} className="flex flex-col gap-1.5">
                  <Link to={`/teams/${e.team_id}`} className="flex items-center gap-3 rounded-2xl border border-line bg-surface p-3 text-ink no-underline hover:border-line-strong">
                    <Crest id={e.team_id} name={team?.name ?? 'Team'} src={team?.logo_url} size={40} />
                    <span className="min-w-0 flex-1">
                      <strong className="block truncate">{team?.name ?? 'Team'}</strong>
                      <span className="text-[13px] text-muted">{[team?.area, e.group_label ? `Group ${e.group_label}` : null].filter(Boolean).join(' · ')}</span>
                    </span>
                  </Link>
                  {squads ? <Button size="sm" onClick={() => setSquadFor({ id: e.team_id, name: team?.name ?? 'Team' })}>Squad</Button> : null}
                  </div>
                );
              })}
            </div>
          )
        ) : null}

        {tab === 'news' ? <News view={view} busy={busy} onPost={(text) => act((t) => runAction('post_announcement', { competitionId: c.id, text, type: 'update' }, t), 'Posted.')} /> : null}

        {token ? <SquadSheet token={token} competitionId={c.id} team={squadFor} onClose={() => setSquadFor(null)} /> : null}
        {tab === 'manage' && view.isOrganiser ? <Manage view={view} busy={busy} act={act} onSettle={openResult} onSchedule={(f) => setScheduleFor(f)} reload={reload} /> : null}
      </div>

      <Sheet open={walkoverFor !== null} onClose={() => setWalkoverFor(null)} title="One team didn’t turn up">
        {walkoverFor ? (
          <div className="flex flex-col gap-3">
            <Num label="The other team wins by" min={1} max={500} value={walkoverBy ?? walkoverScore} onChange={setWalkoverBy} />
            <p className="m-0 text-[14px] text-muted">It goes in as {walkoverBy ?? walkoverScore}-0. No player’s record changes.</p>
            {(['home', 'away'] as const).map((side) => {
              const out = side === 'home' ? walkoverFor.home_team_id : walkoverFor.away_team_id;
              return (
                <Button
                  key={side}
                  disabled={busy}
                  onClick={() =>
                    void act((t) => leagueAction(t, 'award-result', { fixtureId: walkoverFor.id, kind: 'walkover', homeScore: side === 'home' ? 0 : walkoverBy ?? walkoverScore, awayScore: side === 'home' ? (walkoverBy ?? walkoverScore) : 0 }), 'Walkover recorded.').then((ok) => ok && setWalkoverFor(null))
                  }
                >
                  {teamName(out)} didn’t turn up
                </Button>
              );
            })}
          </div>
        ) : null}
      </Sheet>

      <Sheet
        open={resultFor !== null}
        onClose={() => setResultFor(null)}
        title={!view.isOrganiser ? 'Report the result' : resultFor?.status === 'finished' ? 'Correct the result' : resultFor?.status === 'disputed' ? 'Settle the result' : 'Enter the result'}
      >
        {resultFor && token ? (
          <ResultSheet
            key={resultFor.id}
            token={token}
            target={{ fixtureId: resultFor.id }}
            home={teamName(resultFor.home_team_id)}
            away={teamName(resultFor.away_team_id)}
            sport={view.sport?.name}
            knockout={resultFor.stage === 'knockout'}
            finalWord={view.isOrganiser}
            current={
              resultFor.status === 'finished' && resultFor.home_score != null && resultFor.away_score != null
                ? { home: resultFor.home_score, away: resultFor.away_score, confirmed: !resultFor.result_note?.startsWith('From the scoreboard') }
                : null
            }
            suggested={
              resultFor.status === 'finished'
                ? { home: 0, away: 0, winner: sideOf(resultFor, resultFor.winner_team_id) }
                : resultFor.reported_home != null && resultFor.reported_away != null
                  ? { home: resultFor.reported_home, away: resultFor.reported_away, winner: sideOf(resultFor, resultFor.reported_winner) }
                  : null
            }
            busy={busy}
            error={error}
            saveLabel={view.isOrganiser ? 'Save result' : 'Send result'}
            note={
              resultFor.status === 'disputed' && resultFor.reported_home != null ? (
                <span className="flex items-start gap-2 rounded-xl bg-hl p-3 text-hl-text">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" /> The captains disagree. The first report was {resultFor.reported_home}–{resultFor.reported_away}. Your decision is final.
                </span>
              ) : view.isOrganiser ? (
                'As organiser, your result counts straight away.'
              ) : (
                'The other captain confirms it. If they report a different score, the organiser decides.'
              )
            }
            onSave={async (r) => {
              const f = resultFor;
              let message = 'Saved.';
              const ok = await act(async (t) => {
                const out = await runAction<{ state: string }>(
                  'report_result',
                  {
                    fixtureId: f.id,
                    homeScore: r.home,
                    awayScore: r.away,
                    winnerTeamId: r.winner ? (r.winner === 'home' ? f.home_team_id : f.away_team_id) : undefined,
                    ...(r.replace ? { replace: true } : {}),
                    ...(r.endBoard ? { endBoard: true } : {}),
                  },
                  t,
                );
                message =
                  out.state === 'final' ? (r.replace ? 'Result corrected.' : 'Result in.') : out.state === 'disputed' ? 'The other captain reported a different score. The organiser will decide.' : 'Sent. The other captain confirms it.';
              }, '');
              if (ok) {
                setNotice(message);
                setResultFor(null);
              }
            }}
            onPostpone={
              view.isOrganiser && resultFor.status !== 'finished'
                ? () => {
                    setScheduleFor(resultFor);
                    setResultFor(null);
                  }
                : undefined
            }
            onWithdraw={
              view.isOrganiser && resultFor.status === 'finished'
                ? () => {
                    const f = resultFor;
                    void act((t) => runAction('withdraw_result', { fixtureId: f.id }, t), 'Result taken back. The game waits for a new one.').then((ok) => ok && setResultFor(null));
                  }
                : undefined
            }
          />
        ) : null}
      </Sheet>

      <Sheet open={scheduleFor !== null} onClose={() => setScheduleFor(null)} title="Schedule the game">
        {scheduleFor ? (
          <ScheduleForm
            key={scheduleFor.id}
            f={scheduleFor}
            busy={busy}
            venueId={view.competition.venue_id ?? null}
            onSubmit={async (patch) => {
              if (await act((t) => runAction('schedule_fixture', { fixtureId: scheduleFor.id, ...patch }, t), 'Saved. Both squads are told.')) setScheduleFor(null);
            }}
          />
        ) : null}
      </Sheet>
    </div>
  );
}

function Overview({ view, open, closesAt }: { view: CompetitionView; open: boolean; closesAt: Date | null }) {
  const c = view.competition;
  const facts: [string, ReactNode][] = [
    ['Format', formatLabel(c.format)],
    ['Teams', `Up to ${c.max_entries}`],
    ...(c.team_size_min || c.team_size_max ? ([['Squad size', `${c.team_size_min ?? 1}–${c.team_size_max ?? 'any'} players`]] as [string, ReactNode][]) : []),
    ...(c.entry_fee_note ? ([['Entry fee', c.entry_fee_note]] as [string, ReactNode][]) : []),
    ...(!isDrawFormat(c.format) ? ([['Points', pointsLine(pointsRuleOf(c), scoreUnit(c, standingsProfile(view.sport?.name ?? null).unit))]] as [string, ReactNode][]) : []),
    ...(closesAt && c.status === 'registration' ? ([['Entries close', `${dayFmt.format(closesAt)} ${timeFmt.format(closesAt)}`]] as [string, ReactNode][]) : []),
    ['Entries', c.requires_approval ? 'Approved by the organiser' : 'Accepted automatically'],
  ];
  const tiers = SPONSOR_TIERS.map((t) => ({ tier: t, list: view.sponsors.filter((s) => s.tier === t) })).filter((g) => g.list.length);
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
      <div className="flex flex-col gap-5">
        {c.description ? (
          <Section title="About">
            <p className="m-0 whitespace-pre-line text-[15px] leading-relaxed">{c.description}</p>
          </Section>
        ) : null}
        {c.cause_name ? (
          <Card className="flex flex-col gap-2 border-[var(--hl-text)]/30 bg-hl p-4 text-hl-text">
            <span className="inline-flex items-center gap-2 text-[13px] font-bold uppercase tracking-[0.06em]">
              <HandHeart size={16} /> In support of
            </span>
            <strong className="text-[18px]">{c.cause_name}</strong>
            {c.cause_description ? <p className="m-0 whitespace-pre-line text-[14px]">{c.cause_description}</p> : null}
            {c.fundraising_note ? <p className="m-0 text-[14px] font-bold">{c.fundraising_note}</p> : null}
            {c.cause_url ? (
              <a href={c.cause_url} target="_blank" rel="noreferrer" className="text-[14px] font-semibold text-hl-text underline">
                About the cause
              </a>
            ) : null}
          </Card>
        ) : null}
        {tiers.length ? (
          <Section title="Sponsors">
            <div className="flex flex-col gap-4">
              {tiers.map((g) => (
                <div key={g.tier} className="flex flex-col gap-2">
                  <span className="text-[12px] font-bold uppercase tracking-[0.06em] text-muted">{SPONSOR_TIER_LABELS[g.tier]}</span>
                  <div className={cx('grid gap-2', g.tier === 'title' ? 'grid-cols-1' : 'grid-cols-2 sm:grid-cols-3')}>
                    {g.list.map((s) => {
                      const inner = (
                        <>
                          {s.logo_url ? (
                            <img src={s.logo_url} alt="" className={cx('object-contain', g.tier === 'title' ? 'h-16 w-32' : 'h-10 w-20')} />
                          ) : null}
                          <strong className={g.tier === 'title' ? 'text-[18px]' : 'text-[14px]'}>{s.name}</strong>
                        </>
                      );
                      const cls = cx('flex items-center gap-3 rounded-2xl border border-line bg-surface p-3 text-ink no-underline', g.tier === 'title' && 'p-4');
                      return s.url ? (
                        <a key={s.id} href={s.url} target="_blank" rel="noreferrer" className={cx(cls, 'hover:border-line-strong')}>
                          {inner}
                        </a>
                      ) : (
                        <div key={s.id} className={cls}>
                          {inner}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </Section>
        ) : null}
        {!c.description && !c.cause_name && !tiers.length ? (
          <p className="m-0 text-[14px] text-muted">The organiser hasn’t added a description yet.</p>
        ) : null}
      </div>

      <div className="flex flex-col gap-4">
        <Card className="overflow-hidden">
          {facts.map(([k, v]) => (
            <div key={k} className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-[14px] [&+&]:border-t [&+&]:border-line">
              <span className="text-muted">{k}</span>
              <strong className="text-right">{v}</strong>
            </div>
          ))}
        </Card>
        <ButtonLink to={`/rules/competition/${c.id}`} icon={<ScrollText size={16} />}>
          Rule book
        </ButtonLink>
        {c.host_name || c.host_contact || c.host_website ? (
          <Card className="flex flex-col gap-2 p-3.5">
            <span className="text-[12px] font-bold uppercase tracking-[0.06em] text-muted">Host</span>
            <div className="flex items-center gap-2.5">
              {c.host_logo_url ? <img src={c.host_logo_url} alt="" className="h-10 w-10 rounded-lg object-contain" /> : null}
              <strong>{c.host_name || view.organiserName}</strong>
            </div>
            {c.host_contact ? (
              <span className="inline-flex items-center gap-1.5 text-[14px]">
                <Phone size={14} /> {c.host_contact}
              </span>
            ) : null}
            {c.host_website ? (
              <a href={c.host_website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[14px] text-brand-text">
                <Globe size={14} /> Website
              </a>
            ) : null}
          </Card>
        ) : null}
        {open ? (
          <ButtonLink to={`/competitions/${c.id}/register`} variant="primary" size="lg" block>
            Enter a team
          </ButtonLink>
        ) : null}
      </div>
    </div>
  );
}

const COLUMN_HEAD: Record<StandingsColumn, (p: StandingsProfile) => string> = {
  played: () => 'P', won: () => 'W', drawn: () => 'D', lost: () => 'L', for: (p) => p.heads.for, against: (p) => p.heads.against, diff: (p) => p.heads.diff, points: () => 'Pts',
};

/** The organiser's say on who ranks higher when teams are level, shown under every table. */
function TiebreakEditor({ token, competitionId, sportName, saved, onSaved }: { token: string; competitionId: string; sportName: string | null; saved: string[] | null; onSaved: () => void }) {
  const profile = standingsProfile(sportName);
  const [order, setOrder] = useState<TiebreakKey[]>(() => tiebreakOrder(profile, saved));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const unused = TIEBREAK_KEYS.filter((k) => !order.includes(k));
  const move = (i: number, d: -1 | 1) =>
    setOrder((o) => {
      const next = [...o];
      const j = i + d;
      if (j < 0 || j >= next.length) return o;
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  const save = async (value: TiebreakKey[] | null) => {
    setBusy(true);
    setNote(null);
    try {
      await runAction('update_competition', { competitionId, tiebreakOrder: value }, token);
      if (value === null) setOrder(profile.defaultOrder);
      setNote('Saved.');
      onSaved();
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="grid gap-3 p-4">
      <p className="m-0 text-[13px] text-muted">When teams finish level, the table ranks them in this order. {tiebreakLine(profile, order)}</p>
      <ol className="m-0 grid list-none gap-1.5 p-0">
        {order.map((k, i) => (
          <li key={k} className="flex items-center gap-2 text-[14px]">
            <span className="w-5 text-center text-[12px] font-bold text-muted">{i + 1}</span>
            <span className="flex-1 font-semibold capitalize">{tiebreakLabel(profile, k)}</span>
            <button type="button" className="btn btn-ghost" aria-label="Move up" disabled={i === 0 || busy} onClick={() => move(i, -1)}>Up</button>
            <button type="button" className="btn btn-ghost" aria-label="Move down" disabled={i === order.length - 1 || busy} onClick={() => move(i, 1)}>Down</button>
            <button type="button" className="btn btn-ghost" aria-label="Remove" disabled={order.length === 1 || busy} onClick={() => setOrder((o) => o.filter((x) => x !== k))}>Remove</button>
          </li>
        ))}
      </ol>
      {unused.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12px] text-muted">Add:</span>
          {unused.map((k) => (
            <button key={k} type="button" className="btn btn-ghost" disabled={busy} onClick={() => setOrder((o) => [...o, k])}>{tiebreakLabel(profile, k)}</button>
          ))}
        </div>
      ) : null}
      <div className="actions-row">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save(order)}>Save order</button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void save(null)}>Use the sport's default</button>
      </div>
      {note ? <p className="m-0 text-[13px] text-muted" role="status">{note}</p> : null}
    </Card>
  );
}

function LeagueTable({ rows, view, advance }: { rows: CompetitionView['tables'][number]['rows']; view: CompetitionView; advance: number }) {
  // The columns and words follow the sport: draws and goals for football, wins and points for basketball, sets for tennis.
  const profile = standingsProfile(view.sport?.name);
  const order = tiebreakOrder(profile, view.competition.tiebreak_order);
  const cols = profile.columns;
  const hideSmall = (c: StandingsColumn) => c === 'won' || c === 'drawn' || c === 'lost' || c === 'for' || c === 'against';
  const cell = (c: StandingsColumn, r: (typeof rows)[number]) =>
    c === 'played' ? r.played : c === 'won' ? r.won : c === 'drawn' ? r.drawn : c === 'lost' ? r.lost : c === 'for' ? r.goalsFor : c === 'against' ? r.goalsAgainst : c === 'diff' ? (r.goalDifference > 0 ? `+${r.goalDifference}` : r.goalDifference) : r.points;
  return (
    <Card className="overflow-x-auto">
      <table className="tnum w-full border-collapse text-[13px]">
        <thead>
          <tr className="text-[11px] font-bold text-muted">
            <th scope="col" className="px-2 py-2 pl-3.5 text-center font-bold">#</th>
            <th scope="col" className="px-2 py-2 text-left font-bold">Team</th>
            {cols.map((c, i) => (
              <th key={c} scope="col" className={cx('px-2 py-2 text-center font-bold', i === cols.length - 1 && 'pr-3.5', hideSmall(c) && 'hidden sm:table-cell')}>
                {COLUMN_HEAD[c](profile)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const team = view.teams.get(r.teamId);
            const mine = view.myCaptainTeamIds.includes(r.teamId) || view.myTeams.some((m) => m.team.id === r.teamId);
            return (
              <tr key={r.teamId} className={cx('border-t', advance && i === advance ? 'border-dashed border-line-strong' : 'border-line', mine && 'bg-brand-soft')}>
                <td className="py-2.5 pl-3.5 text-center">
                  <span className={cx('inline-flex h-5 w-5 items-center justify-center rounded-md font-extrabold', advance && i < advance ? 'bg-brand-soft text-brand-text' : 'text-muted')}>{i + 1}</span>
                </td>
                <td className="px-2 py-2.5">
                  <Link to={`/teams/${r.teamId}`} className="flex items-center gap-2 font-bold text-ink no-underline">
                    <Crest id={r.teamId} name={team?.name ?? 'Team'} src={team?.logo_url} size={24} />
                    <span className="truncate">{team?.name ?? 'Team'}</span>
                  </Link>
                </td>
                {cols.map((c, ci) => (
                  <td key={c} className={cx('px-2 text-center', c === 'points' && 'font-extrabold', ci === cols.length - 1 && 'pr-3.5', hideSmall(c) && 'hidden sm:table-cell')}>
                    {cell(c, r)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="m-0 border-t border-line px-3.5 py-2 text-[12px] text-muted">
        {advance ? `Top ${advance} go through to the knockout. ` : ''}
        {tiebreakLine(profile, order)}
      </p>
    </Card>
  );
}

function FixtureList({
  view,
  courtNames,
  teamName,
  onReport,
  onConfirm,
  onSchedule,
  onWalkover,
  busy,
}: {
  view: CompetitionView;
  courtNames: Map<string, string>;
  teamName: (id: string | null | undefined) => string;
  onReport: (f: Fixture) => void;
  onConfirm: (f: Fixture) => void;
  onSchedule: (f: Fixture) => void;
  onWalkover: (f: Fixture) => void;
  busy: boolean;
}) {
  const groups = useMemo(() => {
    const rounds = view.knockout?.rounds ?? 0;
    const label = (f: Fixture) =>
      f.stage === 'knockout' ? f.round_label ?? roundName(f.round ?? 1, rounds) : f.stage === 'group' ? `Group ${f.group_label} · Matchday ${f.round ?? 1}` : `Matchday ${f.round ?? 1}`;
    const order = (f: Fixture) => (f.stage === 'knockout' ? 1000 + (f.match_no ?? (f.round ?? 0) * 100) : (f.round ?? 0) * 10 + (f.group_label ? f.group_label.charCodeAt(0) - 64 : 0));
    const map = new Map<string, { order: number; list: Fixture[] }>();
    for (const f of view.fixtures) {
      const k = label(f);
      const g = map.get(k) ?? { order: order(f), list: [] };
      g.list.push(f);
      map.set(k, g);
    }
    return [...map.entries()].sort((a, b) => a[1].order - b[1].order);
  }, [view.fixtures, view.knockout]);

  return (
    <div className="flex flex-col gap-5">
      {groups.map(([label, g]) => (
        <Section key={label} title={label}>
          <Card className="overflow-hidden">
            {g.list.map((f) => (
              <FixtureRow key={f.id} f={f} view={view} courtName={f.court_id ? courtNames.get(f.court_id) ?? null : null} teamName={teamName} onReport={onReport} onConfirm={onConfirm} onSchedule={onSchedule} onWalkover={onWalkover} busy={busy} />
            ))}
          </Card>
        </Section>
      ))}
    </div>
  );
}

function FixtureRow({
  f,
  view,
  courtName,
  teamName,
  onReport,
  onConfirm,
  onSchedule,
  onWalkover,
  busy,
}: {
  f: Fixture;
  view: CompetitionView;
  courtName: string | null;
  teamName: (id: string | null | undefined) => string;
  onReport: (f: Fixture) => void;
  onConfirm: (f: Fixture) => void;
  onSchedule: (f: Fixture) => void;
  onWalkover: (f: Fixture) => void;
  busy: boolean;
}) {
  const scored = f.status === 'finished' && f.home_score != null && f.away_score != null;
  const myHome = !!f.home_team_id && view.myCaptainTeamIds.includes(f.home_team_id);
  const myAway = !!f.away_team_id && view.myCaptainTeamIds.includes(f.away_team_id);
  const mySide = myHome ? 'home' : myAway ? 'away' : null;
  const both = !!f.home_team_id && !!f.away_team_id;
  const awaiting = !scored && f.reported_side && f.status !== 'disputed';
  const canConfirm = awaiting && mySide && f.reported_side !== mySide;
  const iReported = awaiting && mySide && f.reported_side === mySide;
  const canCorrect = both && scored && view.isOrganiser;
  // A match made of games is scored on its own page, game by game.
  const games = madeOfGames(view.competition);
  const canReport = both && !scored && f.status !== 'cancelled' && (mySide || view.isOrganiser) && !iReported;
  const side = (tid: string | null, score: number | null | undefined, alignRight?: boolean) => {
    const team = tid ? view.teams.get(tid) : null;
    const won = scored && f.winner_team_id === tid;
    return (
      <span className={cx('flex min-w-0 flex-1 items-center gap-2', alignRight && 'flex-row-reverse text-right')}>
        {team ? <Crest id={team.id} name={team.name} src={team.logo_url} size={28} /> : <span className="h-7 w-7 shrink-0 rounded-lg border border-dashed border-line-strong" />}
        <span className={cx('min-w-0 truncate text-[14px] font-bold', !team && 'font-semibold text-muted')}>
          {teamName(tid)}
          {won ? ' (pens)' : ''}
        </span>
        {scored ? <span className="tnum ml-auto shrink-0 text-[17px] font-extrabold">{score}</span> : null}
      </span>
    );
  };
  return (
    <div className="flex flex-col gap-2 px-3.5 py-3 [&+&]:border-t [&+&]:border-line">
      <div className="flex items-center justify-between gap-2 text-[12px] text-muted">
        <span>
          {f.starts_at ? `${dayFmt.format(new Date(f.starts_at))} · ${timeFmt.format(new Date(f.starts_at))}` : 'Date to be set'}
          {f.venue_name ? ` · ${f.venue_name}` : ''}
          {f.match_no != null ? ` · #${f.match_no}` : ''}
          {courtName && f.status !== 'finished' ? ` · ${courtName}` : ''}
        </span>
        {f.status === 'disputed' ? (
          <Badge tone="live">Disputed</Badge>
        ) : f.status === 'postponed' ? (
          <Badge tone="hl">Postponed</Badge>
        ) : f.status === 'cancelled' ? (
          <Badge tone="muted">Cancelled</Badge>
        ) : scored && f.result_kind && f.result_kind !== 'played' ? (
          <Badge tone="muted">{f.result_kind === 'walkover' ? 'Walkover' : f.result_kind === 'awarded' ? 'Awarded' : 'Abandoned'}</Badge>
        ) : scored && f.result_note ? (
          <Badge tone="hl">{f.result_note}</Badge>
        ) : f.move_request && !scored ? (
          <Badge tone="hl">New date asked for</Badge>
        ) : awaiting ? (
          <Badge tone="hl">
            Reported {f.reported_home}–{f.reported_away}, awaiting confirmation
          </Badge>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
        {side(f.home_team_id, f.home_score)}
        <span className="hidden text-[12px] font-extrabold tracking-[0.1em] text-muted sm:block">{scored ? '' : 'VS'}</span>
        {side(f.away_team_id, f.away_score)}
      </div>
      {(canConfirm || canReport || canCorrect || iReported || (mySide && both) || (view.isOrganiser && !scored)) ? (
        <div className="flex flex-wrap gap-2">
          {canConfirm ? (
            <>
              <Button size="sm" variant="primary" disabled={busy} onClick={() => onConfirm(f)}>
                Confirm {f.reported_home}–{f.reported_away}
              </Button>
              <Button size="sm" disabled={busy} onClick={() => onReport(f)}>
                That’s wrong
              </Button>
            </>
          ) : games && both && (f.status !== 'cancelled') && (canReport || iReported || canCorrect) && !(view.isOrganiser && f.status === 'disputed') && !(scored && f.result_kind && f.result_kind !== 'played') ? (
            <ButtonLink to={`/match/fixture/${f.id}`} size="sm" variant={scored ? 'ghost' : 'primary'}>
              {scored ? 'Correct a game' : 'Line-ups and scores'}
            </ButtonLink>
          ) : canReport ? (
            <Button size="sm" variant={view.isOrganiser || f.status === 'disputed' ? 'primary' : 'secondary'} disabled={busy} onClick={() => onReport(f)}>
              {view.isOrganiser ? (f.status === 'disputed' ? 'Settle result' : 'Enter result') : 'Report result'}
            </Button>
          ) : iReported ? (
            <span className="text-[13px] font-semibold text-muted">Waiting for the other captain to confirm.</span>
          ) : canCorrect ? (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onReport(f)}>
              Correct result
            </Button>
          ) : null}
          {games && view.isOrganiser && both && !scored && f.status !== 'cancelled' ? (
            <Button size="sm" variant="ghost" onClick={() => onWalkover(f)}>
              Walkover
            </Button>
          ) : null}
          {mySide && both && !games ? (
            <ButtonLink to={`/lineup/fixture/${f.id}?side=${mySide}`} size="sm" icon={<ShirtIcon size={14} />}>
              Lineup
            </ButtonLink>
          ) : null}
          {view.isOrganiser && !scored ? (
            <Button size="sm" variant="ghost" onClick={() => onSchedule(f)}>
              Schedule
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const sideOf = (f: Fixture, teamId?: string | null): 'home' | 'away' | null => (!teamId ? null : teamId === f.home_team_id ? 'home' : teamId === f.away_team_id ? 'away' : null);

function ScheduleForm({ f, busy, venueId, onSubmit }: { f: Fixture; busy: boolean; venueId?: string | null; onSubmit: (patch: Record<string, unknown>) => void }) {
  const [when, setWhen] = useState(toLocalInput(f.starts_at));
  const [venue, setVenue] = useState(f.venue_name ?? '');
  const [status, setStatus] = useState<'scheduled' | 'postponed' | 'cancelled'>(f.status === 'postponed' || f.status === 'cancelled' ? f.status : 'scheduled');
  const [booking, setBooking] = useState(false);
  return (
    <div className="flex flex-col gap-3.5">
      {venueId ? (
        booking ? (
          <Card className="flex flex-col gap-2 p-3">
            <strong className="text-[14px]">Book a pitch at the event venue</strong>
            <SpacePicker venueId={venueId} fixed={{ fixtureId: f.id, date: when ? when.slice(0, 10) : undefined }} onBooked={() => setBooking(false)} />
          </Card>
        ) : (
          <Button onClick={() => setBooking(true)}>Book a pitch at the event venue</Button>
        )
      ) : null}
      <Field label="Date and time">
        <input className={fieldCls} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
      </Field>
      <Field label="Venue or pitch">
        <input className={fieldCls} maxLength={160} value={venue} onChange={(e) => setVenue(e.target.value)} placeholder="Pitch 2, Olympic Youth Centre" />
      </Field>
      <Segmented<'scheduled' | 'postponed' | 'cancelled'>
        label="Status"
        value={status}
        onChange={setStatus}
        options={[
          { value: 'scheduled', label: 'On' },
          { value: 'postponed', label: 'Postponed' },
          { value: 'cancelled', label: 'Cancelled' },
        ]}
      />
      <Button
        variant="primary"
        size="lg"
        block
        disabled={busy}
        onClick={() => onSubmit({ startsAt: when ? new Date(when).toISOString() : null, venueName: venue.trim(), status })}
      >
        {busy ? 'Saving…' : 'Save'}
      </Button>
    </div>
  );
}

function News({ view, busy, onPost }: { view: CompetitionView; busy: boolean; onPost: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState('');
  return (
    <div className="flex flex-col gap-3">
      {view.isOrganiser ? (
        <Card className="flex flex-col gap-2 p-3.5">
          <textarea className={cx(fieldCls, 'h-20 py-2')} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} placeholder="Kick-off moved to 09:00. Teams please arrive by 08:30." />
          <Button
            variant="primary"
            className="self-end"
            disabled={busy || !text.trim()}
            onClick={() => void onPost(text.trim()).then((ok) => ok && setText(''))}
          >
            Post update
          </Button>
        </Card>
      ) : null}
      {view.announcements.length === 0 ? (
        <p className="m-0 text-[14px] text-muted">No news yet.</p>
      ) : (
        <Card className="overflow-hidden">
          {view.announcements.map((a) => (
            <div key={a.id} className="px-3.5 py-3 text-[14px] [&+&]:border-t [&+&]:border-line">
              <p className="m-0 whitespace-pre-line">{a.text}</p>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

function Manage({
  view,
  busy,
  act,
  onSettle,
  onSchedule,
  reload,
}: {
  view: CompetitionView;
  busy: boolean;
  act: (fn: (t: string) => Promise<unknown>, done: string) => Promise<boolean>;
  onSettle: (f: Fixture) => void;
  onSchedule: (f: Fixture) => void;
  reload: () => Promise<void>;
}) {
  const { session } = useAuth();
  const token = session?.access_token;
  const c = view.competition;
  const [entries, setEntries] = useState<PrivateEntry[] | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [sponsorsOpen, setSponsorsOpen] = useState(false);
  const [ticketsOpen, setTicketsOpen] = useState(false);
  const [fundOpen, setFundOpen] = useState(false);
  const [sellOpen, setSellOpen] = useState(false);
  const [impactOpen, setImpactOpen] = useState(false);
  const [venueOpen, setVenueOpen] = useState(false);
  const [confirmDraw, setConfirmDraw] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const loadEntries = useCallback(() => {
    if (!token) return;
    fetchOrganiserEntries(token, c.id)
      .then(setEntries)
      .catch(() => setEntries([]));
  }, [token, c.id]);
  useEffect(() => loadEntries(), [loadEntries, view]);

  const approved = view.entries.filter((e) => e.status === 'approved').length;
  const disputes = view.fixtures.filter((f) => f.status === 'disputed');
  const unscheduled = view.fixtures.filter((f) => !f.starts_at && f.status === 'scheduled' && f.home_team_id && f.away_team_id);
  const groupGamesLeft = view.fixtures.filter((f) => f.stage === 'group' && f.status !== 'finished' && f.status !== 'cancelled').length;
  const needsKnockout = c.format === 'groups_knockout' && c.status === 'live' && !view.fixtures.some((f) => f.stage === 'knockout');

  return (
    <div className="flex flex-col gap-5">
      {c.status === 'registration' && token && (c.kind === 'league' || c.kind === 'tournament') ? (
        <TeamsAndCaptains competitionId={c.id} name={c.name} token={token} full={approved >= c.max_entries} onChanged={reload} />
      ) : null}
      <Section title="Next step">
        <Card className="flex flex-col gap-3 p-3.5">
          {c.status === 'registration' ? (
            <>
              <p className="m-0 text-[14px]">
                <strong>{approved}</strong> approved team{approved === 1 ? '' : 's'} of {c.max_entries}. When you’re ready, close entries and make the{' '}
                {isDrawFormat(c.format) ? 'draw' : c.format === 'groups_knockout' ? 'group draw and fixtures' : 'fixtures'}.
              </p>
              {token && c.format !== 'round_robin' && c.format !== 'double_round_robin' ? (
                <DrawSetup
                  format={c.format}
                  entrants={approved}
                  noun="teams"
                  ratingHelp="each team's Chabuka rating in this sport"
                  value={{
                    seedingMethod: c.seeding_method ?? 'random',
                    protectedSeeds: c.protected_seeds ?? 0,
                    thirdPlace: c.third_place ?? false,
                    secondChanceUntil: c.second_chance_until ?? null,
                  }}
                  onChange={async (patch) => {
                    await runAction('update_competition', { competitionId: c.id, ...patch }, token);
                    await reload();
                  }}
                  loadPreview={async () => {
                    const p = await runAction<DrawPreview<{ seed: number; teamId: string; name: string }>>('preview_draw', { competitionId: c.id }, token);
                    return { ...p, seeds: p.seeds.map((s) => ({ seed: s.seed, id: s.teamId, name: s.name })) };
                  }}
                  saveOrder={async (order) => {
                    await runAction('set_seeds', { competitionId: c.id, order }, token);
                    await reload();
                  }}
                />
              ) : null}
              {confirmDraw ? (
                <div className="flex flex-wrap gap-2">
                  {view.entries.some((e) => e.status === 'pending') ? (
                    <p className="m-0 w-full text-[13px] text-muted" role="status">
                      {view.entries.filter((e) => e.status === 'pending').length} still waiting for approval. Making the draw declines them and tells their captains.
                    </p>
                  ) : null}
                  <Button
                    variant="primary"
                    disabled={busy}
                    icon={<Trophy size={16} />}
                    onClick={() => void act((t) => runAction('generate_fixtures', { competitionId: c.id }, t), 'Fixtures made. Every squad has been told.').then(() => setConfirmDraw(false))}
                  >
                    Close entries and make the draw
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirmDraw(false)}>
                    Not yet
                  </Button>
                </div>
              ) : (
                <Button variant="primary" className="self-start" disabled={approved < 2} onClick={() => setConfirmDraw(true)}>
                  Make the fixtures
                </Button>
              )}
            </>
          ) : needsKnockout ? (
            <>
              <p className="m-0 text-[14px]">
                {groupGamesLeft ? `${groupGamesLeft} group game${groupGamesLeft === 1 ? '' : 's'} left to play.` : 'The group stage is done.'} Then draw the knockout from the group tables.
              </p>
              <Button
                variant="primary"
                className="self-start"
                disabled={busy || groupGamesLeft > 0}
                onClick={() => void act((t) => runAction('start_knockout', { competitionId: c.id }, t), 'Knockout drawn.')}
              >
                Draw the knockout
              </Button>
            </>
          ) : c.status === 'live' ? (
            <p className="m-0 text-[14px]">
              Running. {unscheduled.length ? `${unscheduled.length} game${unscheduled.length === 1 ? '' : 's'} still need a date.` : 'Every game has a date.'}
            </p>
          ) : (
            <p className="m-0 text-[14px]">{competitionStatusLabel(c.status, c.starts_on)}.</p>
          )}
        </Card>
      </Section>

      {token && (c.kind === 'tournament' || c.kind === 'league') ? (
        <Section title="How a match works">
          <Card className="p-4">
            <MatchSetup key={c.id} token={token} competitionId={c.id} games={c.ties ?? null} rules={c.tie_rules ?? null} onSaved={() => void reload()} />
          </Card>
        </Section>
      ) : null}

      {token && view.tables.length > 0 && c.status !== 'finished' && c.status !== 'cancelled' ? (
        <Section title="Points for the table">
          <Card className="p-4">
            <PointsForm key={c.id} saved={pointsRuleOf(c)} unit={scoreUnit(c, standingsProfile(view.sport?.name).unit)} busy={busy} error={null} onSave={(body) => void act((t) => leagueAction(t, 'points', { competitionId: c.id, ...body }), 'Saved. The table has been worked out again.')} />
          </Card>
        </Section>
      ) : null}

      {token && view.tables.length > 0 ? (
        <Section title="Table tie-breaks">
          <TiebreakEditor token={token} competitionId={c.id} sportName={view.sport?.name ?? null} saved={view.competition.tiebreak_order ?? null} onSaved={reload} />
        </Section>
      ) : null}

      {view.competition.status === 'live' && token ? (
        <Section title="Day board">
          <DayBoard token={token} competitionId={c.id} onChanged={reload} />
        </Section>
      ) : null}

      {disputes.length ? (
        <Section title="Disputed results" count={disputes.length}>
          <Card className="overflow-hidden">
            {disputes.map((f) => (
              <div key={f.id} className="flex items-center gap-3 px-3.5 py-3 [&+&]:border-t [&+&]:border-line">
                <span className="min-w-0 flex-1 text-[14px]">
                  <strong>
                    {view.teams.get(f.home_team_id ?? '')?.name} vs {view.teams.get(f.away_team_id ?? '')?.name}
                  </strong>
                  <span className="block text-[13px] text-muted">
                    First report {f.reported_home}–{f.reported_away}
                  </span>
                </span>
                <Button size="sm" variant="primary" onClick={() => onSettle(f)}>
                  Settle
                </Button>
              </div>
            ))}
          </Card>
        </Section>
      ) : null}

      {unscheduled.length && c.status === 'live' ? (
        <Section title="Needs a date" count={unscheduled.length}>
          <Card className="overflow-hidden">
            {unscheduled.slice(0, 8).map((f) => (
              <div key={f.id} className="flex items-center gap-3 px-3.5 py-2.5 [&+&]:border-t [&+&]:border-line">
                <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">
                  {view.teams.get(f.home_team_id ?? '')?.name} vs {view.teams.get(f.away_team_id ?? '')?.name}
                </span>
                <Button size="sm" onClick={() => onSchedule(f)}>
                  Schedule
                </Button>
              </div>
            ))}
          </Card>
        </Section>
      ) : null}

      <Section title="Entries" count={entries?.length}>
        {entries === null ? (
          <Skeleton className="h-24" />
        ) : entries.length === 0 ? (
          <p className="m-0 text-[14px] text-muted">No entries yet. Share the event page to get teams in.</p>
        ) : (
          <Card className="overflow-hidden">
            {entries
              .filter((e) => e.status !== 'withdrawn')
              .sort((a, b) => (a.status === 'pending' ? -1 : 0) - (b.status === 'pending' ? -1 : 0))
              .map((e) => (
                <details key={e.teamId} className="group px-3.5 py-3 [&+&]:border-t [&+&]:border-line" open={e.status === 'pending'}>
                  <summary className="flex cursor-pointer list-none items-center gap-3">
                    <Crest id={e.teamId} name={e.teamName} size={36} />
                    <span className="min-w-0 flex-1">
                      <strong className="block truncate">{e.teamName}</strong>
                      <span className="text-[13px] text-muted">{e.contactName ?? 'No contact'}</span>
                    </span>
                    <Badge tone={e.status === 'approved' ? 'brand' : e.status === 'pending' ? 'hl' : 'muted'}>
                      {e.status === 'approved' ? 'Approved' : e.status === 'pending' ? 'Waiting' : 'Declined'}
                    </Badge>
                  </summary>
                  <div className="mt-3 flex flex-col gap-1.5 pl-12 text-[14px]">
                    {e.contactPhone ? (
                      <a href={`tel:${e.contactPhone}`} className="inline-flex items-center gap-1.5 text-brand-text">
                        <Phone size={14} /> {e.contactPhone}
                      </a>
                    ) : null}
                    {e.squadSize ? <span>Squad of {e.squadSize}</span> : null}
                    {e.answers
                      .filter((a) => a.answer)
                      .map((a) => (
                        <span key={a.label}>
                          <span className="text-muted">{a.label}:</span> {a.answer}
                        </span>
                      ))}
                    {e.note ? <span className="text-muted">“{e.note}”</span> : null}
                    {c.status === 'registration' && e.status !== 'approved' ? (
                      <div className="mt-1 flex gap-2">
                        <Button size="sm" variant="primary" disabled={busy} onClick={() => void act((t) => runAction('review_entry', { competitionId: c.id, teamId: e.teamId, decision: 'approve' }, t), `${e.teamName} approved.`)}>
                          Approve
                        </Button>
                        {e.status === 'pending' ? (
                          <Button size="sm" disabled={busy} onClick={() => void act((t) => runAction('review_entry', { competitionId: c.id, teamId: e.teamId, decision: 'reject' }, t), `${e.teamName} declined.`)}>
                            Decline
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </details>
              ))}
          </Card>
        )}
      </Section>

      <Section title="Event">
        <Card className="overflow-hidden">
          <ManageRow
            title={c.visibility === 'private' ? 'Public page: off' : 'Public page: on'}
            sub={c.visibility === 'private' ? 'Only signed-in Chabuka users can see it. Tap to make it public.' : 'Anyone with the link can follow fixtures and results. Tap to make it private.'}
            onClick={() => void act((t) => runAction('update_competition', { competitionId: c.id, visibility: c.visibility === 'private' ? 'public' : 'private' }, t), 'Saved.').then((ok) => { if (ok) void reload(); })}
          />
          {c.visibility !== 'private' ? (
            <ManageRow title="Open the public page" sub={`${window.location.origin}/e/${c.id}`} onClick={() => window.open(`/e/${c.id}`, '_blank', 'noopener')} />
          ) : null}
          {c.kind === 'tournament' || c.kind === 'league' ? (
            <ManageRow title="Spectator tickets" sub="Sell day passes or event tickets through WaitApp, and count the crowd" onClick={() => setTicketsOpen(true)} />
          ) : null}
          {c.kind === 'tournament' || c.kind === 'league' ? (
            <ManageRow title="Fundraising" sub="Take donations toward your cause, with a goal and a team leaderboard" onClick={() => setFundOpen(true)} />
          ) : null}
          {c.kind === 'tournament' || c.kind === 'league' ? (
            <ManageRow title="Sponsor packages" sub="Sell sponsorships; logos go up when paid" onClick={() => setSellOpen(true)} />
          ) : null}
          {c.kind === 'tournament' || c.kind === 'league' ? (
            <ManageRow title="Book the venue" sub="Pitches or courts for every day of the event, in one go" onClick={() => setVenueOpen(true)} />
          ) : null}
          {c.kind === 'tournament' || c.kind === 'league' ? (
            <ManageRow title="Impact, report and sharing" sub="Impact numbers, the impact report, a poster, a website widget and match write-ups" onClick={() => setImpactOpen(true)} />
          ) : null}
          <ManageRow title="Edit details, banner, host and cause" sub="Everything on the Overview tab" onClick={() => setEditOpen(true)} />
          <ManageRow title={`Sponsors (${view.sponsors.length})`} sub="Logos and links by level" onClick={() => setSponsorsOpen(true)} />
          <Link to={`/broadcast/${c.id}`} className="flex items-center gap-3 px-3.5 py-3 text-ink no-underline hover:bg-surface-2 [&+&]:border-t [&+&]:border-line">
            <span className="flex-1">
              <strong className="block">Chabuka TV broadcast</strong>
              <span className="text-[13px] text-muted">Sponsors, adverts, message and which screens show</span>
            </span>
          </Link>
          <Link to={`/rules/competition/${c.id}`} className="flex items-center gap-3 px-3.5 py-3 text-ink no-underline hover:bg-surface-2 [&+&]:border-t [&+&]:border-line">
            <span className="flex-1">
              <strong className="block">Rule book</strong>
              <span className="text-[13px] text-muted">Every fixture uses these rules</span>
            </span>
          </Link>
        </Card>
      </Section>

      {token ? (
        <Section title="Circle">
          <PublishToCircle competitionId={c.id} circleId={c.circle_id} token={token} onChanged={() => void reload()} />
        </Section>
      ) : null}

      {c.status !== 'finished' && c.status !== 'cancelled' ? (
        <Section title="Cancel">
          <Card className="flex flex-col gap-2 p-3.5">
            {confirmCancel ? (
              <>
                <p className="m-0 text-[14px]">Cancel {c.name}? Every entered team is told. This can’t be undone.</p>
                <div className="flex gap-2">
                  <Button variant="danger" disabled={busy} onClick={() => void act((t) => runAction('cancel_competition', { competitionId: c.id }, t), 'Cancelled.')}>
                    Cancel the event
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirmCancel(false)}>
                    Keep it
                  </Button>
                </div>
              </>
            ) : (
              <Button variant="danger" className="self-start" onClick={() => setConfirmCancel(true)}>
                Cancel the event
              </Button>
            )}
          </Card>
        </Section>
      ) : null}

      <Sheet open={editOpen} onClose={() => setEditOpen(false)} title="Edit the event" wide>
        <EditForm
          view={view}
          busy={busy}
          onSave={async (patch) => {
            if (await act((t) => runAction('update_competition', { competitionId: c.id, ...patch }, t), 'Saved.')) setEditOpen(false);
          }}
        />
      </Sheet>
      <Sheet open={venueOpen} onClose={() => setVenueOpen(false)} title="Book the venue" wide>
        {token ? <EventVenue token={token} competitionId={c.id} venueId={c.venue_id ?? null} venueName={view.venueName} startsOn={c.starts_on} endsOn={c.ends_on ?? null} /> : null}
      </Sheet>
      <Sheet open={impactOpen} onClose={() => setImpactOpen(false)} title="Impact, report and sharing" wide>
        {token ? (
          <ImpactTools
            token={token}
            competitionId={c.id}
            isPublic={c.visibility !== 'private'}
            fixtures={view.fixtures}
            teamName={(tid) => (tid ? view.teams.get(tid)?.name ?? 'Team' : 'TBC')}
            onPosted={() => void reload()}
          />
        ) : null}
      </Sheet>
      <Sheet open={sellOpen} onClose={() => setSellOpen(false)} title="Sponsor packages" wide>
        {token ? <Sponsorship token={token} competitionId={c.id} /> : null}
      </Sheet>
      <Sheet open={fundOpen} onClose={() => setFundOpen(false)} title="Fundraising">
        {token ? <Fundraising token={token} competitionId={c.id} manage /> : null}
      </Sheet>
      <Sheet open={ticketsOpen} onClose={() => setTicketsOpen(false)} title="Spectator tickets">
        {token ? <SpectatorTickets token={token} competitionId={c.id} /> : null}
      </Sheet>
      <Sheet open={sponsorsOpen} onClose={() => setSponsorsOpen(false)} title="Sponsors">
        <SponsorManager competitionId={c.id} sponsors={view.sponsors} onChanged={() => void reload()} />
      </Sheet>
    </div>
  );
}

/**
 * Getting teams in, the grassroots way: the organiser types in the teams they already have on paper (each gets a
 * hand-over link for its captain), and shares one "enter your team" link for the rest.
 */
function TeamsAndCaptains({ competitionId, name, token, full, onChanged }: { competitionId: string; name: string; token: string; full: boolean; onChanged: () => Promise<void> }) {
  const [waiting, setWaiting] = useState<{ teamId: string; name: string; url: string }[]>([]);
  const [adding, setAdding] = useState(false);
  const [teamName, setTeamName] = useState('');
  const [area, setArea] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    captainLinksAction(competitionId, token).then((r) => setWaiting(r.teams)).catch(() => setWaiting([]));
  }, [competitionId, token]);
  useEffect(load, [load]);

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      await addEntryTeamAction({ competitionId, name: teamName.trim(), ...(area.trim() ? { area: area.trim() } : {}) }, token);
      setTeamName('');
      setArea('');
      load();
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add the team.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Get teams in">
      <Card className="flex flex-col gap-3 p-3.5">
        <div className="flex flex-col gap-1.5">
          <strong className="text-[15px]">Invite captains</strong>
          <p className="m-0 text-[13px] text-muted">One link for your captains&apos; WhatsApp group. Each captain signs up, makes their team if it isn&apos;t on Chabuka yet, and enters it.</p>
          <LinkShare deps={competitionId} load={() => groupInviteLinkAction({ competitionId }, token)} whatsappLabel="Invite captains on WhatsApp" />
        </div>
        <div className="flex flex-col gap-2 border-t border-line pt-3">
          <strong className="text-[15px]">Add teams yourself</strong>
          <p className="m-0 text-[13px] text-muted">Have the team list already? Add each team here. It is in straight away, and you send its captain a link to take it over.</p>
          {adding ? (
            <div className="flex flex-col gap-2">
              <input className={fieldCls} value={teamName} onChange={(e) => setTeamName(e.target.value)} placeholder="Team name, e.g. Matero Stars" maxLength={80} aria-label="Team name" />
              <input className={fieldCls} value={area} onChange={(e) => setArea(e.target.value)} placeholder="Area (optional)" maxLength={80} aria-label="Area" />
              {error ? <ErrorNote>{error}</ErrorNote> : null}
              <div className="flex gap-2">
                <Button variant="primary" disabled={busy || full || teamName.trim().length < 2} onClick={() => void add()}>
                  {busy ? 'Adding…' : 'Add team'}
                </Button>
                <Button variant="ghost" onClick={() => setAdding(false)}>Done</Button>
              </div>
              {full ? <p className="m-0 text-[13px] text-muted">The competition is full. Raise the team limit in Edit details to add more.</p> : null}
            </div>
          ) : (
            <Button className="self-start" icon={<Plus size={15} />} disabled={full} onClick={() => setAdding(true)}>
              Add a team
            </Button>
          )}
        </div>
        {waiting.length ? (
          <div className="flex flex-col gap-2 border-t border-line pt-3">
            <strong className="text-[15px]">Waiting for a captain ({waiting.length})</strong>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {waiting.map((w) => (
                <li key={w.teamId} className="flex flex-wrap items-center gap-2 text-[14px]">
                  <span className="min-w-0 flex-1 font-semibold">{w.name}</span>
                  <a
                    className={`${buttonClass('secondary', 'sm')} no-underline`}
                    href={`https://wa.me/?text=${encodeURIComponent(`You're captain of ${w.name} in ${name}. Take the team over on Chabuka: ${w.url}`)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <MessageCircle size={14} aria-hidden="true" /> Send captain link
                  </a>
                </li>
              ))}
            </ul>
            <p className="m-0 text-[13px] text-muted">Each link works once. Until a captain takes over, you report that team&apos;s results.</p>
          </div>
        ) : null}
      </Card>
    </Section>
  );
}

function ManageRow({ title, sub, onClick }: { title: string; sub: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full cursor-pointer items-center gap-3 border-0 bg-surface px-3.5 py-3 text-left text-ink hover:bg-surface-2 [&+&]:border-t [&+&]:border-line">
      <span className="flex-1">
        <strong className="block">{title}</strong>
        <span className="text-[13px] text-muted">{sub}</span>
      </span>
    </button>
  );
}

function EditForm({ view, busy, onSave }: { view: CompetitionView; busy: boolean; onSave: (patch: Record<string, unknown>) => void }) {
  const c = view.competition;
  const [name, setName] = useState(c.name);
  const [details, setDetails] = useState<EventDetails>({
    description: c.description ?? '',
    bannerUrl: c.banner_url ?? null,
    location: c.location ?? '',
    locationLat: c.location_lat ?? null,
    locationLng: c.location_lng ?? null,
    hostName: c.host_name ?? '',
    hostLogoUrl: c.host_logo_url ?? null,
    hostContact: c.host_contact ?? '',
    hostWebsite: c.host_website ?? '',
    causeName: c.cause_name ?? '',
    causeDescription: c.cause_description ?? '',
    causeUrl: c.cause_url ?? '',
    fundraisingNote: c.fundraising_note ?? '',
    entryFeeNote: c.entry_fee_note ?? '',
  });
  const [registration, setRegistration] = useState<RegistrationSettings>({
    requiresApproval: c.requires_approval,
    closesAt: toLocalInput(c.registration_closes_at),
    teamSizeMin: c.team_size_min ? String(c.team_size_min) : '',
    teamSizeMax: c.team_size_max ? String(c.team_size_max) : '',
    questions: c.registration_questions,
  });
  return (
    <div className="flex flex-col gap-5">
      <Field label="Name">
        <input className={fieldCls} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <EventDetailsFields value={details} onChange={setDetails} category={c.category} folder={`competitions/${c.id}`} />
      {c.status === 'registration' ? (
        <>
          <h3 className="m-0 text-[15px]">Registration</h3>
          <RegistrationFields value={registration} onChange={setRegistration} category={c.category} />
        </>
      ) : null}
      <Button
        variant="primary"
        size="lg"
        block
        disabled={busy || !name.trim()}
        onClick={() => onSave({ name: name.trim(), ...detailsToInput(details), ...(c.status === 'registration' ? registrationToInput(registration) : {}) })}
      >
        {busy ? 'Saving…' : 'Save changes'}
      </Button>
    </div>
  );
}
