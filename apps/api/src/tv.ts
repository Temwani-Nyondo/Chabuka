import { adjustmentsOf } from './competitions.js';
import { maskedEntryNames } from './roster.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { leagueTable, pointsRuleOf, poolStandings } from '@chabuka/shared';
import { startsIn } from './poolStarts.js';
import { runningTies } from './ties.js';
import { ActionError } from './actions.js';
import { activityBoard, golfBoard, raceBoard } from './tvEvents.js';
import { broadcastOf, sponsorsOf } from './broadcast.js';
import type { Sponsor } from './broadcast.js';
import type { Broadcast } from '@chabuka/shared';
import type { TvBoard } from './tvEvents.js';

// What a venue TV and the print page need: every court with what is on now, the queue, the latest results and all
// matches. Public and names-only, like the draw. Live scores come from the scoreboard when one is running.

export interface TvMatch {
  id: string;
  kind: 'fixture' | 'pool';
  matchNo: number | null;
  roundLabel: string | null;
  a: string | null;
  b: string | null;
  scoreA: number | null;
  scoreB: number | null;
  status: string;
  courtId: string | null;
  live: boolean;
  finished: boolean;
  raceTo: number | null;
  shareCode: string | null;
  /** knockout, league or group: the TV draws the knockout matches as a bracket. */
  stage: string | null;
  winner: 'a' | 'b' | null;
  /** Frames each side began on (a handicap), and a match that was given rather than played. */
  startA?: number;
  startB?: number;
  given?: 'walkover' | 'retired' | null;
  /** The match number the winner plays next, and which half of a double draw this match is in. */
  winnerTo: number | null;
  bracket: string | null;
}

export interface TvView {
  competitionId: string;
  name: string;
  sport: string;
  kind: 'fixture' | 'pool' | 'race' | 'golf' | 'activity';
  /** Races, golf days and school activity days have no matches: they have a board instead. */
  board?: TvBoard;
  status: string;
  streamUrl: string | null;
  /** What the organiser put on the broadcast. Missing for school activity days. */
  broadcast?: Broadcast;
  sponsors?: Sponsor[];
  courts: { id: string; label: string; kind: string; streamUrl: string | null; now: TvMatch | null }[];
  queue: TvMatch[];
  results: TvMatch[];
  matches: TvMatch[];
  /** The league table, when the event has one (league stage, or a pool league). */
  standings: { name: string; played: number; won: number; drawn: number; lost: number; diff: number; points: number }[];
  /** Team badges by team name. Players have none; the screen draws them a bib. */
  crests: Record<string, { id: string; logo_url: string | null; kit_colour: string | null }>;
}

export async function tvView(svc: SupabaseClient, competitionId: string, opts: { allowPrivate?: boolean } = {}): Promise<TvView> {
  const { data: c } = await svc.from('competitions').select('id,name,kind,sport_id,status,stream_url,broadcast,visibility,points_win,points_draw,points_loss,points_extra,ties,tie_rules,tiebreak_order').eq('id', competitionId).maybeSingle();
  const onAir = async () => ({ broadcast: broadcastOf((c as { broadcast?: unknown } | null)?.broadcast), sponsors: await sponsorsOf(svc, competitionId) });
  const comp = c as { id: string; name: string; kind: string; sport_id: string; status: string; stream_url?: string | null; visibility?: string; points_win?: number; points_draw?: number; points_loss?: number; points_extra?: unknown; ties?: unknown; tie_rules?: unknown; tiebreak_order?: string[] | null } | null;
  const empty = { streamUrl: null, courts: [], queue: [], results: [], matches: [], standings: [], crests: {} };
  // Not a competition at all: it may be a school's activity day, which only shows when the school made it public.
  if (!comp) {
    const a = await activityBoard(svc, competitionId).catch(() => null);
    if (!a) throw new ActionError(404, 'Event not found.');
    const { data: s } = await svc.from('seasons').select('*').eq('id', competitionId).maybeSingle();
    const broadcast = broadcastOf((s as { broadcast?: unknown } | null)?.broadcast);
    return { ...empty, competitionId, name: a.name, sport: 'Athletics', kind: 'activity', status: a.status, board: a.board, broadcast, sponsors: broadcast.sponsors };
  }
  if (comp.visibility === 'private' && !opts.allowPrivate) throw new ActionError(404, 'Event not found.');
  if (comp.kind === 'race' || comp.kind === 'golf_day') {
    const { data: full } = await svc.from('competitions').select('*').eq('id', competitionId).maybeSingle();
    const { data: sp } = await svc.from('sports').select('name').eq('id', comp.sport_id).maybeSingle();
    const board = comp.kind === 'race' ? await raceBoard(svc, full as never) : await golfBoard(svc, full as never);
    return { ...empty, ...(await onAir()), streamUrl: comp.stream_url ?? null, competitionId, name: comp.name, sport: (sp as { name?: string } | null)?.name ?? (comp.kind === 'race' ? 'Running' : 'Golf'), kind: comp.kind === 'race' ? 'race' : 'golf', status: comp.status, board };
  }
  const pool = comp.kind === 'pool';
  const [{ data: sport }, { data: courts }] = await Promise.all([
    svc.from('sports').select('name').eq('id', comp.sport_id).maybeSingle(),
    svc.from('competition_courts').select('id,label,kind,sort,stream_url').eq('competition_id', competitionId).order('sort', { ascending: true }),
  ]);
  const names = new Map<string, string>();
  let standings: TvView['standings'] = [];
  const crests: TvView['crests'] = {};
  let rows: { id: string; a: string | null; b: string | null; scoreA: number | null; scoreB: number | null; status: string; matchNo: number | null; roundLabel: string | null; courtId: string | null; startedAt: string | null; raceTo: number | null; stage: string | null; winner: 'a' | 'b' | null; winnerTo: number | null; bracket: string | null; startA?: number; startB?: number; given?: 'walkover' | 'retired' | null }[];
  if (pool) {
    const [{ data: ms }, { data: es }] = await Promise.all([
      svc.from('pool_matches').select('*').eq('competition_id', competitionId),
      svc.from('pool_entries').select('id,user_id,player_name,partner_name,head_start').eq('competition_id', competitionId),
    ]);
    const shown = await maskedEntryNames(svc, (es ?? []) as { id: string; user_id: string | null; player_name: string; partner_name: string | null }[], 'player_name', null);
    for (const e of shown) names.set(e.id, e.partner_name ? `${e.player_name} & ${e.partner_name}` : e.player_name);
    const starts = new Map(((es ?? []) as { id: string; head_start?: number }[]).map((e) => [e.id, e.head_start ?? 0]));
    const startIn = (m: Record<string, unknown>) => startsIn(m as unknown as Parameters<typeof startsIn>[0], (e) => starts.get(e) ?? 0);
    const league = ((ms ?? []) as Record<string, unknown>[]).filter((m) => m['stage'] === 'league' || m['stage'] === 'group');
    if (league.length > 0) {
      const ids = [...new Set(league.flatMap((m) => [m['entry_a'], m['entry_b']]).filter((x): x is string => !!x))];
      standings = poolStandings(ids, league.map((m) => ({ a: (m['entry_a'] as string | null) ?? null, b: (m['entry_b'] as string | null) ?? null, framesA: Number(m['frames_a']), framesB: Number(m['frames_b']), winner: (m['winner_side'] as 'a' | 'b' | null) ?? null })))
        .map((r) => ({ name: names.get(r.id) ?? 'Player', played: r.played, won: r.won, drawn: 0, lost: r.lost, diff: r.framesFor - r.framesAgainst, points: r.won }));
    }
    rows = ((ms ?? []) as Record<string, unknown>[]).map((m) => ({
      id: String(m['id']), a: m['entry_a'] ? names.get(String(m['entry_a'])) ?? null : null, b: m['entry_b'] ? names.get(String(m['entry_b'])) ?? null : null,
      scoreA: m['status'] === 'finished' ? Number(m['frames_a']) : null, scoreB: m['status'] === 'finished' ? Number(m['frames_b']) : null,
      status: String(m['status']), matchNo: (m['match_no'] as number | null) ?? null, roundLabel: (m['round_label'] as string | null) ?? null,
      courtId: (m['court_id'] as string | null) ?? null, startedAt: (m['started_at'] as string | null) ?? null, raceTo: Number(m['race_to']) || null, stage: (m['stage'] as string | null) ?? null,
      winner: (m['winner_side'] as 'a' | 'b' | null) ?? null, winnerTo: (m['winner_to'] as { matchNo?: number } | null)?.matchNo ?? null, bracket: (m['bracket'] as string | null) ?? null,
      startA: startIn(m).a, startB: startIn(m).b, given: m['result_kind'] === 'walkover' || m['result_kind'] === 'retired' ? m['result_kind'] : null,
    }));
  } else {
    const { data: fs } = await svc.from('fixtures').select('*').eq('competition_id', competitionId);
    const ids = [...new Set(((fs ?? []) as Record<string, unknown>[]).flatMap((f) => [f['home_team_id'], f['away_team_id']]).filter((x): x is string => !!x))];
    if (ids.length) {
      const { data: ts } = await svc.from('teams').select('id,name,logo_url,kit_colour').in('id', ids);
      for (const t of (ts ?? []) as { id: string; name: string; logo_url?: string | null; kit_colour?: string | null }[]) {
        names.set(t.id, t.name);
        crests[t.name] = { id: t.id, logo_url: t.logo_url ?? null, kit_colour: t.kit_colour ?? null };
      }
    }
    const leagueFx = ((fs ?? []) as Record<string, unknown>[]).filter((f) => f['stage'] === 'league');
    if (leagueFx.length > 0) {
      const teamIds = [...new Set(leagueFx.flatMap((f) => [f['home_team_id'], f['away_team_id']]).filter((x): x is string => !!x))];
      standings = leagueTable(teamIds, leagueFx.map((f) => ({ home_team_id: (f['home_team_id'] as string | null) ?? null, away_team_id: (f['away_team_id'] as string | null) ?? null, home_score: f['home_score'] as number | null, away_score: f['away_score'] as number | null, status: String(f['status']), result_kind: f['result_kind'] as string | null })), pointsRuleOf(comp), comp.tiebreak_order ?? null, await adjustmentsOf(svc, competitionId))
        .map((r) => ({ name: names.get(r.teamId) ?? 'Team', played: r.played, won: r.won, drawn: r.drawn, lost: r.lost, diff: r.goalDifference, points: r.points }));
    }
    rows = ((fs ?? []) as Record<string, unknown>[]).map((f) => ({
      id: String(f['id']), a: f['home_team_id'] ? names.get(String(f['home_team_id'])) ?? null : null, b: f['away_team_id'] ? names.get(String(f['away_team_id'])) ?? null : null,
      scoreA: f['status'] === 'finished' ? (f['home_score'] as number | null) : null, scoreB: f['status'] === 'finished' ? (f['away_score'] as number | null) : null,
      status: String(f['status']), matchNo: (f['match_no'] as number | null) ?? null, roundLabel: (f['round_label'] as string | null) ?? null,
      courtId: (f['court_id'] as string | null) ?? null, startedAt: (f['started_at'] as string | null) ?? null, raceTo: null, stage: (f['stage'] as string | null) ?? null,
      // A level score in a knockout is settled on penalties, which the winning team records.
      winner: f['status'] !== 'finished' ? null
        : f['winner_team_id'] ? (f['winner_team_id'] === f['home_team_id'] ? 'a' as const : 'b' as const)
        : Number(f['home_score']) > Number(f['away_score']) ? 'a' as const : Number(f['away_score']) > Number(f['home_score']) ? 'b' as const : null,
      winnerTo: (f['winner_to'] as { matchNo?: number } | null)?.matchNo ?? null, bracket: (f['bracket'] as string | null) ?? null,
    }));
  }
  // Live scores and share codes from running scoreboards.
  const boards = new Map<string, { code: string | null; home: number; away: number; status: string }>();
  if (rows.length) {
    const { data: bs } = await svc.from(pool ? 'scoreboards' : 'scoreboards').select('share_code,home_score,away_score,status,fixture_id,pool_match_id').in(pool ? 'pool_match_id' : 'fixture_id', rows.map((r) => r.id));
    for (const b of (bs ?? []) as { share_code: string; home_score: number; away_score: number; status: string; fixture_id: string | null; pool_match_id: string | null }[]) {
      const key = pool ? b.pool_match_id : b.fixture_id;
      if (key) boards.set(key, { code: b.share_code, home: b.home_score, away: b.away_score, status: b.status });
    }
  }
  // A team match made of games has no scoreboard of its own: its running score is its games.
  if (!pool && comp.ties) {
    for (const [fixtureId, s] of await runningTies(svc, rows.filter((r) => r.status === 'scheduled' && r.startedAt).map((r) => r.id), comp.tie_rules)) {
      if (!boards.has(fixtureId)) boards.set(fixtureId, { code: null, home: s.home, away: s.away, status: 'live' });
    }
  }
  const matches: TvMatch[] = rows
    .sort((x, y) => (x.matchNo ?? 1e9) - (y.matchNo ?? 1e9))
    .map((r) => {
      const board = boards.get(r.id);
      const finished = r.status === 'finished';
      const running = !finished && !!board && board.status !== 'setup';
      return {
        id: r.id, kind: pool ? 'pool' : 'fixture', matchNo: r.matchNo, roundLabel: r.roundLabel, a: r.a, b: r.b,
        scoreA: running ? board!.home : r.scoreA, scoreB: running ? board!.away : r.scoreB, status: r.status, courtId: r.courtId,
        live: running || (!finished && !!r.startedAt), finished, raceTo: r.raceTo, shareCode: board?.code ?? null, stage: r.stage, winner: finished ? r.winner : null, winnerTo: r.winnerTo, bracket: r.bracket,
        ...(r.startA || r.startB ? { startA: r.startA ?? 0, startB: r.startB ?? 0 } : {}), ...(r.given ? { given: r.given } : {}),
      };
    });
  const open = (m: TvMatch) => !m.finished && m.status !== 'cancelled' && m.status !== 'declined';
  return {
    ...(await onAir()),
    competitionId,
    name: comp.name,
    sport: (sport as { name?: string } | null)?.name ?? 'Sport',
    kind: pool ? 'pool' : 'fixture',
    status: comp.status,
    streamUrl: comp.stream_url ?? null,
    courts: ((courts ?? []) as { id: string; label: string; kind: string; stream_url?: string | null }[]).map((k) => ({
      id: k.id, label: k.label, kind: k.kind, streamUrl: k.stream_url ?? null, now: matches.find((m) => open(m) && m.courtId === k.id) ?? null,
    })),
    queue: matches.filter((m) => open(m) && !m.courtId && m.a && m.b).slice(0, 8),
    results: matches.filter((m) => m.finished).slice(-6).reverse(),
    matches,
    standings: standings.slice(0, 10),
    crests,
  };
}

export interface TvChannel {
  competitionId: string;
  name: string;
  sport: string;
  status: string;
  /** One short line about how far the event has got. */
  note: string;
}

/** The channel guide: every public event with something to put on a screen. */
export async function tvChannels(svc: SupabaseClient): Promise<TvChannel[]> {
  const { data } = await svc.from('competitions').select('id,name,sport_id,status,visibility,kind').eq('visibility', 'public').in('kind', ['tournament', 'league', 'pool', 'race', 'golf_day']).in('status', ['live', 'registration', 'finished']).order('created_at', { ascending: false }).limit(80);
  const comps = (data ?? []) as { id: string; name: string; sport_id: string; status: string; kind: string }[];
  const ids = comps.map((c) => c.id);
  const none = Promise.resolve({ data: [] as unknown[] });
  const [{ data: fs }, { data: ps }, { data: res }, { data: ges }, { data: sports }, { data: seasons }] = await Promise.all([
    ids.length ? svc.from('fixtures').select('competition_id,status').in('competition_id', ids) : none,
    ids.length ? svc.from('pool_matches').select('competition_id,status').in('competition_id', ids) : none,
    ids.length ? svc.from('race_entries').select('competition_id,status').in('competition_id', ids).eq('status', 'confirmed') : none,
    ids.length ? svc.from('golf_entries').select('competition_id,status').in('competition_id', ids).eq('status', 'confirmed') : none,
    ids.length ? svc.from('sports').select('id,name').in('id', [...new Set(comps.map((c) => c.sport_id))]) : none,
    svc.from('seasons').select('id,name,status,is_public,kind,broadcast').eq('is_public', true).limit(20),
  ]);
  const sportName = new Map(((sports ?? []) as { id: string; name: string }[]).map((s) => [s.id, s.name]));
  const count = new Map<string, { played: number; total: number }>();
  for (const m of [...((fs ?? []) as { competition_id: string; status: string }[]), ...((ps ?? []) as { competition_id: string; status: string }[])]) {
    const n = count.get(m.competition_id) ?? { played: 0, total: 0 };
    if (m.status !== 'cancelled' && m.status !== 'declined') n.total += 1;
    if (m.status === 'finished') n.played += 1;
    count.set(m.competition_id, n);
  }
  const people = new Map<string, number>();
  for (const e of [...((res ?? []) as { competition_id: string }[]), ...((ges ?? []) as { competition_id: string }[])]) people.set(e.competition_id, (people.get(e.competition_id) ?? 0) + 1);
  const noteOf = (c: { id: string; kind: string }): string | null => {
    if (c.kind === 'race' || c.kind === 'golf_day') {
      const n = people.get(c.id) ?? 0;
      return n ? `${n} ${c.kind === 'race' ? 'entered' : n === 1 ? 'golfer' : 'golfers'}` : null;
    }
    const m = count.get(c.id);
    return m?.total ? `${m.played} of ${m.total} played` : null;
  };
  const list: TvChannel[] = comps.flatMap((c) => {
    const note = noteOf(c);
    return note ? [{ competitionId: c.id, name: c.name, sport: sportName.get(c.sport_id) ?? 'Sport', status: c.status, note }] : [];
  });
  for (const a of (seasons ?? []) as { id: string; name: string; status: string; kind: string | null; broadcast?: unknown }[]) {
    // A school day is for its families: it is only listed here when the school asks for that.
    if (a.kind && a.status !== 'draft' && broadcastOf(a.broadcast).listed) list.push({ competitionId: a.id, name: a.name, sport: 'Athletics', status: a.status === 'finished' || a.status === 'closed' ? 'finished' : 'live', note: 'House points' });
  }
  const order: Record<string, number> = { live: 0, registration: 1, finished: 2 };
  return list.sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3));
}
