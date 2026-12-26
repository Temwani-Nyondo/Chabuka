import { z } from 'zod';
import { poolWinner } from './pool.js';

// Team fixtures made of individual games: a pool tie of an 8-ball race to 7, a 9-ball race to 9 and a doubles game, or a
// tennis tie of two singles and a doubles. The organiser sets the template once; captains pick who plays each game; the
// tie's score is the games won.

const uuid = z.string().uuid();

export const tieGameSchema = z.object({
  label: z.string().trim().min(1).max(40),
  /** A pool game type or a note such as "singles". Free text, shown as is. */
  game: z.string().trim().max(30).optional(),
  players: z.union([z.literal(1), z.literal(2)]).default(1),
  /** First to this many frames, games or sets wins the game. */
  raceTo: z.number().int().min(1).max(25),
});
export type TieGame = z.infer<typeof tieGameSchema>;

export const setTieTemplateSchema = z.object({ competitionId: uuid, games: z.array(tieGameSchema).min(1).max(9).nullable() });
export const setTieLineupSchema = z.object({ fixtureId: uuid, gameNo: z.number().int().min(1).max(9), side: z.enum(['home', 'away']), players: z.array(uuid).max(2) });
export const recordTieGameSchema = z.object({ fixtureId: uuid, gameNo: z.number().int().min(1).max(9), homeScore: z.number().int().min(0).max(25), awayScore: z.number().int().min(0).max(25) });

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
}

export interface TieView {
  fixtureId: string;
  homeName: string;
  awayName: string;
  games: TieGameView[];
  homeGames: number;
  awayGames: number;
  /** Who may pick players: the captain of each side (or the organiser, for both). */
  canPick: { home: boolean; away: boolean };
  /** Who can be picked, for the sides this person may pick for. */
  roster: { home: { id: string; name: string }[]; away: { id: string; name: string }[] };
  canScore: boolean;
  /** The organiser may change a game that is already in. */
  canCorrect?: boolean;
  finished: boolean;
}

/** The winner of one game from its frames, or null when it is not decided (one side must reach exactly raceTo). */
export function tieGameWinner(homeScore: number, awayScore: number, raceTo: number): 'home' | 'away' | null {
  const w = poolWinner(homeScore, awayScore, raceTo);
  return w === 'a' ? 'home' : w === 'b' ? 'away' : null;
}

/** The tie's score: games won by each side, and whether every game is settled. */
export function tieScore(games: { winner: 'home' | 'away' | null; status: string }[]): { home: number; away: number; complete: boolean } {
  const live = games.filter((g) => g.status !== 'cancelled');
  return {
    home: live.filter((g) => g.winner === 'home').length,
    away: live.filter((g) => g.winner === 'away').length,
    complete: live.length > 0 && live.every((g) => g.winner !== null),
  };
}
