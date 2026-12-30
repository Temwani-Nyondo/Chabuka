import type { PoolEventView, PoolMatchView, PoolRankingView, PoolTableRow } from './pool';
import { givenNote } from './draw';

// What goes into a WhatsApp group: readable in the chat itself, with the link for the rest.

const MOST = 40;
export const poolLink = (id: string) => `${window.location.origin}/p/${id}`;
const known = (m: PoolMatchView) => !!m.entryA && !!m.entryB;
const list = (lines: string[]) => (lines.length > MOST ? [...lines.slice(0, MOST), `and ${lines.length - MOST} more`] : lines);
const post = (v: PoolEventView, what: string, lines: string[]) => [`*${v.name}*: ${what}`, ...list(lines), '', poolLink(v.id)].join('\n');
const no = (m: PoolMatchView) => (m.matchNo != null ? `#${m.matchNo} ` : '');

export function drawText(v: PoolEventView): string {
  const open = v.matches.filter((m) => known(m) && m.status === 'scheduled').sort((x, y) => x.round - y.round || (x.matchNo ?? x.slot) - (y.matchNo ?? y.slot));
  const first = open[0]?.round;
  const day = (m: PoolMatchView) => (v.settings.roundEveryDays && m.startsAt ? ` (${new Date(m.startsAt).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })})` : '');
  return post(v, v.settings.format === 'round_robin' ? 'next matches' : 'the draw', open.filter((m) => m.round === first).map((m) => `${no(m)}${m.a} v ${m.b}${day(m)}`));
}

export function resultsText(v: PoolEventView): string {
  const done = v.matches.filter((m) => m.status === 'finished').sort((x, y) => (y.matchNo ?? y.round * 1000 + y.slot) - (x.matchNo ?? x.round * 1000 + x.slot));
  return post(v, 'results', done.map((m) => {
    const [w, l, a, b] = m.winner === 'b' ? [m.b, m.a, m.framesB, m.framesA] : [m.a, m.b, m.framesA, m.framesB];
    return m.kind === 'walkover' ? `${no(m)}${w} beat ${l} (walkover)` : `${no(m)}${w} beat ${l} ${a}-${b}${givenNote(m.kind) ? ' (retired)' : ''}`;
  }));
}

export const tableText = (v: PoolEventView, rows: PoolTableRow[]): string => post(v, 'the table', rows.map((r, i) => `${i + 1}. ${r.name}: won ${r.won}, lost ${r.lost}, frames ${r.framesFor}-${r.framesAgainst}`));

export const inviteText = (v: PoolEventView, when: string): string =>
  [`*${v.name}*`, [when, v.location ?? v.area].filter(Boolean).join(', '), v.settings.prizes ? `Prizes: ${v.settings.prizes}` : '', 'Enter here:', poolLink(v.id)].filter(Boolean).join('\n');

export const rankingText = (v: PoolRankingView): string =>
  [`*${v.name}*: the ranking`, ...list(v.rows.map((r) => `${r.rank}. ${r.name}: ${r.total}`)), '', `${window.location.origin}/pool/ranking/${v.id}`].join('\n');
