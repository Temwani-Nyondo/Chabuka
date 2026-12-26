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
