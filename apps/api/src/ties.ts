import type { SupabaseClient } from '@supabase/supabase-js';
import { recordTieGameSchema, setTieLineupSchema, setTieTemplateSchema, tieGameSchema, tieGameWinner, tieScore } from '@chabuka/shared';
import type { TieGame, TieGameView, TieView } from '@chabuka/shared';
import { z } from 'zod';
import { ActionError } from './actions.js';
import { isEventAdmin } from './competitions.js';
import { recordFixture, reopenFixture } from './fixtures.js';
import { moveGame } from './games.js';
import { DbError, applyChange, change } from './lifecycle.js';
import type { Check, Write } from './lifecycle.js';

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
  stage?: string | null;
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
  version?: number | null;
}

async function loadComp(svc: SupabaseClient, id: string): Promise<CompRow> {
  const { data } = await svc.from('competitions').select('id,kind,organiser_id,org_id,league_id,ties').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Competition not found.');
  return data as CompRow;
}
async function loadFixture(svc: SupabaseClient, id: string): Promise<FixtureRow> {
  const { data } = await svc.from('fixtures').select('id,competition_id,home_team_id,away_team_id,status,stage').eq('id', id).maybeSingle();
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
  if (f.status === 'cancelled') return [];
  const rows = template.map((g, i) => ({ fixture_id: f.id, game_no: i + 1, label: g.label, game: g.game ?? null, race_to: g.raceTo, players: g.players, home_players: [], away_players: [], home_score: 0, away_score: 0, winner_side: null, status: 'scheduled' }));
  try {
    await applyChange(svc, { writes: [{ op: 'insert', table: 'fixture_games', rows }] });
  } catch (err) {
    // Two people opened the match at once: the other one's games are there now.
    if (!(err instanceof DbError && err.code === '23505')) throw err;
  }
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
    roster, canScore: admin || homeCap || awayCap, canCorrect: admin, finished: f.status === 'finished',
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
  await applyChange(svc, {
    checks: [{ table: 'fixture_games', id: g.id, version: g.version }],
    writes: [{ op: 'update', table: 'fixture_games', where: { id: g.id }, set: input.side === 'home' ? { home_players: input.players } : { away_players: input.players }, expect: 1 }],
  });
  return { state: 'saved' };
}

export async function recordTieGame(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = recordTieGameSchema.parse(raw);
  const f = await loadFixture(svc, input.fixtureId);
  const c = await loadComp(svc, f.competition_id);
  const allowed = (await isEventAdmin(svc, c, userId)) || (await captainOf(svc, f.home_team_id, userId)) || (await captainOf(svc, f.away_team_id, userId));
  if (!allowed) throw new ActionError(403, 'Only a captain or the organiser can enter a game result.');
  if (await isEventAdmin(svc, c, userId)) return applyTieGame(svc, f.id, c, input, userId, true);
  const side = (await captainOf(svc, f.home_team_id, userId)) ? 'home' : 'away';
  return applyTieGame(svc, f.id, c, input, userId, false, side);
}

/**
 * Enter one game's score. The last one also records the match, in the same change, so a tie is never left finished in its
 * games but open in the table. `by` is who the result is credited to; only the organiser may change a game already played.
 * A captain's word is not enough on its own: with `side` set, the last game reports the total for the other side to confirm.
 */
async function applyTieGame(svc: SupabaseClient, fixtureId: string, c: CompRow, input: { gameNo: number; homeScore: number; awayScore: number }, by: string, organiser: boolean, side?: 'home' | 'away') {
  return change(async () => {
    const f = await loadFixture(svc, fixtureId);
    if (f.status === 'cancelled') throw new ActionError(409, 'This match was cancelled.');
    if (!f.home_team_id || !f.away_team_id) throw new ActionError(409, 'Both teams are not known yet.');
    if (f.status === 'finished' && !organiser) throw new ActionError(409, 'This match is finished. Ask the organiser to correct it.');
    const games = await ensureGames(svc, f, templateOf(c));
    const g = games.find((x) => x.game_no === input.gameNo);
    if (!g) throw new ActionError(404, 'Game not found.');
    const race = g.race_to ?? 1;
    const winner = tieGameWinner(input.homeScore, input.awayScore, race);
    if (!winner) throw new ActionError(400, `It's a race to ${race}: one side must have exactly ${race} and the other fewer.`);
    if (g.status === 'finished' && !organiser && (g.home_score !== input.homeScore || g.away_score !== input.awayScore)) {
      throw new ActionError(409, `That game is in as ${g.home_score}-${g.away_score}. Ask the organiser to correct it.`);
    }
    const write: Write = { op: 'update', table: 'fixture_games', where: { id: g.id }, set: { home_score: input.homeScore, away_score: input.awayScore, winner_side: winner, status: 'finished' }, expect: 1 };
    // Every game of the tie as it was read, so two scorers entering the last two games can't both think there is one to go.
    const checks: Check[] = games.map((x) => ({ table: 'fixture_games', id: x.id, version: x.version }));
    const after = games.map((x) => (x.id === g.id ? { ...x, winner_side: winner, status: 'finished' as const } : x));
    const score = tieScore(after.map((x) => ({ winner: x.winner_side, status: x.status })));
    const level = score.home === score.away;
    if (!score.complete || (level && f.stage === 'knockout')) {
      // A corrected game can leave a finished knockout tie level: its result comes back out until it is settled.
      if (f.status === 'finished') await reopenFixture(svc, by, f.id, { writes: [write], checks });
      else await moveGame(svc, { table: 'fixtures', id: f.id, actor: by }, () => ({ type: 'tie_game', set: {}, checks, writes: [write], data: { gameNo: g.game_no, home: input.homeScore, away: input.awayScore }, result: 'saved' }));
      return score.complete
        ? { state: 'level', home: score.home, away: score.away, note: 'The tie is level. Add a deciding game or settle it, then record the result.' }
        : { state: 'game_saved', home: score.home, away: score.away };
    }
    if (side && f.status !== 'finished') {
      const out = await reportTie(svc, f.id, by, side, score, write, checks);
      if (out !== 'agreed') return { state: out, home: score.home, away: score.away, note: out === 'disputed' ? 'This does not match the score the other captain reported. The organiser decides now.' : 'All games are in. The other captain now confirms the result.' };
    }
    const saved = await recordFixture(svc, by, f.id, { home: score.home, away: score.away, source: 'manual', endBoard: true, ...(organiser ? { replace: true } : {}), writes: [write], checks });
    // The same total as before (a corrected game that changes nothing overall): only the game itself is saved.
    if (!saved.changed) await applyChange(svc, { checks, writes: [write] });
    return { state: 'finished', home: score.home, away: score.away };
  });
}

/**
 * The tie's total as one captain's report, saved with the last game. When the other captain has already reported the same
 * total it is agreed, and nothing is written here: the caller records the result and the game together.
 */
async function reportTie(svc: SupabaseClient, fixtureId: string, userId: string, side: 'home' | 'away', score: { home: number; away: number }, write: Write, checks: Check[]) {
  const out = await moveGame<'awaiting_confirmation' | 'disputed' | 'agreed'>(svc, { table: 'fixtures', id: fixtureId, actor: userId }, (g) => {
    const r = g as unknown as { status: string; reported_side?: string | null; reported_home?: number | null; reported_away?: number | null };
    // Already in dispute: the game is kept, and the organiser still decides.
    if (r.status === 'disputed') return { type: 'tie_game', set: {}, checks, writes: [write], data: { side, ...score }, result: 'disputed' as const };
    const theirs = r.reported_side && r.reported_side !== side && r.reported_home != null && r.reported_away != null;
    if (theirs && r.reported_home === score.home && r.reported_away === score.away) return { type: 'agree', set: {}, data: { ...score, side }, result: 'agreed' as const };
    if (theirs) return { type: 'dispute', set: { status: 'disputed' }, checks, writes: [write], data: { ...score, side, theirHome: r.reported_home, theirAway: r.reported_away }, result: 'disputed' as const };
    return {
      type: 'report',
      set: { reported_by: userId, reported_side: side, reported_home: score.home, reported_away: score.away, reported_winner: null, reported_at: new Date().toISOString() },
      checks,
      writes: [write],
      data: { ...score, side },
      result: 'awaiting_confirmation' as const,
    };
  });
  return out.result!;
}

/** What a court-code holder sees for a team match on their court: the games and their scores, no rosters. */
export async function tieForCourt(svc: SupabaseClient, fixtureId: string): Promise<TieView | null> {
  const f = await loadFixture(svc, fixtureId);
  const c = await loadComp(svc, f.competition_id);
  const v = await tieView(svc, c.organiser_id, fixtureId);
  return v ? { ...v, roster: { home: [], away: [] }, canPick: { home: false, away: false }, canScore: true, canCorrect: false } : null;
}

/** A game result entered with a court code. Credited to the organiser, like the rest of court scoring. */
export async function recordTieGameForCourt(svc: SupabaseClient, fixtureId: string, raw: unknown) {
  const input = recordTieGameSchema.omit({ fixtureId: true }).parse(raw);
  const f = await loadFixture(svc, fixtureId);
  const c = await loadComp(svc, f.competition_id);
  return applyTieGame(svc, f.id, c, input, c.organiser_id, false);
}
