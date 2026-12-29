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

// Running, walking, riding and hiking are a single solid figure, the way a road sign says it: white on the sport's colour,
// and bib yellow on black in dark mode. Thick round-ended limbs on a 100 x 100 grid.
const limb = (d: string, width: number) => `<path d="${d}" fill="none" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
const head = (x: number, y: number) => `<circle cx="${x}" cy="${y}" r="8" stroke="none"/>`;
const wheel = (x: number) => limb(`M${x - 17} 71a17 17 0 1 0 34 0a17 17 0 1 0-34 0`, 5);
const FIGURES: [RegExp, string, string][] = [
  [/cycl|bike|ride/i, '#0B6672', wheel(24) + wheel(76) + limb('M24 71L40 49H66L50 71H24M50 71L38 44M33 44H43M76 71L65 42H73', 4.5) + head(66, 16) + limb('M57 27L40 43', 12) + limb('M57 29L63 40L72 43', 6.5) + limb('M40 43L57 54L50 70', 8.5)],
  [/hik|trail/i, '#4a5b37', head(58, 13) + limb('M52 29L47 53', 13) + limb('M43 30C34 30 31 39 34 49', 12) + limb('M54 33L64 46L74 46', 7.5) + limb('M74 40L82 89', 4) + limb('M47 53L60 69L62 89', 10) + limb('M47 53L40 70L27 87', 10)],
  [/walk/i, '#17713F', head(53, 13) + limb('M50 29L48 53', 13) + limb('M48 32L38 44L34 55', 7.5) + limb('M52 32L60 45L70 51', 7.5) + limb('M48 53L60 68L66 88', 10) + limb('M48 53L43 70L30 88', 10)],
  [/run|marathon|10k|5k/i, '#AD431C', head(64, 14) + limb('M55 30L43 52', 13) + limb('M53 32L38 33L30 46', 7.5) + limb('M56 33L66 46L80 42', 7.5) + limb('M43 52L60 63L56 86', 10) + limb('M43 52L32 70L12 72', 10)],
];

const figureFor = (sport: string | null | undefined) => FIGURES.find(([re]) => re.test(sport ?? ''));
const isDark = () => typeof document !== 'undefined' && document.documentElement.dataset['theme'] === 'dark';

/** No viewBox of its own, so it takes the shape of its box and the figure is never cropped, however wide the banner. */
function figureSvg(colour: string, figure: string, behindText: boolean): string {
  const [ground, ink] = isDark() ? [INK, BIB_YELLOW] : [colour, '#fff'];
  return `<svg xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="${ground}"/><svg y="12%" width="96%" x="2%" height="76%" viewBox="0 0 100 100" preserveAspectRatio="${behindText ? 'xMaxYMid' : 'xMidYMid'} meet"><g fill="${ink}" stroke="${ink}"${behindText ? ' opacity=".4"' : ''}>${figure}</g></svg></svg>`;
}

/** Name test, ground colour (dark enough for white text) and the drawing. */
const OPEN_AIR: [RegExp, string, () => string][] = [
  [/swim/i, '#0b4a6b', swim],
  [/athlet|track|sprint/i, '#1f5233', athletics],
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
  if (court) return FLOOR[court];
  const figure = figureFor(sport);
  if (figure) return isDark() ? INK : figure[1];
  return openAirFor(sport)?.[1] ?? INK;
}

const openAirFor = (sport: string | null | undefined) => OPEN_AIR.find(([re]) => re.test(sport ?? ''));

const made = new Map<string, string>();

/** How a wide banner shows the drawing: a court or a place may be cropped, the bib is shown whole on black. */
export function bannerFit(sport: string | null | undefined, format?: string | null): string {
  return courtFor(sport, format) || figureFor(sport) || openAirFor(sport) ? 'object-cover' : 'bg-[#141414] object-contain';
}

/**
 * The sport's drawing as an image address. `fill` stretches the whole court into the box (thumbnails);
 * otherwise it covers the box without distorting, cropping the edges (banners). `behindText` is for a banner with a
 * title written on it: a figure stands to the right and faded, out of the words' way.
 */
export function sportBackdrop(sport: string | null | undefined, format?: string | null, fill = false, behindText = false): string {
  const court = courtFor(sport, format);
  const figure = court ? undefined : figureFor(sport);
  const open = court || figure ? undefined : openAirFor(sport);
  const key = `${court ?? figure?.[0].source ?? open?.[0].source ?? 'bib'}:${fill}:${figure ? `${isDark()}:${behindText}` : ''}`;
  let url = made.get(key);
  if (!url) {
    const svg = figure
      ? figureSvg(figure[1], figure[2], behindText)
      : court
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="1000" height="600" preserveAspectRatio="${fill ? 'none' : 'xMidYMid slice'}"><rect x="-50" y="-50" width="200" height="160" fill="${FLOOR[court]}"/><g fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="2">${COURTS[court].replace(/<(rect|path|circle|ellipse)/g, '<$1 vector-effect="non-scaling-stroke"')}</g></svg>`
      : open
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="1000" height="600" preserveAspectRatio="xMidYMid slice"><rect x="-50" y="-50" width="200" height="160" fill="${open[1]}"/>${open[2]()}</svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="1000" height="600" preserveAspectRatio="xMidYMid slice"><rect x="-50" y="-50" width="200" height="160" fill="${INK}"/><path transform="translate(28 8) scale(.69)" d="${BIB_PATH}" fill="${BIB_YELLOW}"/></svg>`;
    url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29')}`;
    made.set(key, url);
  }
  return url;
}
