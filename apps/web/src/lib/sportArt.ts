// How a sport is drawn: a court, pitch or table where play has lines, the place seen from above where it does not, and
// a training bib for a sport with no drawing.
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

// Places without court lines are drawn from above, flat, on the same 100 x 60 grid. What matters sits between x 22 and
// x 78, so a square thumbnail keeps it.
const tree = (x: number, y: number, r: number) =>
  `<circle cx="${x + r * 0.35}" cy="${y + r * 0.45}" r="${r}" fill="#000" opacity=".22"/><circle cx="${x}" cy="${y}" r="${r}" fill="#1c4a28"/><circle cx="${x - r * 0.25}" cy="${y - r * 0.3}" r="${r * 0.55}" fill="#2f6b38"/>`;
const trees = (list: [number, number, number][]) => list.map(([x, y, r]) => tree(x, y, r)).join('');
const water = (d: string) => `<path d="${d}" fill="#2b6c93" stroke="#8fbfd6" stroke-width=".7"/>`;
const line = (d: string, stroke: string, width: number, more = '') => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" ${more}/>`;

function golf(): string {
  const fairway = 'M7 66C4 46 22 42 33 39C46 35 44 22 56 16C64 11 80 6 90 12C98 18 92 30 80 31C68 32 66 34 60 42C52 54 38 52 33 66Z';
  return (
    `<clipPath id="f"><path d="${fairway}"/></clipPath><path d="${fairway}" fill="#3f7d3c"/>` +
    `<g clip-path="url(#f)" stroke="#4a8b44" stroke-width="4.5">${[-20, -2, 16, 34, 52, 70, 88].map((x) => `<path d="M${x} 62L${x + 46} -2"/>`).join('')}</g>` +
    water('M62 46C66 40 76 42 82 40C92 38 98 46 92 53C86 60 72 56 66 55C60 54 59 50 62 46Z') +
    '<ellipse cx="73" cy="19" rx="13" ry="9.5" fill="#5fa653"/><ellipse cx="73" cy="19" rx="9.5" ry="6.8" fill="#74bb62"/>' +
    '<path d="M55 24C58 20 63 22 62 27C61 31 54 32 53 29C52 27 53 26 55 24Z" fill="#e6d29b"/><path d="M84 27C88 24 92 27 90 30C88 33 82 33 82 30C82 29 83 28 84 27Z" fill="#e6d29b"/>' +
    '<ellipse cx="74" cy="20.6" rx="1.7" ry="1" fill="#14351d"/><path d="M74 20.6L81 23.6" stroke="#000" stroke-opacity=".25" stroke-width=".9"/>' +
    '<path d="M74 20.6V6" stroke="#f4f4f0" stroke-width=".9" stroke-linecap="round"/><path d="M74.4 6L83 8.8L74.4 11.8Z" fill="#FFD60A"/>' +
    '<rect x="21" y="46" width="11" height="7" rx="2" transform="rotate(-22 26 49)" fill="#5fa653"/><circle cx="24.6" cy="47.2" r=".9" fill="#fff"/><circle cx="28.4" cy="51.4" r=".9" fill="#fff"/><circle cx="27.6" cy="49" r=".75" fill="#fff"/>' +
    line('M28 49C40 36 56 26 72 20', '#fff', 0.6, 'stroke-dasharray=".1 2.6" opacity=".8"') +
    trees([[10, 10, 5], [18, 6, 4], [24, 13, 5.5], [34, 8, 4], [40, 16, 3.2], [8, 24, 4], [16, 30, 3], [96, 4, 4.5], [95, 38, 4], [46, 56, 3.5], [40, 58, 4.5], [4, 40, 3.5]])
  );
}

function run(): string {
  const loop = 'M26 48C14 44 18 24 28 17C38 9 50 16 60 11C74 4 88 14 84 27C81 37 72 36 70 44C66 55 40 53 26 48Z';
  return (
    '<path d="M-2 34C12 30 18 58 30 62H-2Z" fill="#356a3c"/>' +
    water('M40 27C46 21 60 24 62 31C64 39 52 42 45 40C36 38 34 33 40 27Z') +
    line(loop, '#d9c9a3', 6) + line(loop, '#FFD60A', 1.5, 'stroke-dasharray="3.6 2.8"') +
    line('M-4 14C10 16 18 18 26 19M84 27C92 30 96 34 104 33', '#d9c9a3', 3) +
    '<g transform="rotate(14 27 48)"><rect x="24.6" y="43" width="4.8" height="10" fill="#fff"/><path d="M24.6 43h2.4v2.5h-2.4zM27 45.5h2.4V48H27zM24.6 48h2.4v2.5h-2.4zM27 50.5h2.4V53H27z" fill="#141414"/></g>' +
    [[28, 17], [60, 11], [84, 27]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.6" fill="#fff"/><circle cx="${x}" cy="${y}" r="1.2" fill="#141414"/>`).join('') +
    trees([[10, 8, 4.5], [17, 4, 3.5], [44, 4, 3], [38, 45, 2.6], [52, 45, 3.2], [58, 44, 2.4], [72, 27, 3.4], [68, 21, 2.6], [93, 12, 5], [88, 50, 4.5], [80, 55, 3.6], [95, 46, 3], [8, 27, 3.2], [33, 27, 2.4]])
  );
}

function walk(): string {
  const path = 'M-4 46C14 52 26 40 36 33S52 20 62 27S72 46 86 42S98 24 106 22';
  const bench = (x: number, y: number, turn: number) => `<g transform="rotate(${turn} ${x} ${y})"><rect x="${x - 3.2}" y="${y - 1}" width="6.4" height="2.2" rx=".4" fill="#8a5a35"/><rect x="${x - 3.2}" y="${y - 2.3}" width="6.4" height=".8" fill="#a97446"/></g>`;
  return (
    water('M58 42C66 37 76 46 72 53C68 60 52 59 50 52C49 47 52 45 58 42Z') +
    line(path, '#b7a57f', 8) + line(path, '#d8c79f', 6) + line('M36 33C34 22 38 12 32 -4', '#b7a57f', 5.6) + line('M36 33C34 22 38 12 32 -4', '#d8c79f', 4) +
    bench(47, 17.5, -28) + bench(76, 33.5, 12) + bench(24, 49, -18) +
    [[44, 46], [46, 49], [42, 50], [66, 17], [69, 15], [68, 19]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1" fill="#f2b8c6"/><circle cx="${x}" cy="${y}" r=".4" fill="#FFD60A"/>`).join('') +
    '<ellipse cx="61" cy="50" rx="1.8" ry="1.1" fill="#f4f4f0"/><ellipse cx="66" cy="53" rx="1.5" ry=".9" fill="#f4f4f0"/>' +
    trees([[12, 12, 7], [22, 22, 4.5], [8, 30, 4], [48, 6, 4], [56, 10, 5.5], [78, 9, 6.5], [90, 14, 4], [84, 55, 5.5], [95, 50, 4], [14, 57, 4], [36, 56, 5], [26, 6, 3]])
  );
}

function ride(): string {
  const road = 'M-4 52C18 56 30 44 36 36S46 20 58 20S72 34 82 32S96 14 106 8';
  const house = (x: number, y: number) => `<rect x="${x + 1}" y="${y + 1.2}" width="7" height="5" fill="#000" opacity=".22"/><rect x="${x}" y="${y}" width="7" height="2.5" fill="#c5603f"/><rect x="${x}" y="${y + 2.5}" width="7" height="2.5" fill="#a54a2d"/>`;
  return (
    '<path d="M-2 -2H34L22 30L-2 36Z" fill="#6c8b3c"/><path d="M34 -2H70L64 14L46 14L30 12Z" fill="#8d9046"/><path d="M70 -2H102V6L84 24L66 14Z" fill="#4f7c37"/>' +
    '<path d="M-2 56L30 46L44 62H-2Z" fill="#8d9046"/><path d="M38 40L70 36L78 62H46Z" fill="#6c8b3c"/><path d="M76 40L102 22V62H84Z" fill="#a08c47"/>' +
    `<g stroke="#000" stroke-opacity=".12" stroke-width=".8">${[2, 7, 12, 17].map((y) => `<path d="M36 ${y}H62"/>`).join('')}${[46, 50, 54, 58].map((y) => `<path d="M88 ${y}H102"/>`).join('')}</g>` +
    line(road, '#e9e6da', 9.4) + line(road, '#41454b', 8) + line(road, '#FFD60A', 0.8, 'stroke-dasharray="3 3"') +
    house(17, 18) + house(27, 23) + house(16, 29) + house(62, 45) +
    trees([[8, 10, 3.5], [44, 45, 3], [49, 50, 4], [70, 10, 3], [75, 6, 3.8], [90, 34, 3.4], [56, 33, 2.6], [96, 40, 2.8]])
  );
}

function hike(): string {
  const contour = (cx: number, cy: number, s: number) => `M${cx - 22 * s} ${cy}C${cx - 24 * s} ${cy - 14 * s} ${cx - 6 * s} ${cy - 20 * s} ${cx + 5 * s} ${cy - 15 * s}S${cx + 25 * s} ${cy - 6 * s} ${cx + 21 * s} ${cy + 6 * s}S${cx + 4 * s} ${cy + 19 * s} ${cx - 8 * s} ${cy + 14 * s}S${cx - 20 * s} ${cy + 10 * s} ${cx - 22 * s} ${cy}Z`;
  return (
    `<path d="${contour(66, 22, 1.5)}" fill="#4a5b37"/><path d="${contour(66, 21, 1.05)}" fill="#5f6b3e"/><path d="${contour(66, 20, 0.68)}" fill="#77764a"/><path d="${contour(66, 19, 0.36)}" fill="#928560"/>` +
    [1.85, 1.27, 0.86, 0.52].map((s) => line(contour(66, 21, s), '#e9e2c6', 0.35, 'opacity=".35"')).join('') +
    line(contour(8, 56, 0.9), '#e9e2c6', 0.35, 'opacity=".35"') + line(contour(8, 56, 1.4), '#e9e2c6', 0.35, 'opacity=".35"') +
    line('M-4 12C10 14 16 26 30 30S38 50 52 52S72 60 86 62', '#5d9cc0', 1.8) +
    line('M24 54C34 52 30 44 40 42S56 46 58 38S46 30 52 24S64 26 66 19', '#fff', 1.3, 'stroke-dasharray="2.6 2.2"') +
    '<circle cx="24" cy="54" r="2.8" fill="#FFD60A"/><circle cx="24" cy="54" r="1.1" fill="#141414"/>' +
    '<path d="M66 18.5V7" stroke="#fff" stroke-width=".9" stroke-linecap="round"/><path d="M66.4 7L74 9.6L66.4 12.4Z" fill="#FFD60A"/>' +
    trees([[14, 34, 3], [19, 38, 3.6], [12, 41, 2.8], [88, 46, 4], [93, 41, 3], [82, 50, 3.2], [40, 8, 2.8], [34, 12, 3.4], [45, 13, 2.4]])
  );
}

function swim(): string {
  const lanes = [10, 20, 30, 40, 50];
  const beads = (y: number) => line(`M4 ${y}H96`, '#eaf4f8', 0.5) + line(`M4 ${y}H96`, '#d64545', 1.7, 'stroke-dasharray=".1 2.4" stroke-dashoffset="0"') + line(`M24 ${y}H76`, '#f4f4f0', 1.7, 'stroke-dasharray=".1 2.4"');
  return (
    '<rect x="4" y="5" width="92" height="50" fill="#1583b5"/>' +
    [10, 20, 30, 40, 50].map((y) => `<path d="M14 ${y}H86M14 ${y - 2.2}V${y + 2.2}M86 ${y - 2.2}V${y + 2.2}" stroke="#0d4f70" stroke-width="1.5" fill="none"/>`).join('') +
    [15, 25, 35, 45].map(beads).join('') +
    lanes.map((y) => `<rect x=".8" y="${y - 2.2}" width="4.4" height="4.4" rx=".8" fill="#FFD60A"/><rect x="94.8" y="${y - 2.2}" width="4.4" height="4.4" rx=".8" fill="#FFD60A"/>`).join('') +
    line('M36 19.5C40 17.5 44 21.5 48 19.5M56 38.5C60 36.5 64 40.5 68 38.5M28 33C31 31.5 34 34.5 37 33', '#fff', 0.7, 'opacity=".45"')
  );
}

function athletics(): string {
  const ring = (i: number, attrs: string) => `<rect x="${12 + i}" y="${6 + i}" width="${76 - 2 * i}" height="${48 - 2 * i}" rx="${24 - i}" ${attrs}/>`;
  return (
    ring(0, 'fill="#b4522f"') +
    [0, 2.4, 4.8, 7.2, 9.6].map((i) => ring(i, 'fill="none" stroke="#fff" stroke-opacity=".8" stroke-width=".45"')).join('') +
    ring(9.8, 'fill="#3d8a48"') +
    '<path d="M50 16V44" stroke="#fff" stroke-opacity=".5" stroke-width=".4"/><circle cx="50" cy="30" r="5" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width=".4"/>' +
    '<path d="M58 44.4V54" stroke="#fff" stroke-width="1.4"/><path d="M58 44.4V54" stroke="#141414" stroke-width="1.4" stroke-dasharray="1.2 1.2"/>' +
    '<rect x="30" y="3" width="22" height="2.4" fill="#8f3f22"/><rect x="52" y="2" width="10" height="4.4" fill="#e6d29b"/>' +
    trees([[5, 6, 3.5], [95, 54, 3.5], [96, 8, 2.8], [4, 52, 2.8]])
  );
}

function chess(): string {
  let squares = '';
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) squares += `<rect x="${26 + c * 6}" y="${6 + r * 6}" width="6" height="6" fill="${(r + c) % 2 ? '#7a5a3c' : '#e8d9b8'}"/>`;
  const piece = (c: number, r: number, fill: string) => `<circle cx="${29 + c * 6}" cy="${9 + r * 6}" r="2.1" fill="${fill}"/>`;
  return (
    `<rect x="24" y="4" width="52" height="52" rx="1.5" fill="#4a3423"/>${squares}` +
    [[0, 0], [2, 1], [3, 2], [5, 1], [6, 0]].map(([c, r]) => piece(c!, r!, '#141414')).join('') +
    [[1, 7], [2, 5], [4, 4], [5, 6], [7, 7]].map(([c, r]) => piece(c!, r!, '#fff')).join('')
  );
}

/** Name test, ground colour (dark enough for white text) and the drawing. */
const OPEN_AIR: [RegExp, string, () => string][] = [
  [/swim/i, '#0b4a6b', swim],
  [/athlet|track|sprint/i, '#1f5233', athletics],
  [/cycl|bike|ride/i, '#3f6330', ride],
  [/hik|trail/i, '#33442c', hike],
  [/walk/i, '#31603a', walk],
  [/run|marathon|10k|5k/i, '#285434', run],
  [/golf/i, '#1f4d2b', golf],
  [/chess/i, '#2b211a', chess],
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
  return court ? FLOOR[court] : (openAirFor(sport)?.[1] ?? INK);
}

const openAirFor = (sport: string | null | undefined) => OPEN_AIR.find(([re]) => re.test(sport ?? ''));

const made = new Map<string, string>();

/** How a wide banner shows the drawing: a court or a place may be cropped, the bib is shown whole on black. */
export function bannerFit(sport: string | null | undefined, format?: string | null): string {
  return courtFor(sport, format) || openAirFor(sport) ? 'object-cover' : 'bg-[#141414] object-contain';
}

/**
 * The sport's drawing as an image address. `fill` stretches the whole court into the box (thumbnails);
 * otherwise it covers the box without distorting, cropping the edges (banners).
 */
export function sportBackdrop(sport: string | null | undefined, format?: string | null, fill = false): string {
  const court = courtFor(sport, format);
  const open = court ? undefined : openAirFor(sport);
  const key = `${court ?? open?.[0].source ?? 'bib'}:${fill}`;
  let url = made.get(key);
  if (!url) {
    const svg = court
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="1000" height="600" preserveAspectRatio="${fill ? 'none' : 'xMidYMid slice'}"><rect x="-50" y="-50" width="200" height="160" fill="${FLOOR[court]}"/><g fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="2">${COURTS[court].replace(/<(rect|path|circle|ellipse)/g, '<$1 vector-effect="non-scaling-stroke"')}</g></svg>`
      : open
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="1000" height="600" preserveAspectRatio="xMidYMid slice"><rect x="-50" y="-50" width="200" height="160" fill="${open[1]}"/>${open[2]()}</svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="1000" height="600" preserveAspectRatio="xMidYMid slice"><rect x="-50" y="-50" width="200" height="160" fill="${INK}"/><path transform="translate(28 8) scale(.69)" d="${BIB_PATH}" fill="${BIB_YELLOW}"/></svg>`;
    url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29')}`;
    made.set(key, url);
  }
  return url;
}
