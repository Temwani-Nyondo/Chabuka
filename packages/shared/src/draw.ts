// --- Draw engine: one plan for every knockout-style event, in any sport -------------------------------------------
// From a seeded list (best first) it builds every match of the event up front: match numbers in playing order, which
// bracket and round each belongs to, and where its winner and loser go next. Team fixtures and pool matches both store
// this plan (match_no, winner_to, loser_to) and move players on with the same rule, so "Loser to #13" is always true.
//
// Formats:
//  - knockout: lose and you are out (optional third-place match).
//  - double_elimination: a losers' bracket; nobody is out until they lose twice; one grand final.
//  - second_chance ("double to single"): like double elimination until `untilLast` players remain (8 = the
//    quarter-finals), then a straight knockout. Everyone plays at least twice and the day still ends on time.
// Byes go to the top seeds (standard seeding), and matches a bye makes pointless are removed from the plan, with their
// players routed straight on.

import { seedOrder, bracketSize } from './competitions.js';

export const DRAW_FORMATS = ['knockout', 'double_elimination', 'second_chance'] as const;
export type DrawFormat = (typeof DRAW_FORMATS)[number];
export type DrawSide = 'a' | 'b';
export type DrawBracket = 'main' | 'losers' | 'final' | 'third';

/** Where a side of a match comes from. */
export type DrawSource =
  | { kind: 'seed'; seed: number; id: string }
  | { kind: 'from'; matchNo: number; outcome: 'winner' | 'loser' };

export interface DrawTarget {
  matchNo: number;
  side: DrawSide;
}

export interface DrawMatch {
  matchNo: number;
  bracket: DrawBracket;
  /** Column in the draw: rounds count on through a second-chance cut so the knockout follows on. */
  round: number;
  slot: number;
  /** "Round 1", "Winners qualification", "Losers round 2", "Quarter-final", "Grand final" … */
  label: string;
  a: DrawSource | null;
  b: DrawSource | null;
  winnerTo: DrawTarget | null;
  loserTo: DrawTarget | null;
}

export interface DrawOptions {
  thirdPlace?: boolean;
  /** second_chance: players left when it turns into a straight knockout (2, 4, 8, 16 …). */
  untilLast?: number;
}

// Internal build model, keyed by strings until byes are collapsed and matches numbered.
type Src = { kind: 'seed'; seed: number; id: string } | { kind: 'bye' } | { kind: 'from'; key: string; outcome: 'winner' | 'loser' };
interface Node {
  key: string;
  bracket: DrawBracket;
  round: number;
  slot: number;
  label: string;
  order: number;
  a: Src;
  b: Src;
}

const BYE: Src = { kind: 'bye' };
const win = (key: string): Src => ({ kind: 'from', key, outcome: 'winner' });
const lose = (key: string): Src => ({ kind: 'from', key, outcome: 'loser' });

/** Knockout round names counted from the end: Final, Semi-final, Quarter-final, Round of 16, then Round n. */
export function knockoutRoundLabel(fromEnd: number, round: number): string {
  if (fromEnd === 0) return 'Final';
  if (fromEnd === 1) return 'Semi-final';
  if (fromEnd === 2) return 'Quarter-final';
  if (fromEnd === 3) return 'Round of 16';
  return `Round ${round}`;
}

/** Smallest and largest `untilLast` a second-chance draw of this many entries can use. */
export function secondChanceCuts(entries: number): number[] {
  const size = bracketSize(Math.max(2, entries));
  const out: number[] = [];
  for (let t = 2; t <= size / 2; t *= 2) out.push(t);
  return out;
}

export function buildDraw(format: DrawFormat, seededIds: string[], opts: DrawOptions = {}): DrawMatch[] {
  const ids = seededIds.filter(Boolean);
  if (ids.length < 2) return [];
  if (format !== 'knockout' && ids.length < 3) format = 'knockout';
  const size = bracketSize(ids.length);
  const k = Math.log2(size);
  const order = seedOrder(size);
  const seedSrc = (n: number): Src => (n <= ids.length ? { kind: 'seed', seed: n, id: ids[n - 1] as string } : BYE);
  const nodes = new Map<string, Node>();
  const add = (n: Node) => nodes.set(n.key, n);

  // Winners' side round 1 from the seed order; later rounds pair the previous round's winners.
  const winnersRounds = format === 'knockout' ? k : format === 'double_elimination' ? k : Math.log2((2 * size) / cutOf(size, opts.untilLast));
  const plainKnockout = format === 'knockout';
  for (let r = 1; r <= winnersRounds; r += 1) {
    const count = size / 2 ** r;
    for (let s = 1; s <= count; s += 1) {
      const a = r === 1 ? seedSrc(order[2 * (s - 1)] as number) : win(`W${r - 1}-${2 * s - 1}`);
      const b = r === 1 ? seedSrc(order[2 * s - 1] as number) : win(`W${r - 1}-${2 * s}`);
      let label: string;
      if (plainKnockout) label = knockoutRoundLabel(k - r, r);
      else if (format === 'double_elimination') label = r === k ? 'Winners final' : `Winners round ${r}`;
      else label = r === winnersRounds && r > 1 ? 'Winners qualification' : `Round ${r}`;
      add({ key: `W${r}-${s}`, bracket: 'main', round: r, slot: s, label, order: 2 * r - 2, a, b });
    }
  }

  if (format !== 'knockout') {
    // Losers' side. L(2j-1) pairs the losers of winners' round 1 (j = 1) or the previous losers' round; L(2j) meets
    // those winners with the players dropping out of winners' round j+1, crossed over on alternate rounds so people
    // who just met don't meet again straight away.
    const R = winnersRounds;
    const losersRounds = 2 * (R - 1);
    for (let m = 1; m <= losersRounds; m += 1) {
      const j = Math.ceil(m / 2);
      const count = size / 2 ** (j + 1);
      const last = m === losersRounds;
      for (let s = 1; s <= count; s += 1) {
        let a: Src;
        let b: Src;
        if (m === 1) {
          a = lose(`W1-${2 * s - 1}`);
          b = lose(`W1-${2 * s}`);
        } else if (m % 2 === 1) {
          a = win(`L${m - 1}-${2 * s - 1}`);
          b = win(`L${m - 1}-${2 * s}`);
        } else {
          const drop = j % 2 === 1 ? count - s + 1 : s;
          a = win(`L${m - 1}-${s}`);
          b = lose(`W${j + 1}-${drop}`);
        }
        const label = last ? (format === 'double_elimination' ? 'Losers final' : 'Losers qualification') : `Losers round ${m}`;
        add({ key: `L${m}-${s}`, bracket: 'losers', round: m, slot: s, label, order: m % 2 === 1 ? m : m + 0.5, a, b });
      }
    }
    if (format === 'double_elimination') {
      add({ key: 'GF', bracket: 'final', round: k + 1, slot: 1, label: 'Grand final', order: 5000, a: win(`W${k}-1`), b: win(`L${losersRounds}-1`) });
    } else {
      // Second chance: the qualifiers from both sides meet in a straight knockout, winners' qualifiers against losers'
      // qualifiers from the other half.
      const T = cutOf(size, opts.untilLast);
      const koRounds = Math.log2(T);
      const half = T / 2;
      for (let r = 1; r <= koRounds; r += 1) {
        const count = T / 2 ** r;
        for (let s = 1; s <= count; s += 1) {
          const a = r === 1 ? win(`W${R}-${s}`) : win(`K${r - 1}-${2 * s - 1}`);
          const b = r === 1 ? (losersRounds > 0 ? win(`L${losersRounds}-${half - s + 1}`) : BYE) : win(`K${r - 1}-${2 * s}`);
          add({ key: `K${r}-${s}`, bracket: 'main', round: R + r, slot: s, label: knockoutRoundLabel(koRounds - r, R + r), order: 1000 + r, a, b });
        }
      }
    }
  }

  // Third place: the two semi-final losers.
  if (opts.thirdPlace && format !== 'double_elimination') {
    const prefix = format === 'knockout' ? 'W' : 'K';
    const last = format === 'knockout' ? k : Math.log2(cutOf(size, opts.untilLast));
    if (last >= 2) {
      const finalNode = nodes.get(`${prefix}${last}-1`);
      add({
        key: '3P',
        bracket: 'third',
        round: finalNode?.round ?? last,
        slot: 2,
        label: 'Third place',
        order: (finalNode?.order ?? 0) - 0.25,
        a: lose(`${prefix}${last - 1}-1`),
        b: lose(`${prefix}${last - 1}-2`),
      });
    }
  }

  collapseByes(nodes);
  return number(nodes);
}

function cutOf(size: number, untilLast: number | undefined): number {
  const allowed = [];
  for (let t = 2; t <= size / 2; t *= 2) allowed.push(t);
  const want = untilLast ?? 8;
  // The nearest allowed cut at or below what was asked (never more than half the field).
  return [...allowed].reverse().find((t) => t <= want) ?? allowed[0] ?? 2;
}

/**
 * Remove matches a bye decides. The real player (or the earlier match that produces them) is routed straight to where
 * the winner would have gone, and a bye goes where the loser would have gone. Repeats until no bye is left, so a bye
 * in round 1 also clears the losers'-side match it would have fed.
 */
function collapseByes(nodes: Map<string, Node>): void {
  const consumers = (key: string, outcome: 'winner' | 'loser') => {
    const out: { node: Node; side: DrawSide }[] = [];
    for (const n of nodes.values()) {
      if (n.a.kind === 'from' && n.a.key === key && n.a.outcome === outcome) out.push({ node: n, side: 'a' });
      if (n.b.kind === 'from' && n.b.key === key && n.b.outcome === outcome) out.push({ node: n, side: 'b' });
    }
    return out;
  };
  for (let guard = 0; guard < 10_000; guard += 1) {
    const sorted = [...nodes.values()].sort((x, y) => x.order - y.order || x.slot - y.slot);
    const n = sorted.find((x) => x.a.kind === 'bye' || x.b.kind === 'bye');
    if (!n) return;
    const through = n.a.kind === 'bye' ? n.b : n.a;
    for (const c of consumers(n.key, 'winner')) c.node[c.side] = through;
    for (const c of consumers(n.key, 'loser')) c.node[c.side] = BYE;
    nodes.delete(n.key);
  }
}

function number(nodes: Map<string, Node>): DrawMatch[] {
  const bracketRank: Record<DrawBracket, number> = { main: 0, losers: 1, third: 2, final: 3 };
  const sorted = [...nodes.values()].sort((x, y) => x.order - y.order || bracketRank[x.bracket] - bracketRank[y.bracket] || x.slot - y.slot);
  const noOf = new Map(sorted.map((n, i) => [n.key, i + 1]));
  const out: DrawMatch[] = sorted.map((n) => ({
    matchNo: noOf.get(n.key) as number,
    bracket: n.bracket,
    round: n.round,
    slot: n.slot,
    label: n.label,
    a: toSource(n.a, noOf),
    b: toSource(n.b, noOf),
    winnerTo: null,
    loserTo: null,
  }));
  const byNo = new Map(out.map((m) => [m.matchNo, m]));
  for (const m of out) {
    for (const side of ['a', 'b'] as const) {
      const src = m[side];
      if (src?.kind !== 'from') continue;
      const feeder = byNo.get(src.matchNo);
      if (!feeder) continue;
      if (src.outcome === 'winner') feeder.winnerTo = { matchNo: m.matchNo, side };
      else feeder.loserTo = { matchNo: m.matchNo, side };
    }
  }
  return out;
}

function toSource(s: Src, noOf: Map<string, number>): DrawSource | null {
  if (s.kind === 'seed') return s;
  if (s.kind === 'bye') return null;
  const n = noOf.get(s.key);
  return n ? { kind: 'from', matchNo: n, outcome: s.outcome } : null;
}

/** Entries known at the start: each match's seeded players, by match number. */
export function initialSides(plan: DrawMatch[]): Map<number, { a: string | null; b: string | null }> {
  return new Map(plan.map((m) => [m.matchNo, { a: m.a?.kind === 'seed' ? m.a.id : null, b: m.b?.kind === 'seed' ? m.b.id : null }]));
}

/** "Winner of #3" / "Loser of #5" / "Seed 4", for empty slots in the draw. */
export function sourceLabel(s: DrawSource | null): string {
  if (!s) return 'Bye';
  if (s.kind === 'seed') return `Seed ${s.seed}`;
  return `${s.outcome === 'winner' ? 'Winner' : 'Loser'} of #${s.matchNo}`;
}

/** Whether a finished match ends the event: it sends its winner nowhere and it isn't the third-place match. */
export function isDecider(m: { bracket: DrawBracket | string | null; winnerTo: DrawTarget | null }): boolean {
  return !m.winnerTo && m.bracket !== 'third' && m.bracket !== 'losers';
}

// --- Seeding --------------------------------------------------------------------------------------------------------

export const SEEDING_METHODS = ['random', 'rating', 'manual'] as const;
export type SeedingMethod = (typeof SEEDING_METHODS)[number];
export const SEEDING_LABELS: Record<SeedingMethod, string> = {
  random: 'Random draw',
  rating: 'By rating',
  manual: 'Set the order yourself',
};

/**
 * The seed list, best first.
 * - random: a fair shuffle; the `protectedSeeds` strongest (by rating, then entry order) are kept as seeds 1..N so
 *   they can't meet early.
 * - rating: strongest first (ties keep entry order).
 * - manual: exactly the order given; unknown or missing ids keep their entry order at the end.
 */
export function seedEntries(
  entryIds: string[],
  method: SeedingMethod,
  opts: { ratings?: Map<string, number>; manual?: string[]; protectedSeeds?: number; random?: () => number } = {},
): string[] {
  const rnd = opts.random ?? Math.random;
  const byRating = [...entryIds].sort((x, y) => (opts.ratings?.get(y) ?? 0) - (opts.ratings?.get(x) ?? 0));
  if (method === 'rating') return byRating;
  if (method === 'manual') {
    const set = new Set(entryIds);
    const first = (opts.manual ?? []).filter((id, i, all) => set.has(id) && all.indexOf(id) === i);
    return [...first, ...entryIds.filter((id) => !first.includes(id))];
  }
  const keep = Math.max(0, Math.min(opts.protectedSeeds ?? 0, entryIds.length));
  const top = byRating.slice(0, keep);
  const rest = entryIds.filter((id) => !top.includes(id));
  for (let i = rest.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    [rest[i], rest[j]] = [rest[j] as string, rest[i] as string];
  }
  return [...top, ...rest];
}
