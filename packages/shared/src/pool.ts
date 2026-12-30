import { z } from 'zod';
import { COMPETITION_CATEGORIES, competitionDetails } from './competitions.js';

// Competitive pool: tournaments (knockout, league, or groups then knockout) and casual challenges, all played as races to
// N frames. Everything about how an event runs is the organiser's choice in its settings.

// Cue sports: pool games, plus snooker and English billiards (also played as races to N frames).
export const POOL_GAMES = ['8-ball', '9-ball', '10-ball', 'blackball', 'snooker', 'billiards', 'other'] as const;
export const POOL_GAME_LABELS: Record<(typeof POOL_GAMES)[number], string> = {
  '8-ball': '8-ball',
  '9-ball': '9-ball',
  '10-ball': '10-ball',
  blackball: 'Blackball',
  snooker: 'Snooker',
  billiards: 'English billiards',
  other: 'Other',
};
export const POOL_FORMATS = ['knockout', 'double_elimination', 'second_chance', 'round_robin', 'groups_knockout'] as const;
export type PoolFormat = (typeof POOL_FORMATS)[number];
export const POOL_FORMAT_LABELS: Record<PoolFormat, string> = {
  knockout: 'Knockout',
  double_elimination: 'Double elimination',
  second_chance: 'Second chance, then knockout',
  round_robin: 'League (everyone plays everyone)',
  groups_knockout: 'Groups, then knockout',
};

export const poolSettingsSchema = z.object({
  game: z.enum(POOL_GAMES).default('8-ball'),
  play: z.enum(['singles', 'doubles']).default('singles'),
  format: z.enum(POOL_FORMATS).default('knockout'),
  raceTo: z.number().int().min(1).max(25).default(3),
  /** Groups then knockout: players per group and how many go through from each. */
  groupSize: z.number().int().min(3).max(8).default(4),
  advancePerGroup: z.number().int().min(1).max(4).default(2),
  /** How the draw is seeded: ratings (default for pool), random or the organiser's order. */
  seedingMethod: z.enum(['random', 'rating', 'manual']).default('rating'),
  protectedSeeds: z.number().int().min(0).max(16).default(0),
  thirdPlace: z.boolean().default(false),
  /** Second chance: players left when it turns into a straight knockout. */
  secondChanceUntil: z.number().int().min(2).max(32).default(8),
  /** Who breaks: the winner of the last frame, or players take turns. */
  breakRule: z.enum(['winner', 'alternate']).default('alternate'),
  startsAt: z.string().datetime({ offset: true }),
  /** Kwacha. 0 = free. Paid entries are checked out on WaitApp. */
  entryFee: z.number().min(0).max(100000).default(0),
  /** What the winners get, stated before anyone enters. */
  prizes: z.string().trim().max(300).optional(),
  fieldLimit: z.number().int().min(2).max(128).default(16),
  venueId: z.string().uuid().nullable().optional(),
  /** The organiser decides; bars usually keep it 18+. */
  adultsOnly: z.boolean().default(true),
  /** League: how many times everyone meets, and the days between rounds (0 = all on the day). */
  legs: z.union([z.literal(1), z.literal(2)]).default(1),
  roundEveryDays: z.number().int().min(0).max(28).default(0),
});
export type PoolSettings = z.infer<typeof poolSettingsSchema>;

export const createPoolEventSchema = z.object({
  name: z.string().trim().min(1, 'Name the tournament').max(80),
  category: z.enum(COMPETITION_CATEGORIES).default('community'),
  area: z.string().trim().min(1, 'Area is required').max(80),
  settings: poolSettingsSchema,
  ...competitionDetails,
});
export type CreatePoolEventInput = z.infer<typeof createPoolEventSchema>;

export const updatePoolSettingsSchema = z.object({ competitionId: z.string().uuid(), settings: poolSettingsSchema });
export const poolCompetitionIdSchema = z.object({ competitionId: z.string().uuid() });
export const enterPoolSchema = z.object({
  competitionId: z.string().uuid(),
  playerName: z.string().trim().min(2, 'Add the player name').max(80),
  partnerName: z.string().trim().min(2).max(80).optional(),
});
export const poolEntryIdSchema = z.object({ entryId: z.string().uuid() });
export const reportFramesSchema = z.object({
  matchId: z.string().uuid(),
  framesA: z.number().int().min(0).max(25),
  framesB: z.number().int().min(0).max(25),
  /** Shown the result this replaces, and changing it on purpose (organiser). */
  replace: z.boolean().optional(),
  /** Shown the running scoreboard, and ending it with this score (organiser). */
  endBoard: z.boolean().optional(),
});
export const poolMatchIdSchema = z.object({ matchId: z.string().uuid() });
export const challengePoolSchema = z.object({
  opponentId: z.string().uuid(),
  game: z.enum(POOL_GAMES).default('8-ball'),
  raceTo: z.number().int().min(1).max(25).default(3),
  startsAt: z.string().datetime({ offset: true }).optional(),
  venueId: z.string().uuid().optional(),
});

/** A finished casual game kept on the player's own scoreboard, sent for the other player to confirm. */
export const recordPoolResultSchema = z.object({
  opponentId: z.string().uuid(),
  game: z.enum(POOL_GAMES).default('8-ball'),
  raceTo: z.number().int().min(1).max(25),
  framesMine: z.number().int().min(0).max(25),
  framesTheirs: z.number().int().min(0).max(25),
});

// --- Running the night -----------------------------------------------------------------------------------------------

const playerName = z.string().trim().min(2, 'A name needs at least two letters').max(80);
export const addPoolPlayersSchema = z.object({
  competitionId: z.string().uuid(),
  players: z.array(z.object({ name: playerName, partner: playerName.optional(), paid: z.boolean().optional() })).min(1, 'Add at least one name').max(128),
  /** There are more names than places, and the organiser wants them all in. */
  makeRoom: z.boolean().optional(),
});
export const poolCashSchema = z.object({ entryId: z.string().uuid(), paid: z.boolean() });
export const poolStartsSchema = z.object({
  competitionId: z.string().uuid(),
  starts: z.array(z.object({ entryId: z.string().uuid(), start: z.number().int().min(0).max(24) })).min(1).max(128),
});
export const poolAwardSchema = z.object({
  matchId: z.string().uuid(),
  winner: z.enum(['a', 'b']),
  /** walkover: never played. retired: one player stopped part way, at the score given. */
  kind: z.enum(['walkover', 'retired']),
  framesA: z.number().int().min(0).max(24).optional(),
  framesB: z.number().int().min(0).max(24).optional(),
});
export const runPoolAgainSchema = z.object({
  competitionId: z.string().uuid(),
  startsAt: z.string().datetime({ offset: true }),
  /** Tell last time's players (in the app) that it is on again. */
  invite: z.boolean().default(false),
  /** Bring the names the organiser typed: nobody can invite them. */
  bringNames: z.boolean().default(false),
});
export const movePoolSchema = z.object({ competitionId: z.string().uuid(), startsAt: z.string().datetime({ offset: true }) });
export const movePoolMatchSchema = z.object({ matchId: z.string().uuid(), startsAt: z.string().datetime({ offset: true }) });
export const latePoolPlayerSchema = z.object({
  competitionId: z.string().uuid(),
  name: playerName,
  partner: playerName.optional(),
  paid: z.boolean().optional(),
  /** bye: meet the player who has no first match. instead: take the place of someone who hasn't played. join: into a league or group. */
  place: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('bye'), entryId: z.string().uuid() }),
    z.object({ kind: z.literal('instead'), entryId: z.string().uuid() }),
    z.object({ kind: z.literal('join'), group: z.string().max(4).nullable().default(null) }),
  ]),
});

export const POOL_RESULT_KINDS = ['played', 'walkover', 'retired'] as const;
export type PoolResultKind = (typeof POOL_RESULT_KINDS)[number];

/** Players can enter themselves until this long after the start: people arrive late, but last month's night is over. */
export const POOL_ENTRY_GRACE_MS = 6 * 3_600_000;
/** Entries were open and its time came and went without a draw. */
export function poolWentBy(status: string, startsAt: string | null | undefined, now: number = Date.now()): boolean {
  return status === 'registration' && !!startsAt && now > new Date(startsAt).getTime() + POOL_ENTRY_GRACE_MS;
}

/** The same day and time of the week, the next time it comes round. */
export function nextWeekly(startsAt: string, now: number = Date.now()): string {
  const week = 7 * 86_400_000;
  const at = new Date(startsAt).getTime();
  return new Date(at + Math.max(1, Math.floor((now - at) / week) + 1) * week).toISOString();
}

/** When a league round is played: the first on the start date, then every so many days. */
export const roundStartsAt = (s: Pick<PoolSettings, 'startsAt' | 'roundEveryDays'>, round: number): string =>
  new Date(new Date(s.startsAt).getTime() + (round - 1) * (s.roundEveryDays ?? 0) * 86_400_000).toISOString();

export interface TypedPlayer {
  name: string;
  partner?: string;
  paid?: boolean;
}

/**
 * Names pasted from a WhatsApp list: one to a line (or commas on one line), with numbers, bullets and marks taken off.
 * A tick or the word "paid" after a name means they have paid. For doubles, "A & B", "A and B" or "A / B" is a pair.
 */
export function parsePlayers(text: string, doubles = false): TypedPlayer[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const parts = lines.length === 1 ? lines[0]!.split(/[,;]/) : lines;
  const out: TypedPlayer[] = [];
  const seen = new Set<string>();
  for (const raw of parts) {
    let t = raw.replace(/[\u200b-\u200f\u2060\ufeff\ufe0f*_~]/g, '');
    const paid = /[\u2705\u2714\u2713\u2611]/.test(t) || /(^|[\s(\-,])paid\)?\s*$/i.test(t);
    t = t
      .replace(/\p{Extended_Pictographic}/gu, ' ')
      .replace(/[\u2705\u2714\u2713\u2611]/g, ' ')
      .replace(/^\s*(?:\(?\d{1,3}\s*[.):\-]|\d{1,3}\s+|[-\u2022\u2013\u00b7>])\s*/, '')
      .replace(/[\s(\-,]+paid\)?\s*$/i, '')
      .replace(/\s+/g, ' ')
      .replace(/^[\s,.\-]+|[\s,\-]+$/g, '');
    let partner: string | undefined;
    if (doubles) {
      const [a, b] = t.split(/\s*(?:&|\+|\/|\s+and\s+)\s*/i);
      t = a ?? '';
      partner = b?.trim() || undefined;
    }
    t = t.trim().slice(0, 80);
    if ((t.match(/\p{L}/gu) ?? []).length < 2) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: t, ...(partner ? { partner: partner.slice(0, 80) } : {}), ...(paid ? { paid: true } : {}) });
  }
  return out;
}

/** The frames each side starts on in one match: only the difference counts, and nobody starts on the winning frame. */
export function matchStarts(a: number, b: number, raceTo: number): { a: number; b: number } {
  const least = Math.min(a, b);
  const cap = Math.max(0, raceTo - 1);
  return { a: Math.min(cap, a - least), b: Math.min(cap, b - least) };
}

/** A suggested start for each player from their rating: one frame for every `perFrame` points behind the best rated here. */
export function suggestStarts(players: { id: string; rating: number | null }[], perFrame: number, raceTo: number): Map<string, number> {
  const rated = players.filter((p) => p.rating !== null);
  const top = Math.max(...rated.map((p) => p.rating!), 0);
  const cap = Math.max(0, raceTo - 1);
  return new Map(rated.map((p) => [p.id, Math.min(cap, Math.floor((top - p.rating!) / Math.max(1, perFrame)))]));
}

/**
 * Someone joining a league late meets everybody already in it: first in rounds where that opponent has no match (an odd
 * number of players leaves one out each round), then in new rounds at the end.
 */
export function lateRounds(player: string, others: string[], rounds: { round: number; open: boolean; a: string; b: string }[], legs: 1 | 2): { round: number; home: string; away: string }[] {
  const busy = new Map<number, Set<string>>();
  const shut = new Set<number>();
  for (const m of rounds) {
    busy.set(m.round, (busy.get(m.round) ?? new Set()).add(m.a).add(m.b));
    if (!m.open) shut.add(m.round);
  }
  let last = Math.max(0, ...busy.keys());
  const free = [...busy.keys()].filter((r) => !shut.has(r)).sort((x, y) => x - y);
  const out: { round: number; home: string; away: string }[] = [];
  const mine = new Set<number>();
  for (let leg = 1; leg <= legs; leg += 1) {
    const waiting = new Set(others);
    for (const r of free) {
      if (mine.has(r)) continue;
      const o = [...waiting].find((x) => !busy.get(r)!.has(x));
      if (!o) continue;
      waiting.delete(o);
      mine.add(r);
      out.push(leg === 1 ? { round: r, home: player, away: o } : { round: r, home: o, away: player });
    }
    for (const o of waiting) {
      last += 1;
      out.push(leg === 1 ? { round: last, home: player, away: o } : { round: last, home: o, away: player });
    }
  }
  return out;
}

/** A valid final score: one side reached the race, the other is below it. */
export function poolWinner(framesA: number, framesB: number, raceTo: number): 'a' | 'b' | null {
  if (framesA === raceTo && framesB < raceTo) return 'a';
  if (framesB === raceTo && framesA < raceTo) return 'b';
  return null;
}

export interface PoolStandingRow {
  id: string;
  played: number;
  won: number;
  lost: number;
  framesFor: number;
  framesAgainst: number;
}

/** League or group table: wins first, then frame difference, then frames won. */
export function poolStandings(ids: string[], matches: { a: string | null; b: string | null; framesA: number; framesB: number; winner: 'a' | 'b' | null }[]): PoolStandingRow[] {
  const rows = new Map<string, PoolStandingRow>(ids.map((id) => [id, { id, played: 0, won: 0, lost: 0, framesFor: 0, framesAgainst: 0 }]));
  for (const m of matches) {
    if (!m.winner || !m.a || !m.b) continue;
    const a = rows.get(m.a);
    const b = rows.get(m.b);
    if (!a || !b) continue;
    a.played += 1;
    b.played += 1;
    a.framesFor += m.framesA;
    a.framesAgainst += m.framesB;
    b.framesFor += m.framesB;
    b.framesAgainst += m.framesA;
    if (m.winner === 'a') {
      a.won += 1;
      b.lost += 1;
    } else {
      b.won += 1;
      a.lost += 1;
    }
  }
  return [...rows.values()].sort(
    (x, y) => y.won - x.won || y.framesFor - y.framesAgainst - (x.framesFor - x.framesAgainst) || y.framesFor - x.framesFor,
  );
}

/** Elo-style rating change for a finished match (K 32, more for the first 10 games so new players settle quickly). */
export function poolRatingChange(winner: { rating: number; played: number }, loser: { rating: number; played: number }): { winner: number; loser: number } {
  const expected = 1 / (1 + 10 ** ((loser.rating - winner.rating) / 400));
  const k = (p: number) => (p < 10 ? 48 : 32);
  return {
    winner: Math.round(k(winner.played) * (1 - expected)),
    loser: -Math.round(k(loser.played) * (1 - expected)),
  };
}
