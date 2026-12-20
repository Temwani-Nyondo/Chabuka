import { z } from 'zod';
import { streamUrlField } from './streams.js';

// Courts, tables and pitches: where a match is played on the day. The organiser adds them, sends matches to them, and
// each has a short code the scorer there uses (no account needed). The word follows the sport.

export const COURT_KINDS = ['court', 'table', 'pitch'] as const;
export type CourtKind = (typeof COURT_KINDS)[number];

const WORDS: Record<CourtKind, { one: string; many: string }> = {
  court: { one: 'Court', many: 'Courts' },
  table: { one: 'Table', many: 'Tables' },
  pitch: { one: 'Pitch', many: 'Pitches' },
};

export function courtWords(kind: CourtKind): { one: string; many: string } {
  return WORDS[kind];
}

/** The right word for where a sport is played: tables for cue sports, pitches for football, courts for the rest. */
export function courtKindFor(sportName: string | null | undefined): CourtKind {
  const n = (sportName ?? '').toLowerCase();
  if (/pool|snooker|billiard|darts|table tennis/.test(n)) return 'table';
  if (/football|futsal|soccer|rugby|hockey|cricket/.test(n)) return 'pitch';
  return 'court';
}

const uuid = z.string().uuid();

export const addCourtsSchema = z.object({
  competitionId: uuid,
  kind: z.enum(COURT_KINDS).default('court'),
  /** How many to add at once: "Table 1", "Table 2"... */
  count: z.number().int().min(1).max(16).default(1),
  label: z.string().trim().min(1).max(30).optional(),
});
export type AddCourtsInput = z.infer<typeof addCourtsSchema>;

export const updateCourtSchema = z.object({
  courtId: uuid,
  label: z.string().trim().min(1).max(30).optional(),
  /** Switch the scoring code off (or back on). */
  codeActive: z.boolean().optional(),
  /** Make a new code; the old one stops working. */
  newCode: z.literal(true).optional(),
  /** A link to this court's live stream (YouTube, Twitch, Facebook, TikTok...). Empty clears it. */
  streamUrl: streamUrlField,
});

export const setStreamSchema = z.object({ competitionId: uuid, streamUrl: streamUrlField });
export type UpdateCourtInput = z.input<typeof updateCourtSchema>;

export const removeCourtSchema = z.object({ courtId: uuid });

export const sendToCourtSchema = z.object({
  competitionId: uuid,
  matchKind: z.enum(['fixture', 'pool']),
  matchId: uuid,
  /** null takes the match off its court. */
  courtId: uuid.nullable(),
});
export type SendToCourtInput = z.infer<typeof sendToCourtSchema>;

export const COURT_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** What the Day board shows for one match. */
export interface DayMatch {
  kind: 'fixture' | 'pool';
  id: string;
  matchNo: number | null;
  label: string;
  a: string | null;
  b: string | null;
  status: string;
  scoreA: number | null;
  scoreB: number | null;
  startsAt: string | null;
  courtId: string | null;
  calledAt: string | null;
  startedAt: string | null;
  /** A player or team in it is already on a court. */
  busy: boolean;
}

export interface DayCourt {
  id: string;
  label: string;
  kind: CourtKind;
  code: string;
  codeActive: boolean;
  /** This court's own live stream link, if any. */
  streamUrl: string | null;
  sort: number;
  current: DayMatch | null;
  /** The match Chabuka suggests sending here next (free courts only). */
  suggestion: DayMatch | null;
}

export interface DayBoardView {
  competitionId: string;
  name: string;
  kind: CourtKind;
  courts: DayCourt[];
  /** Ready to play (both sides known, not played, not on a court), in playing order. */
  queue: DayMatch[];
  /** Still waiting for earlier results. */
  waiting: number;
  played: number;
}
