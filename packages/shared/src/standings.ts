// Standings that fit the sport. A football table and a basketball table do not read the same: football has draws and
// goals, basketball has none of the first and points scored, tennis counts sets. One profile per sport says which
// columns to show, what to call them, and the default order of tie-breaks. The organiser can reorder the tie-breaks.

export const TIEBREAK_KEYS = ['points', 'goal_difference', 'goals_for', 'wins', 'head_to_head', 'fewest_against'] as const;
export type TiebreakKey = (typeof TIEBREAK_KEYS)[number];

export type StandingsColumn = 'played' | 'won' | 'drawn' | 'lost' | 'for' | 'against' | 'diff' | 'points';

export interface StandingsProfile {
  id: 'football' | 'basketball' | 'netball' | 'racket' | 'pool' | 'general';
  columns: StandingsColumn[];
  /** Short headings for the columns that change with the sport. */
  heads: { for: string; against: string; diff: string };
  /** What "for" and "against" count, in the words of the sport. */
  unit: string;
  defaultOrder: TiebreakKey[];
}

const BASE_ORDER: TiebreakKey[] = ['points', 'goal_difference', 'goals_for', 'head_to_head'];

export const STANDINGS_PROFILES: Record<StandingsProfile['id'], StandingsProfile> = {
  football: { id: 'football', columns: ['played', 'won', 'drawn', 'lost', 'for', 'against', 'diff', 'points'], heads: { for: 'GF', against: 'GA', diff: 'GD' }, unit: 'goals', defaultOrder: BASE_ORDER },
  basketball: { id: 'basketball', columns: ['played', 'won', 'lost', 'for', 'against', 'diff', 'points'], heads: { for: 'PF', against: 'PA', diff: '+/-' }, unit: 'points', defaultOrder: BASE_ORDER },
  netball: { id: 'netball', columns: ['played', 'won', 'drawn', 'lost', 'for', 'against', 'diff', 'points'], heads: { for: 'GF', against: 'GA', diff: '+/-' }, unit: 'goals', defaultOrder: BASE_ORDER },
  racket: { id: 'racket', columns: ['played', 'won', 'lost', 'for', 'against', 'diff', 'points'], heads: { for: 'SF', against: 'SA', diff: 'Sets' }, unit: 'sets', defaultOrder: BASE_ORDER },
  pool: { id: 'pool', columns: ['played', 'won', 'drawn', 'lost', 'for', 'against', 'diff', 'points'], heads: { for: 'FF', against: 'FA', diff: 'Frames' }, unit: 'frames', defaultOrder: BASE_ORDER },
  general: { id: 'general', columns: ['played', 'won', 'drawn', 'lost', 'diff', 'points'], heads: { for: 'For', against: 'Against', diff: 'Diff' }, unit: 'points', defaultOrder: BASE_ORDER },
};

export function standingsProfile(sportName: string | null | undefined): StandingsProfile {
  const n = (sportName ?? '').toLowerCase();
  if (/football|soccer|futsal|five|5.?a.?side|hockey/.test(n)) return STANDINGS_PROFILES.football;
  if (/basket/.test(n)) return STANDINGS_PROFILES.basketball;
  if (/netball/.test(n)) return STANDINGS_PROFILES.netball;
  if (/tennis|padel|squash|badminton|table tennis/.test(n)) return STANDINGS_PROFILES.racket;
  if (/pool|snooker|billiard/.test(n)) return STANDINGS_PROFILES.pool;
  return STANDINGS_PROFILES.general;
}

/** The organiser's order, cleaned up (unknown or repeated keys dropped), falling back to the sport's default. */
export function tiebreakOrder(profile: StandingsProfile, custom?: readonly string[] | null): TiebreakKey[] {
  const clean = [...new Set((custom ?? []).filter((k): k is TiebreakKey => (TIEBREAK_KEYS as readonly string[]).includes(k)))];
  return clean.length > 0 ? clean : profile.defaultOrder;
}

export function tiebreakLabel(profile: StandingsProfile, key: TiebreakKey): string {
  switch (key) {
    case 'points':
      return 'points';
    case 'goal_difference':
      return `${profile.unit} difference`;
    case 'goals_for':
      return `${profile.unit} scored`;
    case 'wins':
      return 'most wins';
    case 'head_to_head':
      return 'head to head';
    case 'fewest_against':
      return `fewest ${profile.unit} conceded`;
  }
}

/** "Ordered by points, then goal difference, then goals scored, then head to head." */
export function tiebreakLine(profile: StandingsProfile, order: readonly TiebreakKey[]): string {
  return `Ordered by ${order.map((k) => tiebreakLabel(profile, k)).join(', then ')}.`;
}
