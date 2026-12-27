import { useDataChanged } from '../lib/dataChanged';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { Plus, Trophy } from 'lucide-react';
import { CATEGORY_LABELS, COMPETITION_CATEGORIES, competitionStatusLabel, formatLabel } from '@chabuka/shared';
import type { CompetitionCategory, Sport } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { supabase } from '../lib/supabase';
import { fetchCompetitions } from '../lib/competitions';
import type { CompetitionListing } from '../lib/competitions';
import { fetchSports } from '../lib/matches';
import { fetchMyTeams } from '../lib/teams';
import { sportBackdrop, sportLabel } from '../components/GameCard';
import { Badge, ButtonLink, Chip, EmptyState, ErrorNote, PageHeader, Section, Skeleton } from '../components/ui';

export default function CompetitionsPage() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const [list, setList] = useState<CompetitionListing[]>([]);
  const [sports, setSports] = useState<Sport[]>([]);
  const [myTeamIds, setMyTeamIds] = useState<Set<string>>(new Set());
  const [following, setFollowing] = useState<Set<string>>(new Set());
  const [category, setCategory] = useState<CompetitionCategory | 'all' | 'races'>('all');
  const [liveOnly, setLiveOnly] = useState(false);
  const [sportFilter, setSportFilter] = useState<string | null>(null);
  const [next, setNext] = useState<{ id: string; competition: string; label: string; vs: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    if (!user) return;
    void Promise.all([
      fetchCompetitions(),
      fetchSports().catch(() => []),
      fetchMyTeams(user.id).catch(() => []),
      supabase ? supabase.from('follows').select('competition_id').eq('user_id', user.id) : Promise.resolve({ data: [] }),
    ])
      .then(([comps, sp, teams, follows]) => {
        setList(comps);
        setSports(sp);
        setMyTeamIds(new Set(teams.map((t) => t.team.id)));
        setFollowing(new Set(((follows.data ?? []) as { competition_id: string }[]).map((f) => f.competition_id)));
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load competitions.'))
      .finally(() => setLoading(false));
  }, [user]);
  useEffect(reload, [reload]);
  useDataChanged(reload);

  // Your next matches: ones your teams are in, with both sides known, soonest first.
  useEffect(() => {
    if (!supabase || myTeamIds.size === 0) return;
    const ids = [...myTeamIds];
    const list2 = ids.join(',');
    void supabase
      .from('fixtures')
      .select('id,competition_id,match_no,round_label,home_team_id,away_team_id,status')
      .or(`home_team_id.in.(${list2}),away_team_id.in.(${list2})`)
      .eq('status', 'scheduled')
      .order('match_no', { ascending: true })
      .limit(8)
      .then(async ({ data }) => {
        const rows = ((data ?? []) as { id: string; competition_id: string; match_no: number | null; round_label: string | null; home_team_id: string | null; away_team_id: string | null }[]).filter((r) => r.home_team_id && r.away_team_id);
        if (rows.length === 0 || !supabase) return setNext([]);
        const teamIds = [...new Set(rows.flatMap((r) => [r.home_team_id as string, r.away_team_id as string]))];
        const { data: ts } = await supabase.from('teams').select('id,name').in('id', teamIds);
        const nm = new Map(((ts ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
        setNext(rows.slice(0, 4).map((r) => ({ id: r.id, competition: r.competition_id, label: [r.match_no != null ? `Match ${r.match_no}` : null, r.round_label].filter(Boolean).join(' · '), vs: `${nm.get(r.home_team_id as string) ?? 'Home'} v ${nm.get(r.away_team_id as string) ?? 'Away'}` })));
      });
  }, [myTeamIds]);

  const mine = useMemo(
    () =>
      list.filter(
        (l) => l.competition.organiser_id === user?.id || l.entryTeamIds.some((t) => myTeamIds.has(t)) || following.has(l.competition.id),
      ),
    [list, user?.id, myTeamIds, following],
  );
  const discover = list.filter(
    (l) => l.competition.status !== 'cancelled' && (!liveOnly || l.competition.status === 'live') && (!sportFilter || l.competition.sport_id === sportFilter) && (category === 'all' || (category === 'races' ? l.competition.kind === 'race' : l.competition.category === category)),
  );

  const legacy = params.get('c');
  if (legacy) return <Navigate to={`/competitions/${legacy}`} replace />;

  const sportName = (id: string) => sportLabel(sports.find((s) => s.id === id)?.name);
  const tile = (l: CompetitionListing) => {
    const c = l.competition;
    const isRace = c.kind === 'race';
    const isGolf = c.kind === 'golf_day';
    const role = c.organiser_id === user?.id ? 'Organising' : l.entryTeamIds.some((t) => myTeamIds.has(t)) ? 'Your team is in' : following.has(c.id) ? 'Following' : null;
    return (
      <Link key={c.id} to={isRace ? `/races/${c.id}` : isGolf ? `/golf/${c.id}` : `/competitions/${c.id}`} className="flex flex-col overflow-hidden rounded-2xl border border-line bg-surface text-ink no-underline hover:border-line-strong">
        <span
          className="relative block h-28 bg-cover bg-center"
          style={{ backgroundImage: `url(${c.banner_url || sportBackdrop(sports.find((s) => s.id === c.sport_id)?.name)})` }}
        >
          <span className="absolute inset-0 bg-black/30" aria-hidden="true" />
          <span className="absolute left-3 top-3 flex gap-1.5">
            <span className="rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-bold text-[#0e1411]">{CATEGORY_LABELS[c.category]}</span>
          </span>
        </span>
        <span className="flex flex-col gap-1 p-3.5">
          <strong className="text-[16px]">{c.name}</strong>
          <span className="text-[13px] text-muted">
            {[sportName(c.sport_id), isGolf ? 'Golf day' : formatLabel(c.format), c.area].filter(Boolean).join(' · ')}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-1.5">
            <Badge tone={c.status === 'registration' ? 'hl' : c.status === 'live' ? 'brand' : 'muted'}>{competitionStatusLabel(c.status, c.starts_on, new Date(), c.kind)}</Badge>
            {isRace || isGolf ? null : (
              <span className="text-[12px] font-semibold text-muted">
                {l.entryTeamIds.length}/{c.max_entries} teams
              </span>
            )}
            {role ? <Badge tone="neutral">{role}</Badge> : null}
          </span>
        </span>
      </Link>
    );
  };

  return (
    <div className="mx-auto flex max-w-[960px] flex-col gap-5 px-4 pt-4">
      <PageHeader
        title="Leagues, tournaments and races"
        sub="Community, charity, corporate and school events."
        actions={
          <>
            <ButtonLink to="/races/new" size="sm" icon={<Plus size={16} />}>
              Race
            </ButtonLink>
            <ButtonLink to="/competitions/new" variant="primary" size="sm" icon={<Plus size={16} />}>
              League or cup
            </ButtonLink>
          </>
        }
      />
      <ErrorNote>{error}</ErrorNote>
      {loading ? (
        <Skeleton className="h-48" />
      ) : (
        <>
          {next.length ? (
            <Section title="Your matches">
              <div className="grid gap-2 sm:grid-cols-2">
                {next.map((n) => (
                  <Link key={n.id} to={`/match/fixture/${n.id}`} className="flex flex-col rounded-2xl border border-line bg-surface p-3.5 text-ink no-underline hover:border-line-strong">
                    <strong className="text-[15px]">{n.vs}</strong>
                    <span className="text-[12px] text-muted">{n.label}</span>
                  </Link>
                ))}
              </div>
            </Section>
          ) : null}
          {mine.length ? (
            <Section title="Yours" count={mine.length}>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{mine.map(tile)}</div>
            </Section>
          ) : null}
          <Section title="Find one">
            <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4" role="group" aria-label="Category">
              <Chip on={liveOnly} onClick={() => setLiveOnly((v) => !v)}>
                Live now
              </Chip>
              {[...new Set(list.map((l) => l.competition.sport_id))].map((sid) => (
                <Chip key={sid} on={sportFilter === sid} onClick={() => setSportFilter((cur) => (cur === sid ? null : sid))}>
                  {sportName(sid)}
                </Chip>
              ))}
              <Chip on={category === 'all'} onClick={() => setCategory('all')}>
                All
              </Chip>
              <Chip on={category === 'races'} onClick={() => setCategory('races')}>
                Races
              </Chip>
              {COMPETITION_CATEGORIES.map((cat) => (
                <Chip key={cat} on={category === cat} onClick={() => setCategory(cat)}>
                  {CATEGORY_LABELS[cat]}
                </Chip>
              ))}
            </div>
            {discover.length === 0 ? (
              <EmptyState
                icon={<Trophy size={22} />}
                title={list.length === 0 ? 'No events yet' : 'Nothing in this category'}
                body="Run one: a charity cup, an office league or a weekend tournament."
                action={
                  <ButtonLink to="/competitions/new" variant="primary" size="sm">
                    Create an event
                  </ButtonLink>
                }
              />
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{discover.map(tile)}</div>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
