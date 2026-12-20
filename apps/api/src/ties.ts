import type { SupabaseClient } from '@supabase/supabase-js';
import { recordTieGameSchema, setTieLineupSchema, setTieTemplateSchema, tieGameSchema, tieGameWinner, tieScore } from '@chabuka/shared';
import type { TieGame, TieGameView, TieView } from '@chabuka/shared';
import { z } from 'zod';
import { ActionError, recordFixtureResult } from './actions.js';
import { isEventAdmin } from './competitions.js';

// Team fixtures made of individual games. The organiser sets a template on the competition; the first time anyone
// looks at a fixture its games are made from it. Captains pick who plays each game; the fixture's score is games won.

interface CompRow {
  id: string;
  kind: string;
  organiser_id: string;
  org_id: string | null;
  ties: unknown;
}
interface FixtureRow {
  id: string;
  competition_id: string;
  home_team_id: string | null;
  away_team_id: string | null;
  status: string;
}
interface GameRow {
  id: string;
  fixture_id: string;
  game_no: number;
  label: string;
  game: string | null;
  race_to: number | null;
  players: 1 | 2;
  home_players: string[];
  away_players: string[];
  home_score: number;
  away_score: number;
  winner_side: 'home' | 'away' | null;
  status: TieGameView['status'];
}

async function loadComp(svc: SupabaseClient, id: string): Promise<CompRow> {
  const { data } = await svc.from('competitions').select('id,kind,organiser_id,org_id,ties').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Competition not found.');
  return data as CompRow;
}
async function loadFixture(svc: SupabaseClient, id: string): Promise<FixtureRow> {
  const { data } = await svc.from('fixtures').select('id,competition_id,home_team_id,away_team_id,status').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Match not found.');
  return data as FixtureRow;
}
const templateOf = (c: CompRow): TieGame[] => {
  const parsed = z.array(tieGameSchema).safeParse(c.ties);
  return parsed.success ? parsed.data : [];
};

export async function setTieTemplate(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = setTieTemplateSchema.parse(raw);
  const c = await loadComp(svc, input.competitionId);
  if (!(await isEventAdmin(svc, c, userId))) throw new ActionError(403, 'Only the organiser can do that.');
  if (c.kind === 'pool') throw new ActionError(400, 'Team ties are for team competitions.');
  const { data: played } = await svc.from('fixtures').select('id,status').eq('competition_id', c.id);
  if (((played ?? []) as { status: string }[]).some((x) => x.status !== 'scheduled')) throw new ActionError(409, 'Matches have been played. The games in a tie can no longer change.');
  const { error } = await svc.from('competitions').update({ ties: input.games }).eq('id', c.id);
  if (error) throw new ActionError(500, 'Could not save the games.');
  return { state: 'saved', games: input.games?.length ?? 0 };
}

async function ensureGames(svc: SupabaseClient, f: FixtureRow, template: TieGame[]): Promise<GameRow[]> {
  const { data } = await svc.from('fixture_games').select('*').eq('fixture_id', f.id).order('game_no', { ascending: true });
  const have = (data ?? []) as GameRow[];
  if (have.length > 0 || template.length === 0) return have;
  const rows = template.map((g, i) => ({ fixture_id: f.id, game_no: i + 1, label: g.label, game: g.game ?? null, race_to: g.raceTo, players: g.players, home_players: [], away_players: [], home_score: 0, away_score: 0, winner_side: null, status: 'scheduled' }));
  await svc.from('fixture_games').insert(rows);
  const { data: again } = await svc.from('fixture_games').select('*').eq('fixture_id', f.id).order('game_no', { ascending: true });
  return (again ?? []) as GameRow[];
}

async function captainOf(svc: SupabaseClient, teamId: string | null, userId: string): Promise<boolean> {
  if (!teamId) return false;
  const { data } = await svc.from('team_members').select('role').eq('team_id', teamId).eq('user_id', userId).maybeSingle();
  const role = (data as { role?: string } | null)?.role;
  return role === 'captain' || role === 'owner';
}

export async function tieView(svc: SupabaseClient, userId: string, fixtureId: string): Promise<TieView | null> {
  const f = await loadFixture(svc, fixtureId);
  const c = await loadComp(svc, f.competition_id);
  const template = templateOf(c);
  if (template.length === 0) return null;
  const games = await ensureGames(svc, f, template);
  const ids = [...new Set(games.flatMap((g) => [...g.home_players, ...g.away_players]))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data } = await svc.from('profiles').select('id,name').in('id', ids);
    for (const p of (data ?? []) as { id: string; name: string | null }[]) names.set(p.id, p.name?.trim() || 'Player');
  }
  const { data: ts } = await svc.from('teams').select('id,name').in('id', [f.home_team_id, f.away_team_id].filter((x): x is string => !!x));
  const tn = new Map(((ts ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
  const admin = await isEventAdmin(svc, c, userId);
  const [homeCap, awayCap] = await Promise.all([captainOf(svc, f.home_team_id, userId), captainOf(svc, f.away_team_id, userId)]);
  const rosterOf = async (teamId: string | null, allowed: boolean) => {
    if (!teamId || !allowed) return [];
    const { data: ms } = await svc.from('team_members').select('user_id').eq('team_id', teamId);
    const uids = ((ms ?? []) as { user_id: string }[]).map((m) => m.user_id);
    if (!uids.length) return [];
    const { data: ps } = await svc.from('profiles').select('id,name').in('id', uids);
    return ((ps ?? []) as { id: string; name: string | null }[]).map((p) => ({ id: p.id, name: p.name?.trim() || 'Player' }));
  };
  const roster = { home: await rosterOf(f.home_team_id, admin || homeCap), away: await rosterOf(f.away_team_id, admin || awayCap) };
  const views: TieGameView[] = games.map((g) => ({
    gameNo: g.game_no, label: g.label, game: g.game, players: g.players, raceTo: g.race_to ?? 1,
    home: g.home_players.map((id) => ({ id, name: names.get(id) ?? 'Player' })), away: g.away_players.map((id) => ({ id, name: names.get(id) ?? 'Player' })),
    homeScore: g.home_score, awayScore: g.away_score, winner: g.winner_side, status: g.status,
  }));
  const score = tieScore(views);
  return {
    fixtureId, homeName: tn.get(f.home_team_id ?? '') ?? 'Home', awayName: tn.get(f.away_team_id ?? '') ?? 'Away', games: views,
    homeGames: score.home, awayGames: score.away, canPick: { home: admin || homeCap, away: admin || awayCap },
    roster, canScore: admin || homeCap || awayCap, finished: f.status === 'finished',
  };
}

export async function setTieLineup(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = setTieLineupSchema.parse(raw);
  const f = await loadFixture(svc, input.fixtureId);
  const c = await loadComp(svc, f.competition_id);
  const teamId = input.side === 'home' ? f.home_team_id : f.away_team_id;
  if (!(await isEventAdmin(svc, c, userId)) && !(await captainOf(svc, teamId, userId))) throw new ActionError(403, 'Only that team\'s captain or the organiser can pick the players.');
  if (f.status === 'finished') throw new ActionError(409, 'This match is finished.');
  const games = await ensureGames(svc, f, templateOf(c));
  const g = games.find((x) => x.game_no === input.gameNo);
  if (!g) throw new ActionError(404, 'Game not found.');
  if (g.status === 'finished') throw new ActionError(409, 'That game is already played.');
  if (input.players.length > g.players) throw new ActionError(400, g.players === 1 ? 'That game is singles: pick one player.' : 'That game is doubles: pick two players.');
  if (new Set(input.players).size !== input.players.length) throw new ActionError(400, 'Pick two different players.');
  if (input.players.length > 0) {
    const { data } = await svc.from('team_members').select('user_id').eq('team_id', teamId ?? '').in('user_id', input.players);
    if (((data ?? []) as unknown[]).length !== input.players.length) throw new ActionError(400, 'Every player must be on that team.');
  }
  await svc.from('fixture_games').update(input.side === 'home' ? { home_players: input.players } : { away_players: input.players }).eq('id', g.id);
  return { state: 'saved' };
}

export async function recordTieGame(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = recordTieGameSchema.parse(raw);
  const f = await loadFixture(svc, input.fixtureId);
  const c = await loadComp(svc, f.competition_id);
  const allowed = (await isEventAdmin(svc, c, userId)) || (await captainOf(svc, f.home_team_id, userId)) || (await captainOf(svc, f.away_team_id, userId));
  if (!allowed) throw new ActionError(403, 'Only a captain or the organiser can enter a game result.');
  return applyTieGame(svc, f, c, input, userId);
}

/** Enter one game's score and, when every game is played, record the fixture. `by` is who the result is credited to. */
async function applyTieGame(svc: SupabaseClient, f: FixtureRow, c: CompRow, input: { gameNo: number; homeScore: number; awayScore: number }, by: string) {
  if (f.status === 'finished') throw new ActionError(409, 'This match is finished.');
  if (!f.home_team_id || !f.away_team_id) throw new ActionError(409, 'Both teams are not known yet.');
  const games = await ensureGames(svc, f, templateOf(c));
  const g = games.find((x) => x.game_no === input.gameNo);
  if (!g) throw new ActionError(404, 'Game not found.');
  const race = g.race_to ?? 1;
  const winner = tieGameWinner(input.homeScore, input.awayScore, race);
  if (!winner) throw new ActionError(400, `It's a race to ${race}: one side must have exactly ${race} and the other fewer.`);
  await svc.from('fixture_games').update({ home_score: input.homeScore, away_score: input.awayScore, winner_side: winner, status: 'finished' }).eq('id', g.id);
  const after = games.map((x) => (x.id === g.id ? { ...x, winner_side: winner, status: 'finished' as const } : x));
  const score = tieScore(after.map((x) => ({ winner: x.winner_side, status: x.status })));
  if (!score.complete) return { state: 'game_saved', home: score.home, away: score.away };
  const knockout = (await svc.from('fixtures').select('stage').eq('id', f.id).maybeSingle()).data as { stage?: string } | null;
  if (score.home === score.away && knockout?.stage === 'knockout') {
    return { state: 'level', home: score.home, away: score.away, note: 'The tie is level. Add a deciding game or settle it, then record the result.' };
  }
  const winnerTeam = score.home > score.away ? f.home_team_id : score.away > score.home ? f.away_team_id : undefined;
  await recordFixtureResult(svc, f.id, score.home, score.away, by, winnerTeam);
  return { state: 'finished', home: score.home, away: score.away };
}

/** What a court-code holder sees for a team match on their court: the games and their scores, no rosters. */
export async function tieForCourt(svc: SupabaseClient, fixtureId: string): Promise<TieView | null> {
  const f = await loadFixture(svc, fixtureId);
  const c = await loadComp(svc, f.competition_id);
  const v = await tieView(svc, c.organiser_id, fixtureId);
  return v ? { ...v, roster: { home: [], away: [] }, canPick: { home: false, away: false }, canScore: true } : null;
}

/** A game result entered with a court code. Credited to the organiser, like the rest of court scoring. */
export async function recordTieGameForCourt(svc: SupabaseClient, fixtureId: string, raw: unknown) {
  const input = recordTieGameSchema.omit({ fixtureId: true }).parse(raw);
  const f = await loadFixture(svc, fixtureId);
  const c = await loadComp(svc, f.competition_id);
  return applyTieGame(svc, f, c, input, c.organiser_id);
}
