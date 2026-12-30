import type { SupabaseClient } from '@supabase/supabase-js';
import { ActionError } from './actions.js';
import { startsIn } from './poolStarts.js';
import { isMinorProfile } from './guardians.js';

// The match centre: one match, told as a story. Who is playing, how each side got here, how they have been playing and
// how they have done against each other. Public (names and scores only, like the draw itself); no ratings are shown.

export interface CentreSide {
  name: string;
  colour: string | null;
  logoUrl: string | null;
  seed: number | null;
  /** Last results, newest last: W, D or L. */
  form: ('W' | 'D' | 'L')[];
  /** The way here, in this competition. */
  path: { opponent: string; score: string; won: boolean }[];
}

export interface MatchCentre {
  kind: 'fixture' | 'pool';
  id: string;
  competitionId: string;
  competition: string;
  sport: string;
  roundLabel: string | null;
  matchNo: number | null;
  court: string | null;
  status: string;
  live: boolean;
  a: CentreSide;
  b: CentreSide;
  scoreA: number | null;
  scoreB: number | null;
  winner: 'a' | 'b' | null;
  raceTo: number | null;
  /** Pool: frames each side began on, and a match given rather than played. */
  startA?: number;
  startB?: number;
  given?: 'walkover' | 'retired' | null;
  headToHead: { a: number; b: number; draws: number } | null;
  /** The live scoreboard for this match, if one has been opened. */
  shareCode: string | null;
  /** A link to a live stream for this match (its court's, else the event's). Links only. */
  streamUrl: string | null;
}

type Result = { competitionId?: string; opponentId: string | null; opponent: string; mine: number; theirs: number; at: string };
const letter = (r: Result): 'W' | 'D' | 'L' => (r.mine > r.theirs ? 'W' : r.mine < r.theirs ? 'L' : 'D');

async function sportName(svc: SupabaseClient, sportId: string): Promise<string> {
  const { data } = await svc.from('sports').select('name').eq('id', sportId).maybeSingle();
  return (data as { name?: string } | null)?.name ?? 'Sport';
}

async function courtStream(svc: SupabaseClient, courtId: string | null, fallback: string | null): Promise<string | null> {
  if (!courtId) return fallback;
  const { data } = await svc.from('competition_courts').select('stream_url').eq('id', courtId).maybeSingle();
  return (data as { stream_url?: string | null } | null)?.stream_url ?? fallback;
}

async function courtLabel(svc: SupabaseClient, courtId: string | null): Promise<string | null> {
  if (!courtId) return null;
  const { data } = await svc.from('competition_courts').select('label').eq('id', courtId).maybeSingle();
  return (data as { label?: string } | null)?.label ?? null;
}

async function shareCodeOf(svc: SupabaseClient, col: 'fixture_id' | 'pool_match_id', id: string): Promise<string | null> {
  const { data } = await svc.from('scoreboards').select('share_code').eq(col, id).maybeSingle();
  return (data as { share_code?: string } | null)?.share_code ?? null;
}

interface FixtureRow {
  id: string;
  competition_id: string;
  home_team_id: string | null;
  away_team_id: string | null;
  home_score: number | null;
  away_score: number | null;
  status: string;
  round_label: string | null;
  match_no: number | null;
  court_id: string | null;
  winner_team_id: string | null;
  started_at: string | null;
}

async function teamResults(svc: SupabaseClient, teamId: string): Promise<Result[]> {
  const [home, away] = await Promise.all([
    svc.from('fixtures').select('id,competition_id,home_team_id,away_team_id,home_score,away_score,status,called_at,started_at').eq('home_team_id', teamId).eq('status', 'finished'),
    svc.from('fixtures').select('id,competition_id,home_team_id,away_team_id,home_score,away_score,status,called_at,started_at').eq('away_team_id', teamId).eq('status', 'finished'),
  ]);
  type R = FixtureRow & { called_at: string | null };
  const out: (Result & { order: string })[] = [];
  for (const f of [...((home.data ?? []) as R[]), ...((away.data ?? []) as R[])]) {
    const isHome = f.home_team_id === teamId;
    const opp = isHome ? f.away_team_id : f.home_team_id;
    const at = f.started_at ?? f.called_at ?? '';
    out.push({ competitionId: f.competition_id, opponentId: opp, opponent: 'Opponent', mine: (isHome ? f.home_score : f.away_score) ?? 0, theirs: (isHome ? f.away_score : f.home_score) ?? 0, at, order: at + f.id });
  }
  return out.sort((x, y) => x.order.localeCompare(y.order));
}

async function teamNames(svc: SupabaseClient, ids: string[]): Promise<Map<string, { name: string; colour: string | null; logo: string | null }>> {
  const { data } = await svc.from('teams').select('id,name,kit_colour,logo_url').in('id', ids);
  return new Map(((data ?? []) as { id: string; name: string; kit_colour: string | null; logo_url: string | null }[]).map((t) => [t.id, { name: t.name, colour: t.kit_colour, logo: t.logo_url }]));
}

async function fixtureCentre(svc: SupabaseClient, id: string): Promise<MatchCentre> {
  const { data } = await svc.from('fixtures').select('*').eq('id', id).maybeSingle();
  const f = data as FixtureRow | null;
  if (!f) throw new ActionError(404, 'Match not found.');
  const { data: c } = await svc.from('competitions').select('name,sport_id,visibility,stream_url').eq('id', f.competition_id).maybeSingle();
  const comp = c as { name: string; sport_id: string; visibility?: string; stream_url?: string | null } | null;
  if (!comp) throw new ActionError(404, 'Match not found.');
  const ids = [f.home_team_id, f.away_team_id].filter((x): x is string => !!x);
  const teams = await teamNames(svc, ids);
  const loaded = new Map<string, { all: Result[]; here: Result[] }>();
  for (const teamId of ids) loaded.set(teamId, { all: await teamResults(svc, teamId), here: [] });
  for (const teamId of ids) loaded.get(teamId)!.here = loaded.get(teamId)!.all.filter((r) => r.competitionId === f.competition_id);
  // Opponent names, in one lookup.
  const oppIds = [...new Set([...loaded.values()].flatMap((l) => l.all.map((r) => r.opponentId)).filter((x): x is string => !!x))];
  const nameMap = new Map([...teams].map(([k, v]) => [k, v.name]));
  if (oppIds.length) for (const [k, v] of await teamNames(svc, oppIds)) nameMap.set(k, v.name);
  for (const l of loaded.values()) for (const r of l.all) if (r.opponentId) r.opponent = nameMap.get(r.opponentId) ?? 'Opponent';
  const side = async (teamId: string | null): Promise<CentreSide> => {
    const t = teamId ? teams.get(teamId) : undefined;
    if (!teamId) return { name: 'To be decided', colour: null, logoUrl: null, seed: null, form: [], path: [] };
    const { all, here } = loaded.get(teamId)!;
    return {
      name: t?.name ?? 'Team',
      colour: t?.colour ?? null,
      logoUrl: t?.logo ?? null,
      seed: null,
      form: all.slice(-5).map(letter),
      path: here.map((r) => ({ opponent: r.opponent, score: `${r.mine}-${r.theirs}`, won: r.mine > r.theirs })),
    };
  };
  const [a, b] = await Promise.all([side(f.home_team_id), side(f.away_team_id)]);
  let headToHead: MatchCentre['headToHead'] = null;
  if (f.home_team_id && f.away_team_id) {
    const meetings = loaded.get(f.home_team_id)!.all.filter((r) => r.opponentId === f.away_team_id);
    headToHead = { a: meetings.filter((r) => r.mine > r.theirs).length, b: meetings.filter((r) => r.mine < r.theirs).length, draws: meetings.filter((r) => r.mine === r.theirs).length };
  }
  const finished = f.status === 'finished';
  return {
    kind: 'fixture',
    id: f.id,
    competitionId: f.competition_id,
    competition: comp.name,
    sport: await sportName(svc, comp.sport_id),
    roundLabel: f.round_label,
    matchNo: f.match_no,
    court: await courtLabel(svc, f.court_id),
    status: f.status,
    live: f.status === 'scheduled' && !!f.started_at,
    a,
    b,
    scoreA: finished ? f.home_score : null,
    scoreB: finished ? f.away_score : null,
    winner: !finished || f.home_score == null || f.away_score == null ? null : f.home_score > f.away_score ? 'a' : f.away_score > f.home_score ? 'b' : null,
    raceTo: null,
    headToHead,
    shareCode: await shareCodeOf(svc, 'fixture_id', f.id),
    streamUrl: await courtStream(svc, f.court_id, comp.stream_url ?? null),
  };
}

interface PoolRow {
  id: string;
  competition_id: string | null;
  entry_a: string | null;
  entry_b: string | null;
  frames_a: number;
  frames_b: number;
  race_to: number;
  status: string;
  round_label: string | null;
  match_no: number | null;
  court_id: string | null;
  winner_side: 'a' | 'b' | null;
  started_at: string | null;
  result_kind?: string | null;
  start_a?: number | null;
  start_b?: number | null;
}

async function poolCentre(svc: SupabaseClient, id: string): Promise<MatchCentre> {
  const { data } = await svc.from('pool_matches').select('*').eq('id', id).maybeSingle();
  const m = data as PoolRow | null;
  if (!m || !m.competition_id) throw new ActionError(404, 'Match not found.');
  const { data: c } = await svc.from('competitions').select('name,sport_id,stream_url').eq('id', m.competition_id).maybeSingle();
  const comp = c as { name: string; sport_id: string; stream_url?: string | null } | null;
  if (!comp) throw new ActionError(404, 'Match not found.');
  const { data: entries } = await svc.from('pool_entries').select('id,player_name,partner_name,seed,head_start').eq('competition_id', m.competition_id);
  const byId = new Map(((entries ?? []) as { id: string; player_name: string; partner_name: string | null; seed: number | null; head_start?: number }[]).map((e) => [e.id, e]));
  const label = (e?: { player_name: string; partner_name: string | null }) => (e ? (e.partner_name ? `${e.player_name} & ${e.partner_name}` : e.player_name) : 'To be decided');
  const { data: all } = await svc.from('pool_matches').select('*').eq('competition_id', m.competition_id).eq('status', 'finished');
  const done = ((all ?? []) as PoolRow[]).sort((x, y) => (x.match_no ?? 0) - (y.match_no ?? 0));
  const side = (entryId: string | null): CentreSide => {
    const e = entryId ? byId.get(entryId) : undefined;
    const mine = entryId ? done.filter((x) => x.entry_a === entryId || x.entry_b === entryId) : [];
    const path = mine.map((x) => {
      const isA = x.entry_a === entryId;
      const opp = byId.get((isA ? x.entry_b : x.entry_a) ?? '');
      const my = isA ? x.frames_a : x.frames_b;
      const their = isA ? x.frames_b : x.frames_a;
      return { opponent: label(opp), score: x.result_kind === 'walkover' ? 'w/o' : `${my}-${their}`, won: x.winner_side === (isA ? 'a' : 'b') };
    });
    return {
      name: label(e),
      colour: null,
      logoUrl: null,
      seed: e?.seed ?? null,
      form: path.slice(-5).map((p) => (p.won ? 'W' : 'L')),
      path,
    };
  };
  const starts = startsIn(m, (e) => byId.get(e)?.head_start ?? 0);
  const finished = m.status === 'finished';
  return {
    kind: 'pool',
    id: m.id,
    competitionId: m.competition_id,
    competition: comp.name,
    sport: await sportName(svc, comp.sport_id),
    roundLabel: m.round_label,
    matchNo: m.match_no,
    court: await courtLabel(svc, m.court_id),
    status: m.status,
    live: m.status === 'scheduled' && !!m.started_at,
    a: side(m.entry_a),
    b: side(m.entry_b),
    scoreA: finished || m.frames_a + m.frames_b > 0 ? m.frames_a : null,
    scoreB: finished || m.frames_a + m.frames_b > 0 ? m.frames_b : null,
    winner: finished ? m.winner_side : null,
    raceTo: m.race_to,
    startA: starts.a,
    startB: starts.b,
    given: m.result_kind === 'walkover' || m.result_kind === 'retired' ? m.result_kind : null,
    headToHead: null,
    shareCode: await shareCodeOf(svc, 'pool_match_id', m.id),
    streamUrl: await courtStream(svc, m.court_id, comp.stream_url ?? null),
  };
}

export async function matchCentre(svc: SupabaseClient, kind: string, id: string): Promise<MatchCentre> {
  if (kind === 'fixture') return fixtureCentre(svc, id);
  if (kind === 'pool') return poolCentre(svc, id);
  throw new ActionError(404, 'Match not found.');
}

export interface Performer {
  userId: string;
  name: string;
  teamName: string | null;
  goals: number;
  assists: number;
  mvps: number;
  games: number;
}

/** Scorers, assists and player-of-the-match picks across a team competition. Under-18s never appear. */
export async function topPerformers(svc: SupabaseClient, competitionId: string): Promise<Performer[]> {
  const { data: fx } = await svc.from('fixtures').select('id').eq('competition_id', competitionId).eq('status', 'finished');
  const ids = ((fx ?? []) as { id: string }[]).map((f) => f.id);
  if (ids.length === 0) return [];
  const { data } = await svc.from('player_stats').select('user_id,team_id,goals,assists,mvp').eq('source', 'fixture').in('source_id', ids);
  const by = new Map<string, Performer & { teamId: string | null }>();
  for (const r of (data ?? []) as { user_id: string; team_id: string | null; goals: number; assists: number; mvp: boolean }[]) {
    const p = by.get(r.user_id) ?? { userId: r.user_id, name: '', teamName: null, goals: 0, assists: 0, mvps: 0, games: 0, teamId: r.team_id };
    p.goals += r.goals;
    p.assists += r.assists;
    p.mvps += r.mvp ? 1 : 0;
    p.games += 1;
    by.set(r.user_id, p);
  }
  const rows = [...by.values()].filter((p) => p.goals + p.assists + p.mvps > 0);
  if (rows.length === 0) return [];
  const { data: profs } = await svc.from('profiles').select('id,name,account_kind,birth_date,birth_year').in('id', rows.map((r) => r.userId));
  const prof = new Map(((profs ?? []) as { id: string; name: string | null; account_kind?: string | null; birth_date?: string | null; birth_year?: number | null }[]).map((p) => [p.id, p]));
  const teamIds = [...new Set(rows.map((r) => r.teamId).filter((x): x is string => !!x))];
  const teams = teamIds.length ? await teamNames(svc, teamIds) : new Map();
  const now = new Date();
  return rows
    .filter((r) => !isMinorProfile(prof.get(r.userId), now))
    .map(({ teamId, ...p }) => ({ ...p, name: prof.get(p.userId)?.name?.trim() || 'Player', teamName: (teamId && teams.get(teamId)?.name) || null }))
    .sort((a, b) => b.goals - a.goals || b.assists - a.assists || b.mvps - a.mvps)
    .slice(0, 10);
}
