import { knockoutWinner, roundName } from '@chabuka/shared';
import type { Fixture, Team } from '@chabuka/shared';
import type { PoolMatchView } from './pool';

// One draw model for every sport: team fixtures and pool matches both become DrawBoxes, so the draw view, the day board
// and the TV page show the same thing whatever is being played.

export interface DrawSideView {
  id: string;
  name: string;
  /** Team crest or player photo. */
  src?: string | null;
  /** The team's kit colour, when it has one. */
  kit?: string | null;
  seed?: number | null;
}

export interface DrawBox {
  id: string;
  matchNo: number | null;
  bracket: 'main' | 'losers' | 'final' | 'third';
  round: number;
  /** Place in its round, top to bottom (a match added late sits where it belongs). */
  slot?: number;
  label: string;
  a: DrawSideView | null;
  b: DrawSideView | null;
  /** "Winner of #3" style placeholders while a side is unknown. */
  aWaiting: string;
  bWaiting: string;
  scoreA: number | null;
  scoreB: number | null;
  winner: 'a' | 'b' | null;
  status: string;
  live: boolean;
  loserTo: number | null;
  winnerTo: number | null;
  court: string | null;
  startsAt: string | null;
  mine: boolean;
  note?: string | null;
}

type Target = { matchNo: number; side: 'a' | 'b' } | null | undefined;

/** "Winner of #n" / "Loser of #n" for each empty side, from the routes of the other matches. */
function feeders(rows: { matchNo: number | null; winnerTo: Target; loserTo: Target }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of rows) {
    if (r.matchNo == null) continue;
    if (r.winnerTo) out.set(`${r.winnerTo.matchNo}:${r.winnerTo.side}`, `Winner of #${r.matchNo}`);
    if (r.loserTo) out.set(`${r.loserTo.matchNo}:${r.loserTo.side}`, `Loser of #${r.matchNo}`);
  }
  return out;
}

export function boxesFromFixtures(
  fixtures: Fixture[],
  teams: Map<string, Team>,
  opts: { mine?: string[]; seeds?: Map<string, number>; courts?: Map<string, string>; live?: Set<string> } = {},
): DrawBox[] {
  const ko = fixtures.filter((f) => f.stage === 'knockout');
  const rounds = ko.length ? Math.max(...ko.map((f) => f.round ?? 1)) : 0;
  const feed = feeders(ko.map((f) => ({ matchNo: f.match_no ?? null, winnerTo: f.winner_to, loserTo: f.loser_to })));
  const side = (id: string | null): DrawSideView | null => {
    if (!id) return null;
    const t = teams.get(id);
    return { id, name: t?.name ?? 'Team', src: t?.logo_url ?? null, kit: (t as { kit_colour?: string | null } | undefined)?.kit_colour ?? null, seed: opts.seeds?.get(id) ?? null };
  };
  return ko.map((f) => {
    const w = knockoutWinner(f);
    const no = f.match_no ?? null;
    return {
      id: f.id,
      matchNo: no,
      bracket: (f.bracket ?? 'main') as DrawBox['bracket'],
      round: f.round ?? 1,
      label: f.round_label ?? roundName(f.round ?? 1, rounds),
      a: side(f.home_team_id),
      b: side(f.away_team_id),
      aWaiting: (no != null && feed.get(`${no}:a`)) || 'To be decided',
      bWaiting: (no != null && feed.get(`${no}:b`)) || 'To be decided',
      scoreA: f.status === 'finished' ? f.home_score ?? null : null,
      scoreB: f.status === 'finished' ? f.away_score ?? null : null,
      winner: w ? (w === f.home_team_id ? 'a' : 'b') : null,
      status: f.status,
      live: opts.live?.has(f.id) ?? false,
      loserTo: f.loser_to?.matchNo ?? null,
      winnerTo: f.winner_to?.matchNo ?? null,
      court: f.court_id ? opts.courts?.get(f.court_id) ?? null : f.venue_name ?? null,
      startsAt: f.starts_at ?? null,
      mine: !!opts.mine?.some((m) => m === f.home_team_id || m === f.away_team_id),
      note: f.status === 'finished' && f.home_score === f.away_score && w ? 'Won on penalties' : null,
    };
  });
}

export const givenNote = (kind: string | null | undefined): string | null => (kind === 'walkover' ? 'Walkover' : kind === 'retired' ? 'Other player retired' : null);
/** "Mutale starts on 2", when one side has a start. */
export const startNote = (m: { a: string | null; b: string | null; startA?: number; startB?: number }): string | null => (m.startA ? `${m.a} starts on ${m.startA}` : m.startB ? `${m.b} starts on ${m.startB}` : null);

export function boxesFromPool(matches: PoolMatchView[], entries: { id: string; name: string; seed: number | null }[]): DrawBox[] {
  const ko = matches.filter((m) => m.stage === 'knockout');
  const byId = new Map(entries.map((e) => [e.id, e]));
  const feed = feeders(ko.map((m) => ({ matchNo: m.matchNo ?? null, winnerTo: m.winnerTo, loserTo: m.loserTo })));
  const side = (id: string | null | undefined, name: string): DrawSideView | null => (id ? { id, name, seed: byId.get(id)?.seed ?? null } : null);
  return ko.map((m) => {
    const no = m.matchNo ?? null;
    const played = m.status === 'finished';
    return {
      id: m.id,
      matchNo: no,
      bracket: (m.bracket ?? 'main') as DrawBox['bracket'],
      round: m.round,
      slot: m.slot,
      label: m.roundName,
      a: side(m.entryA, m.a),
      b: side(m.entryB, m.b),
      aWaiting: (no != null && feed.get(`${no}:a`)) || 'To be decided',
      bWaiting: (no != null && feed.get(`${no}:b`)) || 'To be decided',
      scoreA: played ? m.framesA : null,
      scoreB: played ? m.framesB : null,
      winner: played ? m.winner : null,
      status: m.status,
      live: !!m.startedAt && !played,
      loserTo: m.loserTo?.matchNo ?? null,
      winnerTo: m.winnerTo?.matchNo ?? null,
      court: m.court ?? m.table ?? null,
      startsAt: m.startsAt ?? null,
      mine: m.mine,
      note: givenNote(m.kind) ?? startNote(m),
    };
  });
}

/** Whether the draw has a second (losers') bracket, which changes the layout to centre-out. */
export function hasLosersBracket(boxes: DrawBox[]): boolean {
  return boxes.some((b) => b.bracket === 'losers');
}

export interface DrawColumn {
  key: string;
  label: string;
  side: 'losers' | 'main';
  boxes: DrawBox[];
}

/**
 * Columns in reading order. Single knockout: rounds left to right. With a losers' bracket the layout is centre-out:
 * losers' rounds on the left (latest furthest out), round 1 in the middle, winners' rounds and the finals to the right.
 */
export function drawColumns(boxes: DrawBox[]): DrawColumn[] {
  const sort = (list: DrawBox[]) => [...list].sort((x, y) => (x.slot != null && y.slot != null && x.slot !== y.slot && x.bracket === y.bracket ? x.slot - y.slot : (x.matchNo ?? 0) - (y.matchNo ?? 0)));
  const byRound = (list: DrawBox[]) => {
    const map = new Map<number, DrawBox[]>();
    for (const b of list) map.set(b.round, [...(map.get(b.round) ?? []), b]);
    return [...map.entries()].sort((a, b) => a[0] - b[0]);
  };
  const main = byRound(boxes.filter((b) => b.bracket === 'main')).map(([r, list]) => ({
    key: `main-${r}`,
    label: list[0]?.label ?? `Round ${r}`,
    side: 'main' as const,
    boxes: sort(list),
  }));
  const losers = byRound(boxes.filter((b) => b.bracket === 'losers')).map(([r, list]) => ({
    key: `losers-${r}`,
    label: list[0]?.label ?? `Losers round ${r}`,
    side: 'losers' as const,
    boxes: sort(list),
  }));
  const finals = sort(boxes.filter((b) => b.bracket === 'final' || b.bracket === 'third'));
  const out: DrawColumn[] = [...losers.reverse(), ...main];
  if (finals.length) out.push({ key: 'finals', label: finals.find((b) => b.bracket === 'final')?.label ?? 'Final', side: 'main', boxes: finals });
  return out;
}

/** Order for a phone pager: the way the event is played (round 1 first), not the centre-out picture. */
export function pagerColumns(cols: DrawColumn[]): DrawColumn[] {
  return [...cols].sort((x, y) => Math.min(...x.boxes.map((b) => b.matchNo ?? 0)) - Math.min(...y.boxes.map((b) => b.matchNo ?? 0)));
}

export interface Podium {
  first: DrawSideView | null;
  second: DrawSideView | null;
  third: DrawSideView[];
}

/** Winners once the deciding match is played: champion, runner-up and third (third-place match, else both losing semi-finalists or the losers' final). */
export function podiumOf(boxes: DrawBox[]): Podium | null {
  const decider = boxes.find((b) => b.winnerTo == null && b.bracket !== 'third' && b.bracket !== 'losers' && b.winner);
  if (!decider || !decider.winner) return null;
  const won = (b: DrawBox) => (b.winner === 'a' ? b.a : b.b);
  const lost = (b: DrawBox) => (b.winner === 'a' ? b.b : b.a);
  const thirdMatch = boxes.find((b) => b.bracket === 'third' && b.winner);
  let third: DrawSideView[] = [];
  if (thirdMatch) third = [won(thirdMatch)].filter((x): x is DrawSideView => !!x);
  else {
    const feeders = boxes.filter((b) => b.winnerTo === decider.matchNo && b.winner);
    // Losers of the matches that fed the final, minus anyone who came back to play in it (double elimination).
    const inFinal = new Set([decider.a?.id, decider.b?.id]);
    const seen = new Set<string>();
    third = feeders.map(lost).filter((x): x is DrawSideView => !!x && !inFinal.has(x.id) && !seen.has(x.id) && !!seen.add(x.id));
  }
  return { first: won(decider), second: lost(decider), third };
}

/** A draw preview from the API (not saved yet) as boxes. */
export function boxesFromPreview(
  matches: { match_no: number; bracket: string; round: number; round_label: string; winner_to: Target; loser_to: Target; a: string | null; b: string | null; aName: string | null; bName: string | null }[],
  seeds: Map<string, number>,
): DrawBox[] {
  const feed = feeders(matches.map((m) => ({ matchNo: m.match_no, winnerTo: m.winner_to, loserTo: m.loser_to })));
  const side = (id: string | null, name: string | null): DrawSideView | null => (id ? { id, name: name ?? 'Entry', seed: seeds.get(id) ?? null } : null);
  return matches.map((m) => ({
    id: `preview-${m.match_no}`,
    matchNo: m.match_no,
    bracket: m.bracket as DrawBox['bracket'],
    round: m.round,
    label: m.round_label,
    a: side(m.a, m.aName),
    b: side(m.b, m.bName),
    aWaiting: feed.get(`${m.match_no}:a`) ?? 'To be decided',
    bWaiting: feed.get(`${m.match_no}:b`) ?? 'To be decided',
    scoreA: null,
    scoreB: null,
    winner: null,
    status: 'scheduled',
    live: false,
    loserTo: m.loser_to?.matchNo ?? null,
    winnerTo: m.winner_to?.matchNo ?? null,
    court: null,
    startsAt: null,
    mine: false,
  }));
}
