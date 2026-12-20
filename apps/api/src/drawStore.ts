import { buildDraw, initialSides, isDecider } from '@chabuka/shared';
import type { DrawFormat, DrawTarget } from '@chabuka/shared';

// The stored form of a draw plan, shared by team fixtures and pool matches. Each table maps sides a/b to its own columns
// (home_team_id/away_team_id, entry_a/entry_b); everything else (match_no, bracket, round_label, winner_to, loser_to)
// is stored the same way, so advancing, correcting and showing a draw is one rule for every sport.

export interface DrawConfig {
  format: DrawFormat;
  thirdPlace?: boolean;
  /** second_chance only. */
  untilLast?: number | null;
}

export interface PlanRow {
  match_no: number;
  bracket: string;
  round: number;
  slot: number;
  round_label: string;
  winner_to: DrawTarget | null;
  loser_to: DrawTarget | null;
  a: string | null;
  b: string | null;
}

/** Every match of the draw, with the seeded players already in place. */
export function planRows(cfg: DrawConfig, seeds: string[]): PlanRow[] {
  const plan = buildDraw(cfg.format, seeds, { thirdPlace: cfg.thirdPlace ?? false, untilLast: cfg.untilLast ?? undefined });
  const sides = initialSides(plan);
  return plan.map((m) => ({
    match_no: m.matchNo,
    bracket: m.bracket,
    round: m.round,
    slot: m.slot,
    round_label: m.label,
    winner_to: m.winnerTo,
    loser_to: m.loserTo,
    a: sides.get(m.matchNo)?.a ?? null,
    b: sides.get(m.matchNo)?.b ?? null,
  }));
}

export interface StoredDrawMatch {
  id: string;
  match_no?: number | null;
  bracket?: string | null;
  winner_to?: DrawTarget | null;
  loser_to?: DrawTarget | null;
  status: string;
}

export interface DrawMove {
  /** The row to update. */
  id: string;
  side: 'a' | 'b';
  entrant: string;
}

/** Where a finished match sends its winner and loser: the rows and sides to fill. */
export function advanceMoves(m: StoredDrawMatch, all: StoredDrawMatch[], winner: string, loser: string | null): DrawMove[] {
  const byNo = new Map(all.filter((x) => x.match_no != null).map((x) => [x.match_no as number, x]));
  const moves: DrawMove[] = [];
  const to = (t: DrawTarget | null | undefined, entrant: string | null) => {
    if (!t || !entrant) return;
    const row = byNo.get(t.matchNo);
    if (row) moves.push({ id: row.id, side: t.side, entrant });
  };
  to(m.winner_to, winner);
  to(m.loser_to, loser);
  return moves;
}

/** A finished match that ends the event (final, grand final, or the last knockout match). */
export function decidesEvent(m: StoredDrawMatch): boolean {
  if (m.match_no == null) return false;
  return isDecider({ bracket: m.bracket ?? null, winnerTo: m.winner_to ?? null });
}

/**
 * A result can only be corrected while the matches it fed are unplayed; otherwise the draw downstream would be wrong.
 * Returns the blocking match number, or null when the correction is safe.
 */
export function correctionBlockedBy(m: StoredDrawMatch, all: StoredDrawMatch[]): number | null {
  const byNo = new Map(all.filter((x) => x.match_no != null).map((x) => [x.match_no as number, x]));
  for (const t of [m.winner_to, m.loser_to]) {
    const row = t ? byNo.get(t.matchNo) : undefined;
    if (row && (row.status === 'finished' || row.status === 'awaiting_confirmation')) return t!.matchNo;
  }
  return null;
}
