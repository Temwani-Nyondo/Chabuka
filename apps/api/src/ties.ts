import type { SupabaseClient } from '@supabase/supabase-js';
import {
  addDeciderSchema,
  answerMoveSchema,
  isYouthLabel,
  lineupSize,
  moveRequestSchema,
  playerTable,
  proposeMoveSchema,
  recordTieGameSchema,
  recordTieSheetSchema,
  setTieLineupSchema,
  setTieTemplateSchema,
  settleTieGame,
  submitLineupSchema,
  substituteSchema,
  tieFrameSchema,
  tieGameSchema,
  tieLevel,
  tieProblem,
  tieRulesOf,
  tieScore,
  tieUndoSchema,
} from '@chabuka/shared';
import type { MoveRequest, PlayerLine, TieFrame, TieGame, TieGameResult, TieGameView, TieRules, TieSide, TieView } from '@chabuka/shared';
import { z } from 'zod';
import { ActionError, notifyUsers } from './actions.js';
import { isEventAdmin, leadersOf, loadCompetitionV2, membersOfTeams, organisersOf } from './competitions.js';
import { TOO_EARLY, changeFixture, recordFixture, reopenFixture, tooEarly } from './fixtures.js';
import { moveGame } from './games.js';
import { isMinorProfile } from './guardians.js';
import { DbError, StaleError, applyChange, change, follows } from './lifecycle.js';
import type { Check, Json, Write } from './lifecycle.js';
import { fixtureNames } from './social.js';
import { registerMembers } from './teamClaims.js';

// Team fixtures made of individual games. The organiser sets the games and how the match is won on the competition; the
// first time anyone looks at a fixture its games are made from them. Captains name who plays, the games are scored one by
// one (at the table, on a phone, or as a whole sheet afterwards), and the match score follows from them.
//
// Players are squad places (competition_squads), so a name without an account can play. A line-up being kept from the
// other side is never sent to them: the fixture itself only says when each side handed theirs in.

type Side = 'home' | 'away';

interface CompRow {
  id: string;
  name: string;
  kind: string;
  organiser_id: string;
  org_id: string | null;
  league_id: string | null;
  league_season_id?: string | null;
  division_name?: string | null;
  category?: string | null;
  visibility?: string | null;
  ties: unknown;
  tie_rules?: unknown;
  rules?: unknown;
}
interface FixtureRow {
  id: string;
  competition_id: string;
  home_team_id: string | null;
  away_team_id: string | null;
  status: string;
  stage?: string | null;
  starts_at?: string | null;
  started_at?: string | null;
  lineups?: { home?: string | null; away?: string | null } | null;
  move_request?: unknown;
  reported_side?: Side | null;
  reported_home?: number | null;
  reported_away?: number | null;
  version?: number | null;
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
  home_squad?: string[];
  away_squad?: string[];
  home_score: number;
  away_score: number;
  winner_side: Side | null;
  status: TieGameView['status'];
  frames?: TieFrame[];
  forfeit?: boolean;
  scored_at?: string | null;
  version?: number | null;
}
interface SquadRow {
  id: string;
  team_id: string;
  user_id: string | null;
  player_name: string;
  released_at: string | null;
}
interface Person {
  id: string;
  name: string;
}

const other = (s: Side): Side => (s === 'home' ? 'away' : 'home');
const teamOn = (f: FixtureRow, s: Side) => (s === 'home' ? f.home_team_id : f.away_team_id);

async function loadComp(svc: SupabaseClient, id: string): Promise<CompRow> {
  const { data } = await svc.from('competitions').select('id,name,kind,organiser_id,org_id,league_id,league_season_id,division_name,category,visibility,ties,tie_rules,rules').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Competition not found.');
  return data as CompRow;
}
async function loadFixture(svc: SupabaseClient, id: string): Promise<FixtureRow> {
  const { data } = await svc.from('fixtures').select('*').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Match not found.');
  return data as FixtureRow;
}
const templateOf = (c: { ties: unknown }): TieGame[] => {
  const parsed = z.array(tieGameSchema).safeParse(c.ties);
  return parsed.success ? parsed.data : [];
};
const result = (g: GameRow) => ({ gameNo: g.game_no, homeScore: g.home_score, awayScore: g.away_score, winner: g.winner_side, status: g.status });
/** Has a side already reached the total that wins the match? */
const alreadyWon = (games: TieGameResult[], rules: TieRules): boolean => {
  const s = tieScore(games, rules);
  return rules.target !== null && (s.home >= rules.target || s.away >= rules.target);
};
const hasBegun = (games: GameRow[]) => games.some((g) => g.status === 'live' || g.status === 'finished');

/** Supabase hands back at most a thousand rows at a time, and a season of 25-game matches is more than that. */
async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new ActionError(500, 'Could not load the games.');
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

// --- The organiser's set-up ----------------------------------------------------------------------------------------------

export async function setTieTemplate(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = setTieTemplateSchema.parse(raw);
  const c = await loadComp(svc, input.competitionId);
  if (!(await isEventAdmin(svc, c, userId))) throw new ActionError(403, 'Only the organiser can do that.');
  if (c.kind === 'pool') throw new ActionError(400, 'Team ties are for team competitions.');
  const rules = input.rules ?? tieRulesOf(c.tie_rules);
  const problem = input.games ? tieProblem(input.games, rules) : null;
  if (problem) throw new ActionError(400, problem);
  let comps = [c];
  if (input.everyDivision && c.league_season_id) {
    const { data } = await svc.from('competitions').select('id,name,kind,organiser_id,org_id,league_id,ties,tie_rules').eq('league_season_id', c.league_season_id);
    comps = (data ?? []) as CompRow[];
  }
  const key = (games: TieGame[] | null, r: TieRules) => JSON.stringify([(games ?? []).map((g) => [g.label, g.game ?? null, g.players, g.raceTo, g.home ?? null, g.away ?? null]), r.count, r.target, r.draws]);
  const wanted = key(input.games, rules);
  const fresh: string[] = [];
  for (const x of comps) {
    if (key(templateOf(x), tieRulesOf(x.tie_rules)) === wanted) continue;
    const { data: played } = await svc.from('fixtures').select('id,status,started_at').eq('competition_id', x.id);
    const rows = (played ?? []) as { id: string; status: string; started_at?: string | null }[];
    if (rows.some((r) => r.status !== 'scheduled' || r.started_at)) throw new ActionError(409, 'Matches have been played. The games in a tie can no longer change.');
    fresh.push(...rows.map((r) => r.id));
  }
  const { error } = await svc.from('competitions').update({ ties: input.games, ...(input.rules ? { tie_rules: rules } : {}) }).in('id', comps.map((x) => x.id));
  if (error) throw new ActionError(500, 'Could not save the games.');
  // Matches someone has already looked at were given the old games: they get the new ones next time.
  for (let i = 0; i < fresh.length; i += 100) {
    const ids = fresh.slice(i, i + 100);
    await svc.from('fixture_games').delete().in('fixture_id', ids);
    await svc.from('fixtures').update({ lineups: null }).in('id', ids);
  }
  return { state: 'saved', games: input.games?.length ?? 0, divisions: comps.length };
}

async function gamesOf(svc: SupabaseClient, fixtureId: string): Promise<GameRow[]> {
  const { data } = await svc.from('fixture_games').select('*').eq('fixture_id', fixtureId).order('game_no', { ascending: true });
  return (data ?? []) as GameRow[];
}

async function ensureGames(svc: SupabaseClient, f: FixtureRow, template: TieGame[]): Promise<GameRow[]> {
  const have = await gamesOf(svc, f.id);
  if (have.length > 0 || template.length === 0) return have;
  if (f.status === 'cancelled') return [];
  const rows = template.map((g, i) => ({ fixture_id: f.id, game_no: i + 1, label: g.label, game: g.game ?? null, race_to: g.raceTo, players: g.players, home_players: [], away_players: [], home_score: 0, away_score: 0, winner_side: null, status: 'scheduled' }));
  try {
    await applyChange(svc, { writes: [{ op: 'insert', table: 'fixture_games', rows }] });
  } catch (err) {
    // Two people opened the match at once: the other one's games are there now.
    if (!(err instanceof DbError && err.code === '23505')) throw err;
  }
  return gamesOf(svc, f.id);
}

async function captainOf(svc: SupabaseClient, teamId: string | null, userId: string): Promise<boolean> {
  if (!teamId) return false;
  const { data } = await svc.from('team_members').select('role').eq('team_id', teamId).eq('user_id', userId).maybeSingle();
  const role = (data as { role?: string } | null)?.role;
  return role === 'captain' || role === 'owner';
}

interface Tie {
  f: FixtureRow;
  c: CompRow;
  template: TieGame[];
  rules: TieRules;
  games: GameRow[];
  size: number;
}
async function loadTie(svc: SupabaseClient, fixtureId: string): Promise<Tie> {
  const f = await loadFixture(svc, fixtureId);
  const c = await loadComp(svc, f.competition_id);
  const template = templateOf(c);
  return { f, c, template, rules: tieRulesOf(c.tie_rules), games: await ensureGames(svc, f, template), size: lineupSize(template) };
}

interface Who {
  admin: boolean;
  home: boolean;
  away: boolean;
}
async function whoIs(svc: SupabaseClient, t: Tie, userId: string): Promise<Who> {
  const [admin, home, away] = await Promise.all([isEventAdmin(svc, t.c, userId), captainOf(svc, t.f.home_team_id, userId), captainOf(svc, t.f.away_team_id, userId)]);
  return { admin, home, away };
}

/** When captains stop being able to change their own line-up; null while only the first frame stops them. */
const closesAt = (t: Tie): number | null => (t.rules.lineupHours === null || !t.f.starts_at ? null : new Date(t.f.starts_at).getTime() - t.rules.lineupHours * 3_600_000);

/** Can each side see the other's players? Not until both are in, when the organiser asked for that. */
function revealed(t: Tie, now: number): boolean {
  if (!t.rules.hidden || t.f.status === 'finished' || hasBegun(t.games)) return true;
  if (t.f.lineups?.home && t.f.lineups?.away) return true;
  const close = closesAt(t);
  return close !== null && close <= now;
}

/** May this person see that side's players? An organiser can, unless they captain the side it is being kept from. */
const maySee = (t: Tie, who: Who, side: Side, now: number) => revealed(t, now) || who[side] || (who.admin && !who[other(side)]);

// --- Who is playing ------------------------------------------------------------------------------------------------------

const picked = (g: GameRow, side: Side): string[] => {
  const squad = side === 'home' ? g.home_squad : g.away_squad;
  return squad?.length ? squad : side === 'home' ? (g.home_players ?? []) : (g.away_players ?? []);
};

async function namesOf(svc: SupabaseClient, games: GameRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(games.flatMap((g) => [...picked(g, 'home'), ...picked(g, 'away')]))];
  const names = new Map<string, string>();
  if (!ids.length) return names;
  const { data: squad } = await svc.from('competition_squads').select('id,player_name').in('id', ids);
  for (const p of (squad ?? []) as { id: string; player_name: string }[]) names.set(p.id, p.player_name);
  const rest = ids.filter((x) => !names.has(x));
  if (rest.length) {
    const { data } = await svc.from('profiles').select('id,name').in('id', rest);
    for (const p of (data ?? []) as { id: string; name: string | null }[]) names.set(p.id, p.name?.trim() || 'Player');
  }
  return names;
}

const activeSquad = async (svc: SupabaseClient, competitionId: string, teamId: string): Promise<SquadRow[]> => {
  const { data } = await svc.from('competition_squads').select('*').eq('competition_id', competitionId).eq('team_id', teamId).is('released_at', null);
  return (data ?? []) as SquadRow[];
};

/** Who a captain can pick: the squad, then anyone in the team who isn't registered yet (picking them registers them). */
async function rosterOf(svc: SupabaseClient, c: CompRow, teamId: string | null): Promise<Person[]> {
  if (!teamId) return [];
  const squad = await activeSquad(svc, c.id, teamId);
  const { data: ms } = await svc.from('team_members').select('user_id').eq('team_id', teamId);
  const have = new Set(squad.map((r) => r.user_id));
  const uids = ((ms ?? []) as { user_id: string }[]).map((m) => m.user_id).filter((u) => !have.has(u));
  const { data: ps } = uids.length ? await svc.from('profiles').select('id,name').in('id', uids) : { data: [] };
  const byName = (a: Person, b: Person) => a.name.localeCompare(b.name);
  return [
    ...squad.map((r) => ({ id: r.id, name: r.player_name })).sort(byName),
    ...((ps ?? []) as { id: string; name: string | null }[]).map((p) => ({ id: p.id, name: p.name?.trim() || 'Player' })).sort(byName),
  ];
}

/** The squad places for what a captain picked. Accounts not registered yet are checked against the rules and registered. */
async function squadPlaces(svc: SupabaseClient, t: Tie, teamId: string | null, picks: string[], by: string, admin: boolean): Promise<Map<string, string>> {
  const wanted = [...new Set(picks)];
  if (!wanted.length || !teamId) return new Map();
  const squad = await activeSquad(svc, t.c.id, teamId);
  const out = new Map<string, string>();
  const missing: string[] = [];
  for (const p of wanted) {
    const row = squad.find((r) => r.id === p) ?? squad.find((r) => r.user_id === p);
    if (row) out.set(p, row.id);
    else missing.push(p);
  }
  if (missing.length) {
    const { data } = await svc.from('team_members').select('user_id').eq('team_id', teamId).in('user_id', missing);
    if (((data ?? []) as unknown[]).length !== missing.length) throw new ActionError(400, 'Every player must be on that team.');
    await registerMembers(svc, t.c.id, teamId, missing, by, { organiser: admin });
    for (const r of await activeSquad(svc, t.c.id, teamId)) if (r.user_id && missing.includes(r.user_id)) out.set(r.user_id, r.id);
  }
  return out;
}

export async function tieView(svc: SupabaseClient, userId: string, fixtureId: string, now: number = Date.now()): Promise<TieView | null> {
  const t = await loadTie(svc, fixtureId);
  if (t.template.length === 0) return null;
  const { f, c, rules, games, size } = t;
  const who = await whoIs(svc, t, userId);
  const names = await namesOf(svc, games);
  const { data: ts } = await svc.from('teams').select('id,name').in('id', [f.home_team_id, f.away_team_id].filter((x): x is string => !!x));
  const tn = new Map(((ts ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name]));
  const roster = { home: who.admin || who.home ? await rosterOf(svc, c, f.home_team_id) : [], away: who.admin || who.away ? await rosterOf(svc, c, f.away_team_id) : [] };
  const see = { home: maySee(t, who, 'home', now), away: maySee(t, who, 'away', now) };
  const people = (g: GameRow, side: Side): Person[] => (see[side] ? picked(g, side).map((id) => ({ id, name: names.get(id) ?? 'Player' })) : []);
  const score = tieScore(games.map(result), rules);
  const lineup = (side: Side): TieSide => {
    const places = Array.from({ length: size }, (_, i): Person | null => {
      // Before anyone is swapped, every game of a place has the same player; the first one that isn't empty names it.
      for (const [n, g] of t.template.entries()) {
        const at = (g[side] ?? []).indexOf(i + 1);
        const id = at === -1 ? undefined : picked(games[n] ?? ({} as GameRow), side)[at];
        if (id) return { id, name: names.get(id) ?? 'Player' };
      }
      return null;
    });
    return { in: !!f.lineups?.[side], places: size && see[side] ? places : null };
  };
  const close = closesAt(t);
  const asked = moveAsked(f);
  return {
    fixtureId,
    homeName: tn.get(f.home_team_id ?? '') ?? 'Home',
    awayName: tn.get(f.away_team_id ?? '') ?? 'Away',
    games: games.map((g) => ({
      gameNo: g.game_no, label: g.label, game: g.game, players: g.players, raceTo: g.race_to ?? 1,
      home: people(g, 'home'), away: people(g, 'away'),
      homeScore: g.home_score, awayScore: g.away_score, winner: g.winner_side, status: g.status, forfeit: !!g.forfeit,
      notNeeded: score.complete && g.status === 'scheduled',
      decider: g.game_no > t.template.length,
    })),
    homeGames: score.home,
    awayGames: score.away,
    rules,
    size,
    lineups: { home: lineup('home'), away: lineup('away') },
    revealed: revealed(t, now),
    lineupsCloseAt: close === null ? null : new Date(close).toISOString(),
    needsDecider: f.status !== 'finished' && tieLevel(score, rules, f.stage === 'knockout'),
    canPick: { home: who.admin || who.home, away: who.admin || who.away },
    roster,
    canScore: who.admin || who.home || who.away,
    canCorrect: who.admin,
    finished: f.status === 'finished',
    knockout: f.stage === 'knockout',
    mine: who.home ? 'home' : who.away ? 'away' : null,
    startsAt: f.starts_at ?? null,
    early: tooEarly(f.starts_at, now),
    move: asked && (who.admin || who.home || who.away) ? { side: asked.side, startsAt: asked.startsAt, note: asked.note } : null,
    reported: f.status !== 'finished' && f.status !== 'disputed' && f.reported_side && f.reported_home != null && f.reported_away != null ? { side: f.reported_side, home: f.reported_home, away: f.reported_away } : null,
  };
}

// --- Line-ups ------------------------------------------------------------------------------------------------------------

/** Everything that has to hold before a side's players can change. */
async function forLineup(svc: SupabaseClient, userId: string, fixtureId: string, side: Side) {
  const t = await loadTie(svc, fixtureId);
  const who = await whoIs(svc, t, userId);
  if (!who.admin && !who[side]) throw new ActionError(403, 'Only that team\'s captain or the organiser can pick the players.');
  if (t.f.status === 'finished') throw new ActionError(409, 'This match is finished.');
  if (t.f.status === 'cancelled') throw new ActionError(409, 'This match was cancelled.');
  if (!teamOn(t.f, side)) throw new ActionError(409, 'Both teams are not known yet.');
  return { t, who };
}
function refuseLate(t: Tie, who: Who, now: number): void {
  const close = closesAt(t);
  if (!who.admin && close !== null && close <= now) throw new ActionError(409, 'Line-ups closed before the match. Ask the organiser to change yours.');
}
const squadColumn = (side: Side) => (side === 'home' ? 'home_squad' : 'away_squad');

/** Pick the players for one game: how a line-up is made when the organiser has not given the games places. */
export async function setTieLineup(svc: SupabaseClient, userId: string, raw: unknown, now: number = Date.now()) {
  const input = setTieLineupSchema.parse(raw);
  return change(async () => {
    const { t, who } = await forLineup(svc, userId, input.fixtureId, input.side);
    const g = t.games.find((x) => x.game_no === input.gameNo);
    if (!g) throw new ActionError(404, 'Game not found.');
    if (g.status === 'finished') throw new ActionError(409, 'That game is already played.');
    const extra = g.game_no > t.template.length;
    if (!extra && t.size) throw new ActionError(409, 'Hand in the whole line-up, or swap a player.');
    if (!extra && t.rules.hidden && !revealed(t, now)) throw new ActionError(409, 'Hand in the whole line-up at once. The other side sees it when both are in.');
    if (hasBegun(t.games) || t.rules.hidden) {
      if (!who.admin && !t.rules.subs && picked(g, input.side).length) throw new ActionError(409, 'Players can’t be swapped in this competition once the match is under way.');
    } else refuseLate(t, who, now);
    if (input.players.length > g.players) throw new ActionError(400, g.players === 1 ? 'That game is singles: pick one player.' : 'That game is doubles: pick two players.');
    if (new Set(input.players).size !== input.players.length) throw new ActionError(400, 'Pick two different players.');
    const places = await squadPlaces(svc, t, teamOn(t.f, input.side), input.players, userId, who.admin);
    await applyChange(svc, {
      checks: [{ table: 'fixture_games', id: g.id, version: g.version }],
      writes: [{ op: 'update', table: 'fixture_games', where: { id: g.id }, set: { [squadColumn(input.side)]: input.players.map((p) => places.get(p)!) }, expect: 1 }],
    });
    return { state: 'saved' };
  });
}

/** Hand in a whole line-up. Until the match starts it can be handed in again, unless both sides have now seen each other's. */
export async function submitLineup(svc: SupabaseClient, userId: string, raw: unknown, now: number = Date.now()) {
  const input = submitLineupSchema.parse(raw);
  const { side } = input;
  return change(async () => {
    const { t, who } = await forLineup(svc, userId, input.fixtureId, side);
    const { f, games, template, size, rules } = t;
    if (hasBegun(games)) throw new ActionError(409, 'The match has started. Swap a player instead.');
    refuseLate(t, who, now);
    if (rules.hidden && !who.admin && f.lineups?.home && f.lineups?.away) throw new ActionError(409, 'Both line-ups are in, so they are fixed. Swap a player instead.');
    const want = new Map<number, string[]>();
    if (input.places) {
      if (!size) throw new ActionError(400, 'Pick the players game by game.');
      if (input.places.length !== size) throw new ActionError(400, `This line-up has ${size} places.`);
      const chosen = input.places.filter((p): p is string => !!p);
      if (!chosen.length) throw new ActionError(400, 'Pick at least one player.');
      if (new Set(chosen).size !== chosen.length) throw new ActionError(400, 'Each player can only take one place.');
      template.forEach((g, i) => want.set(i + 1, (g[side] ?? []).map((p) => input.places![p - 1]).filter((p): p is string => !!p)));
    } else {
      if (size) throw new ActionError(400, 'Hand in one player for each place.');
      for (const x of input.games!) {
        const g = games.find((y) => y.game_no === x.gameNo);
        if (!g) throw new ActionError(404, 'Game not found.');
        if (x.players.length > g.players) throw new ActionError(400, `Game ${g.game_no} is for ${g.players} from each side.`);
        if (new Set(x.players).size !== x.players.length) throw new ActionError(400, `Game ${g.game_no} has the same player twice.`);
        want.set(x.gameNo, x.players);
      }
      if (![...want.values()].some((p) => p.length)) throw new ActionError(400, 'Pick at least one player.');
    }
    const places = await squadPlaces(svc, t, teamOn(f, side), [...want.values()].flat(), userId, who.admin);
    const first = !f.lineups?.[side];
    const lineups = { ...(f.lineups ?? {}), [side]: new Date(now).toISOString() };
    await moveGame(svc, { table: 'fixtures', id: f.id, actor: userId }, (row) => {
      if ((row.version ?? null) !== (f.version ?? null)) throw new StaleError();
      return {
        type: 'lineup',
        set: { lineups },
        checks: games.map((g): Check => ({ table: 'fixture_games', id: g.id, version: g.version })),
        writes: games.filter((g) => g.game_no <= template.length).map((g): Write => ({ op: 'update', table: 'fixture_games', where: { id: g.id }, set: { [squadColumn(side)]: (want.get(g.game_no) ?? []).map((p) => places.get(p)!) }, expect: 1 })),
        data: { side, first, both: !!lineups.home && !!lineups.away },
        result: 'saved',
      };
    });
    return { state: lineups.home && lineups.away ? 'both_in' : 'in' };
  });
}

/** One player comes in for another, in every game that has not started. */
export async function substitute(svc: SupabaseClient, userId: string, raw: unknown, now: number = Date.now()) {
  const input = substituteSchema.parse(raw);
  return change(async () => {
    const { t, who } = await forLineup(svc, userId, input.fixtureId, input.side);
    if (!t.rules.subs && !who.admin) throw new ActionError(409, 'Players can’t be swapped in this competition once the line-up is in.');
    if (t.rules.hidden && !revealed(t, now)) throw new ActionError(409, 'The other line-up is not in yet, so you can still hand yours in again.');
    if (!hasBegun(t.games) && !t.rules.hidden) refuseLate(t, who, now);
    const left = t.games.filter((g) => g.status === 'scheduled');
    const theirs = left.filter((g) => picked(g, input.side).includes(input.out));
    if (!theirs.length) throw new ActionError(409, 'That player has no games left in this match.');
    const comingIn = (await squadPlaces(svc, t, teamOn(t.f, input.side), [input.in], userId, who.admin)).get(input.in)!;
    if (left.some((g) => picked(g, input.side).includes(comingIn))) throw new ActionError(409, 'That player is already in the line-up.');
    await moveGame(svc, { table: 'fixtures', id: t.f.id, actor: userId }, () => ({
      type: 'substitute',
      set: {},
      checks: theirs.map((g): Check => ({ table: 'fixture_games', id: g.id, version: g.version })),
      writes: theirs.map((g): Write => ({ op: 'update', table: 'fixture_games', where: { id: g.id }, set: { [squadColumn(input.side)]: picked(g, input.side).map((p) => (p === input.out ? comingIn : p)) }, expect: 1 })),
      data: { side: input.side, games: theirs.length },
      result: 'saved',
    }));
    return { state: 'saved', games: theirs.length };
  });
}

follows('fixtures:lineup', [
  {
    // The other captain hears that it is their turn, or that both are in. Never who is in it.
    name: 'captains',
    run: async (svc, e) => {
      if (!e.data['first']) return;
      const f = await loadFixture(svc, e.entity_id);
      const side = e.data['side'] as Side;
      const c = await loadComp(svc, f.competition_id);
      const names = await fixtureNames(svc, f as never);
      const both = !!e.data['both'];
      const teams = [teamOn(f, other(side)), both ? teamOn(f, side) : null].filter((x): x is string => !!x);
      const people = (await leadersOf(svc, teams)).filter((u) => u !== e.actor_id);
      await notifyUsers(people, 'lineup_in', { competitionId: c.id, fixtureId: f.id, name: c.name, team: side === 'home' ? names.home : names.away, both });
    },
  },
]);

// --- Scores --------------------------------------------------------------------------------------------------------------

interface Entry {
  gameNo: number;
  homeScore: number;
  awayScore: number;
  forfeit?: boolean;
  frames?: TieFrame[];
}
interface Scorer {
  /** Who the result is credited to. */
  by: string;
  /** Only the organiser may change a game already played, or score before the line-ups are in. */
  organiser: boolean;
  /** A captain's word is not enough on its own: the last game reports the total for the other side to confirm. */
  side?: Side;
}

async function scorerFor(svc: SupabaseClient, userId: string, fixtureId: string): Promise<Scorer> {
  const f = await loadFixture(svc, fixtureId);
  const c = await loadComp(svc, f.competition_id);
  if (await isEventAdmin(svc, c, userId)) return { by: userId, organiser: true };
  if (await captainOf(svc, f.home_team_id, userId)) return { by: userId, organiser: false, side: 'home' };
  if (await captainOf(svc, f.away_team_id, userId)) return { by: userId, organiser: false, side: 'away' };
  throw new ActionError(403, 'Only a captain or the organiser can enter a game result.');
}

export async function recordTieGame(svc: SupabaseClient, userId: string, raw: unknown) {
  const { fixtureId, ...game } = recordTieGameSchema.parse(raw);
  return applyGames(svc, fixtureId, [game], await scorerFor(svc, userId, fixtureId));
}

/** The whole sheet at once, for a match played on paper. */
export async function recordTieSheet(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = recordTieSheetSchema.parse(raw);
  if (new Set(input.games.map((g) => g.gameNo)).size !== input.games.length) throw new ActionError(400, 'A game is on the sheet twice.');
  return applyGames(svc, input.fixtureId, [...input.games].sort((a, b) => a.gameNo - b.gameNo), await scorerFor(svc, userId, input.fixtureId));
}

async function scorable(svc: SupabaseClient, fixtureId: string, w: Scorer): Promise<Tie> {
  const t = await loadTie(svc, fixtureId);
  if (t.f.status === 'cancelled') throw new ActionError(409, 'This match was cancelled.');
  if (!t.f.home_team_id || !t.f.away_team_id) throw new ActionError(409, 'Both teams are not known yet.');
  if (t.f.status === 'finished' && !w.organiser) throw new ActionError(409, 'This match is finished. Ask the organiser to correct it.');
  // Said at the first frame, not when the last one is confirmed.
  if (t.f.status !== 'finished' && tooEarly(t.f.starts_at)) throw new ActionError(409, TOO_EARLY);
  if (!w.organiser && !revealed(t, Date.now())) throw new ActionError(409, 'Both line-ups have to be in before the first game.');
  return t;
}

/**
 * Enter one or more games. The last one also records the match, in the same change, so a match is never left finished in
 * its games but open in the table.
 */
async function applyGames(svc: SupabaseClient, fixtureId: string, entries: Entry[], w: Scorer) {
  return change(async () => {
    const t = await scorable(svc, fixtureId, w);
    const { f, rules } = t;
    let games = t.games;
    const writes: Write[] = [];
    const at = new Date().toISOString();
    for (const x of entries) {
      const g = games.find((y) => y.game_no === x.gameNo);
      if (!g) throw new ActionError(404, 'Game not found.');
      const same = g.status === 'finished' && g.home_score === x.homeScore && g.away_score === x.awayScore && !!g.forfeit === !!x.forfeit;
      if (g.status === 'finished' && !w.organiser && !same) throw new ActionError(409, `That game is in as ${g.home_score}-${g.away_score}. Ask the organiser to correct it.`);
      if (same && entries.length > 1) continue;
      const rest = games.filter((y) => y.id !== g.id).map(result);
      const many = entries.length > 1 ? `Game ${g.game_no}: ` : '';
      if (g.status !== 'finished' && alreadyWon(rest, rules)) throw new ActionError(409, `${many}the match was already won.`);
      const out = settleTieGame(rest, { homeScore: x.homeScore, awayScore: x.awayScore, raceTo: g.race_to ?? 1 }, rules);
      if (!out.ok) throw new ActionError(400, `${many}${out.reason}`);
      // A typed score replaces the taps, unless it is what they already add up to.
      const taps = x.frames ?? (g.home_score === x.homeScore && g.away_score === x.awayScore ? (g.frames ?? []) : []);
      const set = { home_score: x.homeScore, away_score: x.awayScore, winner_side: out.winner, status: 'finished' as const, frames: taps, forfeit: !!x.forfeit, scored_at: at };
      writes.push({ op: 'update', table: 'fixture_games', where: { id: g.id }, set, expect: 1 });
      games = games.map((y) => (y.id === g.id ? { ...y, ...set } : y));
    }
    const score = tieScore(games.map(result), rules);
    const now = { home: score.home, away: score.away };
    if (!writes.length) return { state: 'game_saved', ...now };
    // Every game of the match as it was read, so two scorers entering the last two games can't both think there is one to go.
    const checks: Check[] = t.games.map((x) => ({ table: 'fixture_games', id: x.id, version: x.version }));
    const level = tieLevel(score, rules, f.stage === 'knockout');
    if (!score.complete || level) {
      // A corrected game can leave a finished match level or unfinished: its result comes back out until it is settled.
      if (f.status === 'finished') await reopenFixture(svc, w.by, f.id, { writes, checks });
      else {
        await moveGame(svc, { table: 'fixtures', id: f.id, actor: w.by }, (row) => ({
          type: 'tie_game',
          // A total one captain reported no longer stands once a game under it has changed.
          set: { ...(row['started_at'] ? {} : { started_at: at }), ...(row['reported_side'] ? NO_REPORT : {}) },
          checks,
          writes,
          data: { games: entries.map((x) => x.gameNo), ...now },
          result: 'saved',
        }));
      }
      return level ? { state: 'level', ...now, note: 'The match is level. Add a deciding game or settle it, then record the result.' } : { state: 'game_saved', ...now };
    }
    if (w.side && f.status !== 'finished') {
      const out = await reportTie(svc, f.id, w.by, w.side, now, writes, checks);
      if (out !== 'agreed') return { state: out, ...now, note: out === 'disputed' ? 'This does not match the score the other captain reported. The organiser decides now.' : 'All games are in. The other captain now confirms the result.' };
    }
    const saved = await recordFixture(svc, w.by, f.id, { ...now, source: 'manual', endBoard: true, ...(w.organiser ? { replace: true } : {}), writes, checks });
    // The same total as before (a corrected game that changes nothing overall): only the game itself is saved.
    if (!saved.changed) await applyChange(svc, { checks, writes });
    return { state: 'finished', ...now };
  });
}

const NO_REPORT: Json = { reported_by: null, reported_side: null, reported_home: null, reported_away: null, reported_winner: null, reported_at: null };

/**
 * The match total as one captain's report, saved with the last game. When the other captain has already reported the same
 * total it is agreed, and nothing is written here: the caller records the result and the games together.
 */
async function reportTie(svc: SupabaseClient, fixtureId: string, userId: string, side: Side, score: { home: number; away: number }, writes: Write[], checks: Check[]) {
  const out = await moveGame<'awaiting_confirmation' | 'disputed' | 'agreed'>(svc, { table: 'fixtures', id: fixtureId, actor: userId }, (g) => {
    const r = g as unknown as { status: string; reported_side?: string | null; reported_home?: number | null; reported_away?: number | null };
    // Already in dispute: the games are kept, and the organiser still decides.
    if (r.status === 'disputed') return { type: 'tie_game', set: {}, checks, writes, data: { side, ...score }, result: 'disputed' as const };
    const theirs = r.reported_side && r.reported_side !== side && r.reported_home != null && r.reported_away != null;
    if (theirs && r.reported_home === score.home && r.reported_away === score.away) return { type: 'agree', set: {}, data: { ...score, side }, result: 'agreed' as const };
    if (theirs) return { type: 'dispute', set: { status: 'disputed' }, checks, writes, data: { ...score, side, theirHome: r.reported_home, theirAway: r.reported_away }, result: 'disputed' as const };
    return {
      type: 'report',
      set: { reported_by: userId, reported_side: side, reported_home: score.home, reported_away: score.away, reported_winner: null, reported_at: new Date().toISOString() },
      checks,
      writes,
      data: { ...score, side },
      result: 'awaiting_confirmation' as const,
    };
  });
  return out.result!;
}

/** One frame won, tapped as it happens. The frame that wins the game settles it, and the one that wins the match ends it. */
async function applyFrame(svc: SupabaseClient, input: z.infer<typeof tieFrameSchema>, w: Scorer) {
  const step = await change(async () => {
    const t = await scorable(svc, input.fixtureId, w);
    if (t.f.status === 'finished') throw new ActionError(409, 'This match is finished.');
    const g = t.games.find((x) => x.game_no === input.gameNo);
    if (!g) throw new ActionError(404, 'Game not found.');
    if (g.status === 'finished' || g.home_score !== input.seen.home || g.away_score !== input.seen.away) {
      throw new ActionError(409, `Someone else has scored since. This game is ${g.home_score}-${g.away_score} now.`);
    }
    const homeScore = g.home_score + (input.side === 'home' ? 1 : 0);
    const awayScore = g.away_score + (input.side === 'away' ? 1 : 0);
    const frames: TieFrame[] = [...(g.frames ?? []), { side: input.side, ...(input.runout ? { runout: true } : {}) }];
    const rest = t.games.filter((x) => x.id !== g.id).map(result);
    if (alreadyWon(rest, t.rules)) throw new ActionError(409, 'The match was already won.');
    if (settleTieGame(rest, { homeScore, awayScore, raceTo: g.race_to ?? 1 }, t.rules).ok) return { entry: { gameNo: g.game_no, homeScore, awayScore, frames } };
    const at = new Date().toISOString();
    await moveGame(svc, { table: 'fixtures', id: t.f.id, actor: w.by }, (row) => ({
      type: 'tie_frame',
      set: row['started_at'] ? {} : { started_at: at },
      checks: [{ table: 'fixture_games', id: g.id, version: g.version }],
      writes: [{ op: 'update', table: 'fixture_games', where: { id: g.id }, set: { home_score: homeScore, away_score: awayScore, status: 'live', frames, scored_at: at }, expect: 1 }],
      data: { gameNo: g.game_no, home: homeScore, away: awayScore },
      result: 'saved',
    }));
    return { entry: null };
  });
  return step.entry ? applyGames(svc, input.fixtureId, [step.entry], w) : { state: 'frame_saved' };
}

export async function recordTieFrame(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = tieFrameSchema.parse(raw);
  return applyFrame(svc, input, await scorerFor(svc, userId, input.fixtureId));
}

/** Take back the last thing scored in this match: one frame if it was tapped, the whole game if it was typed. */
async function applyUndo(svc: SupabaseClient, fixtureId: string, w: Scorer) {
  return change(async () => {
    const t = await scorable(svc, fixtureId, w);
    if (t.f.status === 'finished') throw new ActionError(409, 'This match is finished. Correct the game instead.');
    if (t.f.reported_side && w.side && t.f.reported_side !== w.side) throw new ActionError(409, 'The other captain has sent in the result. Confirm it, or say it is wrong.');
    const g = t.games.filter((x) => x.status === 'live' || x.status === 'finished').sort((a, b) => (b.scored_at ?? '').localeCompare(a.scored_at ?? '') || b.game_no - a.game_no)[0];
    if (!g) throw new ActionError(409, 'Nothing has been scored yet.');
    const frames = (g.frames ?? []).slice(0, -1);
    const home = frames.filter((x) => x.side === 'home').length;
    const away = frames.length - home;
    await moveGame(svc, { table: 'fixtures', id: t.f.id, actor: w.by }, (row) => ({
      type: 'tie_undo',
      set: row['reported_side'] ? NO_REPORT : {},
      checks: [{ table: 'fixture_games', id: g.id, version: g.version }],
      writes: [{ op: 'update', table: 'fixture_games', where: { id: g.id }, set: { home_score: home, away_score: away, winner_side: null, forfeit: false, frames, status: frames.length ? 'live' : 'scheduled' }, expect: 1 }],
      data: { gameNo: g.game_no, home, away },
      result: 'saved',
    }));
    return { state: 'undone', gameNo: g.game_no };
  });
}
export async function undoTie(svc: SupabaseClient, userId: string, raw: unknown) {
  const { fixtureId } = tieUndoSchema.parse(raw);
  return applyUndo(svc, fixtureId, await scorerFor(svc, userId, fixtureId));
}

/** Every game is in and nobody has won: one more settles it. */
export async function addDecider(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = addDeciderSchema.parse(raw);
  const w = await scorerFor(svc, userId, input.fixtureId);
  return change(async () => {
    const t = await scorable(svc, input.fixtureId, w);
    if (t.f.status === 'finished') throw new ActionError(409, 'This match is finished.');
    if (!tieLevel(tieScore(t.games.map(result), t.rules), t.rules, t.f.stage === 'knockout')) throw new ActionError(409, 'This match does not need a deciding game.');
    const no = Math.max(...t.games.map((g) => g.game_no)) + 1;
    await moveGame(svc, { table: 'fixtures', id: t.f.id, actor: userId }, () => ({
      type: 'tie_decider',
      set: {},
      checks: t.games.map((g): Check => ({ table: 'fixture_games', id: g.id, version: g.version })),
      writes: [{ op: 'insert', table: 'fixture_games', row: { fixture_id: t.f.id, game_no: no, label: 'Decider', game: null, race_to: input.raceTo, players: 1, status: 'scheduled' } }],
      data: { gameNo: no },
      result: 'saved',
    }));
    return { state: 'saved', gameNo: no };
  });
}

// --- At the table --------------------------------------------------------------------------------------------------------

/** What a court-code holder sees for a team match on their court: the games and their scores, no rosters. */
export async function tieForCourt(svc: SupabaseClient, fixtureId: string): Promise<TieView | null> {
  const v = await tieView(svc, '00000000-0000-0000-0000-000000000000', fixtureId);
  return v ? { ...v, roster: { home: [], away: [] }, canPick: { home: false, away: false }, canScore: true, canCorrect: false, move: null } : null;
}

/** Scoring with a court code is credited to the organiser, like the rest of court scoring. */
async function courtScorer(svc: SupabaseClient, fixtureId: string): Promise<Scorer> {
  const f = await loadFixture(svc, fixtureId);
  return { by: (await loadComp(svc, f.competition_id)).organiser_id, organiser: false };
}
export async function recordTieGameForCourt(svc: SupabaseClient, fixtureId: string, raw: unknown) {
  const { fixtureId: _, ...game } = recordTieGameSchema.parse({ ...(raw as object), fixtureId });
  return applyGames(svc, fixtureId, [game], await courtScorer(svc, fixtureId));
}
export async function recordTieFrameForCourt(svc: SupabaseClient, fixtureId: string, raw: unknown) {
  return applyFrame(svc, tieFrameSchema.parse({ ...(raw as object), fixtureId }), await courtScorer(svc, fixtureId));
}
export async function undoTieForCourt(svc: SupabaseClient, fixtureId: string) {
  return applyUndo(svc, fixtureId, await courtScorer(svc, fixtureId));
}
export async function addDeciderForCourt(svc: SupabaseClient, fixtureId: string, raw: unknown) {
  return addDecider(svc, (await courtScorer(svc, fixtureId)).by, { ...(raw as object), fixtureId });
}

/** The running score of matches being played, for the TV. */
export async function runningTies(svc: SupabaseClient, fixtureIds: string[], rules: unknown): Promise<Map<string, { home: number; away: number }>> {
  const out = new Map<string, { home: number; away: number }>();
  if (!fixtureIds.length) return out;
  const rows = await allRows<GameRow>((a, b) => svc.from('fixture_games').select('id,fixture_id,game_no,home_score,away_score,winner_side,status').in('fixture_id', fixtureIds).order('id').range(a, b));
  for (const id of fixtureIds) {
    const mine = rows.filter((g) => g.fixture_id === id);
    if (hasBegun(mine)) out.set(id, tieScore(mine.map(result), tieRulesOf(rules)));
  }
  return out;
}

// --- The player table ----------------------------------------------------------------------------------------------------

export type PlayerRow = PlayerLine & { name: string; team: string; teamId: string; userId: string | null };

/** Every player's record in a competition. Shown when the organiser asks for it; never for under-18s. */
export async function tiePlayers(svc: SupabaseClient, userId: string | null, competitionId: string): Promise<{ players: PlayerRow[]; shown: boolean }> {
  const c = await loadComp(svc, competitionId);
  const rules = tieRulesOf(c.tie_rules);
  const admin = !!userId && (await isEventAdmin(svc, c, userId));
  if (!admin && !rules.showPlayers) return { players: [], shown: false };
  if (!admin && c.visibility === 'private') {
    const { data } = await svc.from('competition_entries').select('team_id,status').eq('competition_id', c.id);
    const teams = ((data ?? []) as { team_id: string; status: string }[]).filter((e) => e.status === 'approved').map((e) => e.team_id);
    if (!userId || !(await membersOfTeams(svc, teams)).includes(userId)) throw new ActionError(404, 'This competition is not public.');
  }
  const own = (c.rules ?? {}) as { bornOnOrAfter?: string; grades?: unknown[] };
  if (c.category === 'school' || isYouthLabel(c.name, c.division_name) || own.bornOnOrAfter || own.grades?.length) return { players: [], shown: false };
  const { data: fs } = await svc.from('fixtures').select('id').eq('competition_id', c.id);
  const ids = ((fs ?? []) as { id: string }[]).map((f) => f.id);
  const games: GameRow[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    games.push(...(await allRows<GameRow>((a, b) => svc.from('fixture_games').select('*').in('fixture_id', ids.slice(i, i + 100)).eq('status', 'finished').order('id').range(a, b))));
  }
  const table = playerTable(games.map((g) => ({ home: g.home_squad ?? [], away: g.away_squad ?? [], homeScore: g.home_score, awayScore: g.away_score, winner: g.winner_side, status: g.status, forfeit: !!g.forfeit, frames: g.frames ?? [] })));
  if (!table.length) return { players: [], shown: true };
  const squad = await allRows<SquadRow>((a, b) => svc.from('competition_squads').select('*').eq('competition_id', c.id).order('id').range(a, b));
  const byId = new Map(squad.map((r) => [r.id, r]));
  const accounts = [...new Set(squad.map((r) => r.user_id).filter((x): x is string => !!x))];
  const { data: ps } = accounts.length ? await svc.from('profiles').select('id,account_kind,birth_date,birth_year').in('id', accounts) : { data: [] };
  const minors = new Set(((ps ?? []) as { id: string }[]).filter((p) => isMinorProfile(p as never, new Date())).map((p) => p.id));
  const { data: ts } = await svc.from('teams').select('id,name').in('id', [...new Set(squad.map((r) => r.team_id))]);
  const team = new Map(((ts ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name]));
  return {
    shown: true,
    players: table.flatMap((r) => {
      const who = byId.get(r.id);
      return who && !(who.user_id && minors.has(who.user_id)) ? [{ ...r, name: who.player_name, team: team.get(who.team_id) ?? 'Team', teamId: who.team_id, userId: who.user_id }] : [];
    }),
  };
}

// --- Moving a match by agreement -----------------------------------------------------------------------------------------

const moveAsked = (f: { move_request?: unknown }): MoveRequest | null => {
  const r = moveRequestSchema.safeParse(f.move_request);
  return r.success ? r.data : null;
};

/** A captain asks for a new date. Nothing moves until the other side says yes. */
export async function proposeMove(svc: SupabaseClient, userId: string, raw: unknown, now: number = Date.now()) {
  const input = proposeMoveSchema.parse(raw);
  const f = await loadFixture(svc, input.fixtureId);
  const c = await loadComp(svc, f.competition_id);
  const side: Side | null = (await captainOf(svc, f.home_team_id, userId)) ? 'home' : (await captainOf(svc, f.away_team_id, userId)) ? 'away' : null;
  if (!side) throw new ActionError(403, 'Only a captain can ask to move a match.');
  if (!tieRulesOf(c.tie_rules).moves) throw new ActionError(409, 'The organiser sets the dates in this competition. Ask them to move it.');
  if (new Date(input.startsAt).getTime() <= now) throw new ActionError(400, 'Pick a time that has not passed.');
  const them = teamOn(f, other(side));
  if (!them) throw new ActionError(409, 'Both teams are not known yet.');
  if (!(await leadersOf(svc, [them])).length) throw new ActionError(409, 'Nobody runs the other team on Chabuka yet. Ask the organiser to move the match.');
  await moveGame(svc, { table: 'fixtures', id: f.id, actor: userId }, (g) => {
    if (g.status !== 'scheduled' && g.status !== 'postponed') throw new ActionError(409, 'This match can’t be moved any more.');
    if (g['started_at'] || g['reported_side']) throw new ActionError(409, 'This match has already been played.');
    const request: MoveRequest = { side, by: userId, startsAt: new Date(input.startsAt).toISOString(), note: input.note || null, at: new Date(now).toISOString() };
    return { type: 'move_asked', set: { move_request: request }, data: { side, startsAt: request.startsAt }, result: 'asked' };
  });
  return { state: 'asked' };
}

/** The other captain (or the organiser) answers. The captain who asked can take it back. */
export async function answerMove(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = answerMoveSchema.parse(raw);
  const f = await loadFixture(svc, input.fixtureId);
  const c = await loadComp(svc, f.competition_id);
  const ask = moveAsked(f);
  if (!ask) throw new ActionError(409, 'Nobody is asking to move this match now.');
  const [admin, theirs, mine] = await Promise.all([isEventAdmin(svc, c, userId), captainOf(svc, teamOn(f, other(ask.side)), userId), captainOf(svc, teamOn(f, ask.side), userId)]);
  if (!admin && !theirs && !(mine && !input.accept)) throw new ActionError(403, 'The other captain or the organiser answers this.');
  if (input.accept) {
    if (new Date(ask.startsAt).getTime() <= Date.now()) throw new ActionError(409, 'That time has passed. Ask for a new one.');
    await changeFixture(svc, userId, { fixtureId: f.id, startsAt: ask.startsAt }, { answering: ask.at });
    return { state: 'moved', startsAt: ask.startsAt };
  }
  await moveGame(svc, { table: 'fixtures', id: f.id, actor: userId }, (g) => {
    if (moveAsked(g as { move_request?: unknown })?.at !== ask.at) throw new ActionError(409, 'The request has changed. Look again.');
    return { type: 'move_declined', set: { move_request: null }, data: { side: ask.side, startsAt: ask.startsAt, withdrawn: mine && !theirs && !admin }, result: 'declined' };
  });
  return { state: 'declined' };
}

follows(['fixtures:move_asked', 'fixtures:move_declined'], [
  {
    name: 'captains',
    run: async (svc, e) => {
      if (e.data['withdrawn']) return;
      const f = await loadFixture(svc, e.entity_id);
      const c = await loadComp(svc, f.competition_id);
      const side = e.data['side'] as Side;
      const asked = e.type === 'move_asked';
      const names = await fixtureNames(svc, f as never);
      const people = (await leadersOf(svc, [teamOn(f, asked ? other(side) : side)].filter((x): x is string => !!x))).filter((u) => u !== e.actor_id);
      await notifyUsers(people, asked ? 'move_asked' : 'move_declined', { competitionId: c.id, fixtureId: f.id, name: c.name, home: names.home, away: names.away, startsAt: e.data['startsAt'] });
    },
  },
]);
follows('fixtures:move', [
  {
    // Two captains agreed a date: whoever runs the competition hears about it.
    name: 'organisers',
    run: async (svc, e) => {
      if (!e.data['agreed']) return;
      const f = await loadFixture(svc, e.entity_id);
      const c = await loadComp(svc, f.competition_id);
      const names = await fixtureNames(svc, f as never);
      await notifyUsers((await organisersOf(svc, await loadCompetitionV2(svc, c.id))).filter((u) => u !== e.actor_id), 'move_agreed', { competitionId: c.id, fixtureId: f.id, name: c.name, home: names.home, away: names.away, startsAt: e.data['startsAt'] });
    },
  },
]);
