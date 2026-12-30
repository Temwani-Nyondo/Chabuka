import { z } from 'zod';
import { poolWinner } from './pool.js';

// Team fixtures made of individual games: a pool tie of an 8-ball race to 7, a 9-ball race to 9 and a doubles game, or a
// tennis tie of two singles and a doubles. The organiser sets the template once; captains pick who plays each game; the
// tie's score is the games won.

const uuid = z.string().uuid();

/** The most games one team match can hold. */
export const MAX_TIE_GAMES = 60;
const gameNo = z.number().int().min(1).max(MAX_TIE_GAMES + 9);
const position = z.number().int().min(1).max(20);

export const tieGameSchema = z.object({
  label: z.string().trim().min(1).max(40),
  /** A pool game type or a note such as "singles". Free text, shown as is. */
  game: z.string().trim().max(30).optional(),
  players: z.union([z.literal(1), z.literal(2)]).default(1),
  /** First to this many frames, games or sets wins the game. */
  raceTo: z.number().int().min(1).max(25),
  /** Which places in each side's line-up play it. Set for all games or none: with places, a captain names the team once. */
  home: z.array(position).min(1).max(2).optional(),
  away: z.array(position).min(1).max(2).optional(),
});
export type TieGame = z.infer<typeof tieGameSchema>;

/** How a match made of games is won, and how the line-ups work. Everything is as it always was until the organiser says otherwise. */
export const tieRulesSchema = z.object({
  /** What the match score adds up: games won, or every frame in them. */
  count: z.enum(['games', 'frames']).default('games'),
  /** First side to this total wins, and the match stops there. Empty: every game is played. */
  target: z.number().int().min(1).max(500).nullable().default(null),
  /** May a match end level? If not, a deciding game is added. */
  draws: z.boolean().default(true),
  /** Neither captain sees the other's line-up until both are in. */
  hidden: z.boolean().default(false),
  /** Captains can change their line-up until this many hours before the start. Empty: until the match begins. */
  lineupHours: z.number().int().min(0).max(168).nullable().default(null),
  /** May a player be swapped for another once the match is under way? */
  subs: z.boolean().default(true),
  /** Captains may agree a new date between themselves. */
  moves: z.boolean().default(false),
  /** Show each player's record on the competition's page. */
  showPlayers: z.boolean().default(false),
  /** Singles games of a named pool game also move both players' ratings, once the match result is final. */
  rated: z.boolean().default(false),
});
export type TieRules = z.infer<typeof tieRulesSchema>;
export const DEFAULT_TIE_RULES: TieRules = tieRulesSchema.parse({});
export const tieRulesOf = (raw: unknown): TieRules => {
  const r = tieRulesSchema.safeParse(raw ?? {});
  return r.success ? r.data : DEFAULT_TIE_RULES;
};

/** Is a match in this competition made of individual games? */
export const madeOfGames = (c: { ties?: unknown }): boolean => Array.isArray(c.ties) && c.ties.length > 0;

/** What a match score adds up in this competition: games when each is longer than one frame and only the winner counts. */
export const scoreUnit = (c: { ties?: unknown; tie_rules?: unknown }, unit: string): string =>
  madeOfGames(c) && tieRulesOf(c.tie_rules).count === 'games' && (c.ties as { raceTo?: number }[]).some((g) => (g.raceTo ?? 1) > 1) ? 'games' : unit;

/** How many places a side's line-up has: 0 when captains pick game by game. */
export const lineupSize = (games: readonly Pick<TieGame, 'home' | 'away'>[]): number => Math.max(0, ...games.flatMap((g) => [...(g.home ?? []), ...(g.away ?? [])]));

/** What is wrong with a set of games, in a sentence, or null. */
export function tieProblem(games: readonly TieGame[], rules: TieRules): string | null {
  const placed = games.filter((g) => g.home || g.away);
  if (placed.length && placed.length !== games.length) return 'Give every game its places, or none of them.';
  for (const [i, g] of placed.entries()) {
    if (g.home?.length !== g.players || g.away?.length !== g.players) return `Game ${i + 1} needs ${g.players} from each side.`;
    if (new Set(g.home).size !== g.players || new Set(g.away).size !== g.players) return `Game ${i + 1} has the same place twice.`;
  }
  if (rules.target) {
    const most = rules.count === 'games' ? games.length : games.reduce((n, g) => n + g.raceTo, 0);
    if (rules.target > most) return `Nobody could reach ${rules.target}: these games only add up to ${most}.`;
  }
  return null;
}

/**
 * Everyone plays everyone: in round 1 place 1 meets place 1, 2 meets 2; in round 2 the away side moves along by one, and
 * so on. With more rounds than players it starts again.
 */
export function rotation(o: { size: number; rounds: number; raceTo: number; game?: string }): TieGame[] {
  const out: TieGame[] = [];
  for (let r = 0; r < o.rounds; r += 1) {
    for (let i = 0; i < o.size; i += 1) {
      const away = ((i + r) % o.size) + 1;
      out.push({ label: `Round ${r + 1}`, ...(o.game ? { game: o.game } : {}), players: 1, raceTo: o.raceTo, home: [i + 1], away: [away] });
    }
  }
  return out;
}

export const setTieTemplateSchema = z.object({
  competitionId: uuid,
  games: z.array(tieGameSchema).min(1).max(MAX_TIE_GAMES).nullable(),
  rules: tieRulesSchema.optional(),
  /** Every division of this season, not only this one. */
  everyDivision: z.boolean().default(false),
});
const side = z.enum(['home', 'away']);
/** Players are squad places. Someone in the team who isn't registered yet is given by their account, and registered. */
export const setTieLineupSchema = z.object({ fixtureId: uuid, gameNo, side, players: z.array(uuid).max(2) });
/** A whole line-up at once: one player for each place (empty when the side is short), or players game by game. */
export const submitLineupSchema = z
  .object({ fixtureId: uuid, side, places: z.array(uuid.nullable()).max(20).optional(), games: z.array(z.object({ gameNo, players: z.array(uuid).max(2) })).max(MAX_TIE_GAMES).optional() })
  .refine((v) => !!v.places !== !!v.games, 'Send the line-up as places or as games.');
export const substituteSchema = z.object({ fixtureId: uuid, side, out: uuid, in: uuid });
const frames = z.number().int().min(0).max(25);
const gameScore = z.object({
  gameNo,
  homeScore: frames,
  awayScore: frames,
  /** Nobody played it: the side with the score gets the game, and no player's record changes. */
  forfeit: z.boolean().optional(),
});
export const recordTieGameSchema = gameScore.extend({ fixtureId: uuid });
export const recordTieSheetSchema = z.object({ fixtureId: uuid, games: z.array(gameScore).min(1).max(MAX_TIE_GAMES) });
export const tieFrameSchema = z.object({
  fixtureId: uuid,
  gameNo,
  /** Who won the frame. */
  side,
  runout: z.boolean().optional(),
  /** The score on the screen when it was tapped, so two phones can't count one frame twice. */
  seen: z.object({ home: frames, away: frames }),
});
export const tieUndoSchema = z.object({ fixtureId: uuid });
export const addDeciderSchema = z.object({ fixtureId: uuid, raceTo: z.number().int().min(1).max(25).default(1) });
export type TieFrame = { side: 'home' | 'away'; runout?: boolean };

export interface TieGameView {
  gameNo: number;
  label: string;
  game: string | null;
  players: 1 | 2;
  raceTo: number;
  home: { id: string; name: string }[];
  away: { id: string; name: string }[];
  homeScore: number;
  awayScore: number;
  winner: 'home' | 'away' | null;
  status: 'scheduled' | 'live' | 'finished' | 'cancelled';
  /** Given to one side without being played. */
  forfeit?: boolean;
  /** The match was already won, so this one isn't played. */
  notNeeded?: boolean;
  /** A deciding game, added because the match was level. */
  decider?: boolean;
}

export interface TieSide {
  /** Has this side's line-up been handed in? */
  in: boolean;
  /** Only for whoever may see it: the players place by place. */
  places: ({ id: string; name: string } | null)[] | null;
}

export interface TieView {
  fixtureId: string;
  homeName: string;
  awayName: string;
  games: TieGameView[];
  /** The match score so far, in games or frames, whichever the match counts. */
  homeGames: number;
  awayGames: number;
  rules: TieRules;
  /** Places in each line-up; 0 when players are picked game by game. */
  size: number;
  lineups: { home: TieSide; away: TieSide };
  /** False while the line-ups are being kept from the other side. */
  revealed: boolean;
  /** Captains can change their line-up until then. */
  lineupsCloseAt: string | null;
  /** Every game is in and nobody has won: it needs a deciding game. */
  needsDecider: boolean;
  /** Who may pick players: the captain of each side (or the organiser, for both). */
  canPick: { home: boolean; away: boolean };
  /** Who can be picked, for the sides this person may pick for. */
  roster: { home: { id: string; name: string }[]; away: { id: string; name: string }[] };
  canScore: boolean;
  /** The organiser may change a game that is already in. */
  canCorrect?: boolean;
  finished: boolean;
  /** Somebody has to go through, so it can't end level. */
  knockout: boolean;
  /** The side this person captains, if any. */
  mine: 'home' | 'away' | null;
  startsAt: string | null;
  /** The match is not until later, so it can't be scored yet. */
  early: boolean;
  /** A new date one captain has asked the other for. */
  move: { side: 'home' | 'away'; startsAt: string; note: string | null } | null;
  /** The total one captain sent in, waiting for the other to agree. */
  reported: { side: 'home' | 'away'; home: number; away: number } | null;
}

/** The winner of one game from its frames, or null when it is not decided (one side must reach exactly raceTo). */
export function tieGameWinner(homeScore: number, awayScore: number, raceTo: number): 'home' | 'away' | null {
  const w = poolWinner(homeScore, awayScore, raceTo);
  return w === 'a' ? 'home' : w === 'b' ? 'away' : null;
}

export interface TieGameResult {
  gameNo?: number;
  homeScore: number;
  awayScore: number;
  winner: 'home' | 'away' | null;
  status: string;
}

/** The match score and whether it is over: every game settled, or one side at the total that wins it. */
export function tieScore(games: readonly TieGameResult[], rules: TieRules = DEFAULT_TIE_RULES): { home: number; away: number; complete: boolean } {
  const live = games.filter((g) => g.status !== 'cancelled');
  const add = (of: 'home' | 'away') =>
    rules.count === 'frames' ? live.reduce((n, g) => n + (of === 'home' ? g.homeScore : g.awayScore), 0) : live.filter((g) => g.winner === of).length;
  const home = add('home');
  const away = add('away');
  const reached = rules.target !== null && (home >= rules.target || away >= rules.target);
  return { home, away, complete: reached || (live.length > 0 && live.every((g) => g.status === 'finished')) };
}

/** Match settled as a level score that has to be broken. */
export const tieLevel = (score: { home: number; away: number; complete: boolean }, rules: TieRules, knockout: boolean): boolean => score.complete && score.home === score.away && (knockout || !rules.draws);

/**
 * Settles one game's score inside its match. When frames are counted towards a total, the frame that reaches the total
 * ends the match, so that game may stop short of its own race.
 */
export function settleTieGame(
  others: readonly TieGameResult[],
  g: { homeScore: number; awayScore: number; raceTo: number },
  rules: TieRules,
): { ok: true; winner: 'home' | 'away' | null } | { ok: false; reason: string } {
  const { homeScore, awayScore, raceTo } = g;
  const race = `It's a race to ${raceTo}: one side must have exactly ${raceTo} and the other fewer.`;
  const winner = tieGameWinner(homeScore, awayScore, raceTo);
  const t = rules.target;
  if (t === null) return winner ? { ok: true, winner } : { ok: false, reason: race };
  const before = tieScore(others, rules);
  const byFrames = rules.count === 'frames';
  const home = before.home + (byFrames ? homeScore : winner === 'home' ? 1 : 0);
  const away = before.away + (byFrames ? awayScore : winner === 'away' ? 1 : 0);
  if (home > t || away > t || (home === t && away === t)) return { ok: false, reason: `The match ends when one side reaches ${t}. This score goes past that.` };
  if (winner) return { ok: true, winner };
  if (byFrames && (home === t || away === t) && homeScore <= raceTo && awayScore <= raceTo && homeScore + awayScore > 0 && !(homeScore === raceTo && awayScore === raceTo)) {
    return { ok: true, winner: homeScore > awayScore ? 'home' : awayScore > homeScore ? 'away' : null };
  }
  return { ok: false, reason: race };
}

/** One player's record across the games of a competition. */
export interface PlayerLine {
  id: string;
  played: number;
  won: number;
  lost: number;
  framesFor: number;
  framesAgainst: number;
  runouts: number;
  /** Games won out of a hundred played. */
  rate: number;
}

/** Everyone's record from finished games: most wins first, then win rate, then frames. Forfeits count for nobody. */
export function playerTable(
  games: readonly { home: readonly string[]; away: readonly string[]; homeScore: number; awayScore: number; winner: 'home' | 'away' | null; status: string; forfeit?: boolean; frames?: readonly TieFrame[] }[],
): PlayerLine[] {
  const rows = new Map<string, PlayerLine>();
  for (const g of games) {
    if (g.status !== 'finished' || g.forfeit) continue;
    for (const s of ['home', 'away'] as const) {
      for (const id of g[s]) {
        const r = rows.get(id) ?? { id, played: 0, won: 0, lost: 0, framesFor: 0, framesAgainst: 0, runouts: 0, rate: 0 };
        r.played += 1;
        if (g.winner === s) r.won += 1;
        else if (g.winner) r.lost += 1;
        r.framesFor += s === 'home' ? g.homeScore : g.awayScore;
        r.framesAgainst += s === 'home' ? g.awayScore : g.homeScore;
        r.runouts += (g.frames ?? []).filter((f) => f.side === s && f.runout).length;
        rows.set(id, r);
      }
    }
  }
  for (const r of rows.values()) r.rate = Math.round((100 * r.won) / r.played);
  return [...rows.values()].sort((a, b) => b.won - a.won || b.rate - a.rate || b.framesFor - b.framesAgainst - (a.framesFor - a.framesAgainst) || a.id.localeCompare(b.id));
}

// --- Moving a match by agreement ---------------------------------------------------------------------------------------

export const proposeMoveSchema = z.object({ fixtureId: uuid, startsAt: z.iso.datetime({ offset: true }), note: z.string().trim().max(200).optional() });
export const answerMoveSchema = z.object({ fixtureId: uuid, accept: z.boolean() });
export const moveRequestSchema = z.object({ side, by: uuid, startsAt: z.string(), note: z.string().nullable().default(null), at: z.string() });
export type MoveRequest = z.infer<typeof moveRequestSchema>;
