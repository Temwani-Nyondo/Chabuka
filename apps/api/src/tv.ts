import { adjustmentsOf } from './competitions.js';
import { maskedEntryNames } from './roster.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { leagueTable, poolStandings } from '@chabuka/shared';
import { ActionError } from './actions.js';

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
}

export interface TvView {
  competitionId: string;
  name: string;
  sport: string;
  kind: 'fixture' | 'pool';
  status: string;
  streamUrl: string | null;
  courts: { id: string; label: string; kind: string; streamUrl: string | null; now: TvMatch | null }[];
  queue: TvMatch[];
  results: TvMatch[];
  matches: TvMatch[];
  /** The league table, when the event has one (league stage, or a pool league). */
  standings: { name: string; played: number; won: number; drawn: number; lost: number; diff: number; points: number }[];
}

export async function tvView(svc: SupabaseClient, competitionId: string): Promise<TvView> {
  const { data: c } = await svc.from('competitions').select('id,name,kind,sport_id,status,stream_url,visibility,points_win,points_draw,points_loss,tiebreak_order').eq('id', competitionId).maybeSingle();
  const comp = c as { id: string; name: string; kind: string; sport_id: string; status: string; stream_url?: string | null; visibility?: string; points_win?: number; points_draw?: number; points_loss?: number; tiebreak_order?: string[] | null } | null;
  if (!comp || comp.visibility === 'private') throw new ActionError(404, 'Event not found.');
  const pool = comp.kind === 'pool';
  const [{ data: sport }, { data: courts }] = await Promise.all([
    svc.from('sports').select('name').eq('id', comp.sport_id).maybeSingle(),
    svc.from('competition_courts').select('id,label,kind,sort,stream_url').eq('competition_id', competitionId).order('sort', { ascending: true }),
  ]);
  const names = new Map<string, string>();
  let standings: TvView['standings'] = [];
  let rows: { id: string; a: string | null; b: string | null; scoreA: number | null; scoreB: number | null; status: string; matchNo: number | null; roundLabel: string | null; courtId: string | null; startedAt: string | null; raceTo: number | null; stage: string | null }[];
  if (pool) {
    const [{ data: ms }, { data: es }] = await Promise.all([
      svc.from('pool_matches').select('*').eq('competition_id', competitionId),
      svc.from('pool_entries').select('id,user_id,player_name,partner_name').eq('competition_id', competitionId),
    ]);
    const shown = await maskedEntryNames(svc, (es ?? []) as { id: string; user_id: string | null; player_name: string; partner_name: string | null }[], 'player_name', null);
    for (const e of shown) names.set(e.id, e.partner_name ? `${e.player_name} & ${e.partner_name}` : e.player_name);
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
    }));
  } else {
    const { data: fs } = await svc.from('fixtures').select('*').eq('competition_id', competitionId);
    const ids = [...new Set(((fs ?? []) as Record<string, unknown>[]).flatMap((f) => [f['home_team_id'], f['away_team_id']]).filter((x): x is string => !!x))];
    if (ids.length) {
      const { data: ts } = await svc.from('teams').select('id,name').in('id', ids);
      for (const t of (ts ?? []) as { id: string; name: string }[]) names.set(t.id, t.name);
    }
    const leagueFx = ((fs ?? []) as Record<string, unknown>[]).filter((f) => f['stage'] === 'league');
    if (leagueFx.length > 0) {
      const teamIds = [...new Set(leagueFx.flatMap((f) => [f['home_team_id'], f['away_team_id']]).filter((x): x is string => !!x))];
      standings = leagueTable(teamIds, leagueFx.map((f) => ({ home_team_id: (f['home_team_id'] as string | null) ?? null, away_team_id: (f['away_team_id'] as string | null) ?? null, home_score: f['home_score'] as number | null, away_score: f['away_score'] as number | null, status: String(f['status']) })), { win: comp.points_win ?? 3, draw: comp.points_draw ?? 1, loss: comp.points_loss ?? 0 }, comp.tiebreak_order ?? null, await adjustmentsOf(svc, competitionId))
        .map((r) => ({ name: names.get(r.teamId) ?? 'Team', played: r.played, won: r.won, drawn: r.drawn, lost: r.lost, diff: r.goalDifference, points: r.points }));
    }
    rows = ((fs ?? []) as Record<string, unknown>[]).map((f) => ({
      id: String(f['id']), a: f['home_team_id'] ? names.get(String(f['home_team_id'])) ?? null : null, b: f['away_team_id'] ? names.get(String(f['away_team_id'])) ?? null : null,
      scoreA: f['status'] === 'finished' ? (f['home_score'] as number | null) : null, scoreB: f['status'] === 'finished' ? (f['away_score'] as number | null) : null,
      status: String(f['status']), matchNo: (f['match_no'] as number | null) ?? null, roundLabel: (f['round_label'] as string | null) ?? null,
      courtId: (f['court_id'] as string | null) ?? null, startedAt: (f['started_at'] as string | null) ?? null, raceTo: null, stage: (f['stage'] as string | null) ?? null,
    }));
  }
  // Live scores and share codes from running scoreboards.
  const boards = new Map<string, { code: string; home: number; away: number; status: string }>();
  if (rows.length) {
    const { data: bs } = await svc.from(pool ? 'scoreboards' : 'scoreboards').select('share_code,home_score,away_score,status,fixture_id,pool_match_id').in(pool ? 'pool_match_id' : 'fixture_id', rows.map((r) => r.id));
    for (const b of (bs ?? []) as { share_code: string; home_score: number; away_score: number; status: string; fixture_id: string | null; pool_match_id: string | null }[]) {
      const key = pool ? b.pool_match_id : b.fixture_id;
      if (key) boards.set(key, { code: b.share_code, home: b.home_score, away: b.away_score, status: b.status });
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
        live: running || (!finished && !!r.startedAt), finished, raceTo: r.raceTo, shareCode: board?.code ?? null, stage: r.stage,
      };
    });
  const open = (m: TvMatch) => !m.finished && m.status !== 'cancelled' && m.status !== 'declined';
  return {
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
  };
}
