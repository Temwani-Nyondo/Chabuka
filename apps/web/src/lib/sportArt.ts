// How a sport is drawn: a court, pitch or table where play has lines, a training bib where it does not.
// The drawings are made here as pictures, so there is nothing to download and no photo of a place that isn't real.

export const INK = '#141414';
export const BIB_YELLOW = '#FFD60A';
/** The bib outline, on a 64 x 64 grid. */
export const BIB_PATH = 'M9 3H21C21 10 25.5 14 32 14S43 10 43 3H55V13C55 19 57 22 61 24V57A4 4 0 0 1 57 61H7A4 4 0 0 1 3 57V24C7 22 9 19 9 13Z';

const EDGE = '<rect x="3" y="3" width="94" height="54"/>';
// Each on a 100 x 60 grid.
const COURTS = {
  football: `${EDGE}<path d="M50 3V57M3 15H18V45H3M97 15H82V45H97M3 23H9V37H3M97 23H91V37H97M18 24A8 8 0 0 1 18 36M82 24A8 8 0 0 0 82 36"/><circle cx="50" cy="30" r="9"/>`,
  futsal: `${EDGE}<path d="M50 3V57M3 14A13 13 0 0 1 16 27V33A13 13 0 0 1 3 46M97 14A13 13 0 0 0 84 27V33A13 13 0 0 0 97 46"/><circle cx="50" cy="30" r="8"/>`,
  basketball: `${EDGE}<path d="M50 3V57M3 21H22V39H3M97 21H78V39H97M22 21A9 9 0 0 1 22 39M78 21A9 9 0 0 0 78 39M3 7H12A23 23 0 0 1 12 53H3M97 7H88A23 23 0 0 0 88 53H97"/><circle cx="50" cy="30" r="7"/>`,
  netball: `${EDGE}<path d="M34.3 3V57M65.7 3V57M3 14A16 16 0 0 1 3 46M97 14A16 16 0 0 0 97 46"/><circle cx="50" cy="30" r="3"/>`,
  tennis: `${EDGE}<path d="M3 10H97M3 50H97M27 10V50M73 10V50M27 30H73M50 1V59"/>`,
  padel: `${EDGE}<path d="M50 1V59M18 3V57M82 3V57M18 30H82"/>`,
  volleyball: `${EDGE}<path d="M50 0V60M35 3V57M65 3V57"/>`,
  badminton: `${EDGE}<path d="M3 8H97M3 52H97M9 3V57M91 3V57M37 3V57M63 3V57M3 30H37M63 30H97M50 0V60"/>`,
  hockey: `${EDGE}<path d="M50 3V57M27 3V57M73 3V57M3 13A15 15 0 0 1 18 28V32A15 15 0 0 1 3 47M97 13A15 15 0 0 0 82 28V32A15 15 0 0 0 97 47"/>`,
  rugby: `${EDGE}<path d="M12 3V57M88 3V57M30 3V57M70 3V57M50 3V57M41 3V57M59 3V57"/>`,
  cricket: '<ellipse cx="50" cy="30" rx="47" ry="27"/><ellipse cx="50" cy="30" rx="28" ry="17"/><rect x="39" y="26.5" width="22" height="7"/><path d="M43 24.5V35.5M57 24.5V35.5"/>',
  tabletennis: '<rect x="12" y="10" width="76" height="40"/><path d="M50 6V54M12 30H88"/>',
  pool: '<rect x="8" y="7" width="84" height="46" rx="4"/><rect x="13" y="12" width="74" height="36"/><path d="M31 12V48"/><g fill="#fff"><circle cx="13" cy="12" r="2.6"/><circle cx="50" cy="11" r="2.4"/><circle cx="87" cy="12" r="2.6"/><circle cx="13" cy="48" r="2.6"/><circle cx="50" cy="49" r="2.4"/><circle cx="87" cy="48" r="2.6"/><circle cx="66" cy="30" r="1.6"/></g>',
} as const;

export type Court = keyof typeof COURTS;

// Sports without a court get their own drawing, in the bib's yellow on black: a route, a climb, a hole, a track.
const OPEN_AIR: [RegExp, string][] = [
  [/swim/i, '<path d="M3 12H97M3 24H97M3 36H97M3 48H97" stroke-dasharray="5 4"/><path d="M8 3V57M92 3V57"/>'],
  [/athlet|track|sprint/i, '<rect x="8" y="8" width="84" height="44" rx="22"/><rect x="16" y="16" width="68" height="28" rx="14"/><rect x="24" y="24" width="52" height="12" rx="6"/>'],
  [/cycl|bike|ride|hik|trail/i, '<path d="M3 50L20 38L30 44L48 18L58 30L68 24L82 40L97 34"/><path d="M3 55H97" stroke-dasharray="2 5"/>'],
  [/run|walk|marathon|10k|5k/i, '<path d="M8 50C24 50 14 28 34 28S46 46 62 46S66 12 90 12" stroke-dasharray="7 5"/><circle cx="8" cy="50" r="4"/><circle cx="90" cy="12" r="4"/>'],
  [/golf/i, '<path d="M14 50C6 38 24 30 40 34S58 14 76 10S96 22 88 30S66 34 58 46S22 62 14 50Z"/><path d="M76 24V8L86 12L76 15"/><circle cx="20" cy="47" r="2"/>'],
  [/chess/i, '<rect x="26" y="6" width="48" height="48"/><path d="M38 6V54M50 6V54M62 6V54M26 18H74M26 30H74M26 42H74"/>'],
];

const FLOOR: Record<Court, string> = {
  football: '#17713F', rugby: '#17713F', cricket: '#17713F',
  futsal: '#AD431C', basketball: '#AD431C', volleyball: '#AD431C',
  netball: '#5B2BB0', badminton: '#5B2BB0',
  tennis: '#0B6672', padel: '#0B6672', hockey: '#0B6672', pool: '#0B6672',
  tabletennis: '#1B3FD8',
};

// Order matters: "table tennis" before "tennis", "futsal" before "5-a-side" football.
const MATCH: [RegExp, Court][] = [
  [/table.?tennis|ping.?pong/i, 'tabletennis'],
  [/pool|billiard|snooker/i, 'pool'],
  [/futsal/i, 'futsal'],
  [/basket|3x3|5v5/i, 'basketball'],
  [/netball/i, 'netball'],
  [/padel/i, 'padel'],
  [/tennis/i, 'tennis'],
  [/volley/i, 'volleyball'],
  [/badminton|squash/i, 'badminton'],
  [/hockey/i, 'hockey'],
  [/rugby/i, 'rugby'],
  [/cricket/i, 'cricket'],
  [/football|soccer|a.?side/i, 'football'],
];
// Never a court, whatever else the name says.
const NO_COURT = /run|marathon|hik|trail|cycl|bike|ride|golf|swim|athlet|chess|walk/i;

/** The court for a sport, or null where it is shown with a bib (running, golf, a sport with no drawing yet). */
export function courtFor(sport: string | null | undefined, format?: string | null): Court | null {
  const name = sport ?? '';
  if (NO_COURT.test(name)) return null;
  return MATCH.find(([re]) => re.test(name))?.[1] ?? (name ? null : (MATCH.find(([re]) => re.test(format ?? ''))?.[1] ?? null));
}

export function floorFor(sport: string | null | undefined, format?: string | null): string {
  const court = courtFor(sport, format);
  return court ? FLOOR[court] : INK;
}

const made = new Map<string, string>();

/** How a wide banner shows the drawing: a court may be cropped, a route or hole is shown whole on black. */
export function bannerFit(sport: string | null | undefined, format?: string | null): string {
  return courtFor(sport, format) ? 'object-cover' : 'bg-[#141414] object-contain';
}

/**
 * The sport's drawing as an image address. `fill` stretches the whole court into the box (thumbnails);
 * otherwise it covers the box without distorting, cropping the edges (banners).
 */
export function sportBackdrop(sport: string | null | undefined, format?: string | null, fill = false): string {
  const court = courtFor(sport, format);
  const open = court ? undefined : OPEN_AIR.find(([re]) => re.test(sport ?? ''));
  const key = `${court ?? open?.[0].source ?? 'bib'}:${fill}`;
  let url = made.get(key);
  if (!url) {
    const svg = court
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="1000" height="600" preserveAspectRatio="${fill ? 'none' : 'xMidYMid slice'}"><rect x="-50" y="-50" width="200" height="160" fill="${FLOOR[court]}"/><g fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="2">${COURTS[court].replace(/<(rect|path|circle|ellipse)/g, '<$1 vector-effect="non-scaling-stroke"')}</g></svg>`
      : open
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="1000" height="600" preserveAspectRatio="${fill ? 'none' : 'xMidYMid slice'}"><rect x="-50" y="-50" width="200" height="160" fill="${INK}"/><g fill="none" stroke="${BIB_YELLOW}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${open[1].replace(/<(rect|path|circle)/g, '<$1 vector-effect="non-scaling-stroke"')}</g></svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="1000" height="600" preserveAspectRatio="xMidYMid slice"><rect x="-50" y="-50" width="200" height="160" fill="${INK}"/><path transform="translate(28 8) scale(.69)" d="${BIB_PATH}" fill="${BIB_YELLOW}"/></svg>`;
    url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29')}`;
    made.set(key, url);
  }
  return url;
}
