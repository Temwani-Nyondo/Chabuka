import type { SupabaseClient } from '@supabase/supabase-js';
import { ActionError } from './actions.js';
import { advanceMoves } from './drawStore.js';
import type { StoredDrawMatch } from './drawStore.js';
import { boardInUse } from './games.js';
import type { GameBoard } from './games.js';
import type { Check, Json, Write } from './lifecycle.js';

// A result fills places in later matches; correcting or withdrawing it empties or refills them. Worked out here for team
// fixtures and pool matches alike, and refused once a later match has been started with the side that would leave it.

export interface PlaceTable {
  table: 'fixtures' | 'pool_matches';
  a: 'home_team_id' | 'entry_a';
  b: 'away_team_id' | 'entry_b';
  board: 'fixture_id' | 'pool_match_id';
}
export const FIXTURE_PLACES: PlaceTable = { table: 'fixtures', a: 'home_team_id', b: 'away_team_id', board: 'fixture_id' };
export const POOL_PLACES: PlaceTable = { table: 'pool_matches', a: 'entry_a', b: 'entry_b', board: 'pool_match_id' };

export interface PlaceRow extends StoredDrawMatch {
  a: string | null;
  b: string | null;
  version: number | null;
  /** Someone has already reported a score for it. */
  reported: boolean;
}

export interface PlaceWork {
  checks: Check[];
  writes: Write[];
  /** The later matches whose sides changed. */
  matches: string[];
}

/** From the winner this match had (null: none) to the winner it has now (null: the result is withdrawn). */
export async function movePlaces(svc: SupabaseClient, t: PlaceTable, m: PlaceRow, knockout: PlaceRow[], was: string | null, now: string | null): Promise<PlaceWork> {
  const loser = (w: string) => (w === m.a ? m.b : m.a);
  const next = now ? advanceMoves(m, knockout, now, loser(now)) : [];
  const before = was ? advanceMoves(m, knockout, was, loser(was)) : [];
  const all = [
    ...next.map((x) => ({ id: x.id, side: x.side, to: x.entrant as string | null })),
    ...before.filter((x) => !next.some((n) => n.id === x.id && n.side === x.side)).map((x) => ({ id: x.id, side: x.side, to: null as string | null })),
  ];
  const at = (id: string) => knockout.find((x) => x.id === id)!;
  const changes = all.filter((x) => at(x.id)[x.side] !== x.to);
  const ids = [...new Set(changes.map((x) => x.id))];
  if (!ids.length) return { checks: [], writes: [], matches: [] };
  const { data } = await svc.from('scoreboards').select('*').in(t.board, ids);
  const boards = new Map(((data ?? []) as (GameBoard & Json)[]).map((b) => [String(b[t.board]), b]));
  const checks: Check[] = [];
  const writes: Write[] = [];
  for (const id of ids) {
    const row = at(id);
    const mine = changes.filter((x) => x.id === id);
    const replaced = mine.some((x) => row[x.side]);
    const board = boards.get(id) ?? null;
    if (replaced && (row.reported || !['scheduled', 'postponed'].includes(row.status) || boardInUse(board))) {
      throw new ActionError(409, `Match #${row.match_no ?? ''} is already played or started; this result can no longer change who is in it.`);
    }
    checks.push({ table: t.table, id, version: row.version });
    writes.push({ op: 'update', table: t.table, where: { id }, set: Object.fromEntries(mine.map((x) => [t[x.side], x.to])), expect: 1 });
    if (replaced) {
      // Its scoreboard and line-ups were made for the side that is no longer there.
      if (board) writes.push({ op: 'delete', table: 'scoreboards', where: { id: board.id } });
      if (t.table === 'fixtures') for (const x of mine) writes.push({ op: 'update', table: 'fixture_games', where: { fixture_id: id }, set: { [x.side === 'a' ? 'home_players' : 'away_players']: [] } });
    }
  }
  return { checks, writes, matches: ids };
}
