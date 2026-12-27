import { forwardRef } from 'react';
import type { ReactNode } from 'react';
import type { RouteMap } from './routeMap';
import { MAP_CREDIT } from './routeMap';

// Race posters drawn as SVG, in three designed layouts, in the race's own colours. The same SVG is the preview on screen
// and, rasterised in the browser (exportPoster.ts), the PNG the organiser shares. Sizes: square 1080x1080, story
// 1080x1920. Fonts are embedded on export so the PNG looks the same on every phone.

export type PosterKind = 'start' | 'pack' | 'route';
export type PosterLayout = 'bold' | 'clean' | 'split';
export type PosterSize = 'square' | 'story';

export interface PosterData {
  raceName: string;
  year: string | null;
  logo: string | null; // data URL
  primary: string;
  accent: string;
  sponsors: { name: string; logo: string | null }[]; // logos as data URLs
  rows: { label: string; time: string }[];
  gatesOpen: string | null;
  lateNote: string | null;
  pack: { weekday: string; day: string; month: string; from: string; to: string; place: string; note: string | null } | null;
  /** The route poster: one distance's course on a map (or the organiser's own map image). */
  route?: { title: string; subtitle: string | null; map: RouteMap | null; ownImage: string | null } | null;
  /** Lines the organiser may rewrite before downloading. */
  headline: { script: string; block: string };
  footer: string | null;
}

export const SIZES: Record<PosterSize, { w: number; h: number }> = { square: { w: 1080, h: 1080 }, story: { w: 1080, h: 1920 } };
export const FONT_FAMILIES = { display: 'Montserrat', script: 'Kaushan Script', body: 'Inter' };

// --- colour helpers ----------------------------------------------------------------------------------------------------
function hexToRgb(h: string) {
  const n = parseInt(h.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function mix(a: string, b: string, t: number) {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  const c = (k: 'r' | 'g' | 'b') => Math.round(x[k] + (y[k] - x[k]) * t).toString(16).padStart(2, '0');
  return `#${c('r')}${c('g')}${c('b')}`;
}
/** Dark or light text, whichever reads better on this colour. */
function ink(bg: string) {
  const { r, g, b } = hexToRgb(bg);
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#14181F' : '#FFFFFF';
}
/** Shrinks a font size for long text so it keeps to the given width (approximate glyph width). */
function fit(text: string, maxWidth: number, size: number, ratio = 0.68) {
  const est = text.length * size * ratio;
  return est > maxWidth ? Math.max(18, Math.floor(maxWidth / (text.length * ratio))) : size;
}

const D = FONT_FAMILIES.display;
const S = FONT_FAMILIES.script;
const B = FONT_FAMILIES.body;

// --- shared pieces -----------------------------------------------------------------------------------------------------
function Chevrons({ x, y, color, scale = 1 }: { x: number; y: number; color: string; scale?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`} fill="none" stroke={color} strokeWidth={7} strokeLinecap="round" strokeLinejoin="round">
      <polyline points="0,0 34,22 0,44" />
      <polyline points="26,0 60,22 26,44" opacity={0.75} />
      <polyline points="52,0 86,22 52,44" opacity={0.5} />
    </g>
  );
}

/** The ragged-edged label tag from the samples (torn paper on the left). */
function Tag({ x, y, w, h, color, children }: { x: number; y: number; w: number; h: number; color: string; children: ReactNode }) {
  const teeth = 9;
  const pts: string[] = [`${x + 18},${y}`, `${x + w},${y + 4}`, `${x + w - 10},${y + h / 2}`, `${x + w},${y + h - 4}`, `${x + 18},${y + h}`];
  for (let i = teeth; i >= 0; i--) pts.push(`${x + (i % 2 ? 0 : 14)},${y + (h * i) / teeth}`);
  return (
    <g>
      <polygon points={pts.join(' ')} fill={color} />
      {children}
    </g>
  );
}

function Logo({ src, x, y, size, ring }: { src: string | null; x: number; y: number; size: number; ring: string }) {
  if (!src) return null;
  return (
    <g>
      <circle cx={x + size / 2} cy={y + size / 2} r={size / 2 + 6} fill={ring} />
      <clipPath id={`clip-logo-${x}-${y}`}>
        <circle cx={x + size / 2} cy={y + size / 2} r={size / 2} />
      </clipPath>
      <image href={src} x={x} y={y} width={size} height={size} preserveAspectRatio="xMidYMid slice" clipPath={`url(#clip-logo-${x}-${y})`} />
    </g>
  );
}

/** The race's name set as a wordmark: bold name, accent year, chevrons. */
function Wordmark({ name, year, x, y, color, accent, align = 'end', size = 64, maxWidth = 470 }: { name: string; year: string | null; x: number; y: number; color: string; accent: string; align?: 'start' | 'end'; size?: number; maxWidth?: number }) {
  const words = name.toUpperCase().split(/\s+/);
  // Two lines, or three for a long name in a narrow space; the last is in the accent colour.
  const count = maxWidth < 400 && name.length > 22 ? 3 : 2;
  const perLine = Math.ceil(name.length / count);
  const lines: string[] = [];
  for (const word of words) {
    const last = lines[lines.length - 1];
    if (last !== undefined && (lines.length === count || last.length + 1 + word.length <= perLine)) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  if (lines.length === 1 && words.length > 1) lines.splice(0, 1, words.slice(0, Math.ceil(words.length / 2)).join(' '), words.slice(Math.ceil(words.length / 2)).join(' '));
  // The heavy italic capitals run wider than the other text on the poster.
  const sizes = lines.map((line) => fit(line, maxWidth, size, 0.8));
  const ys = sizes.map((_, i) => y + sizes.slice(1, i + 1).reduce((sum, v) => sum + v * 0.95, 0));
  return (
    <g fontFamily={D} fontWeight={900} textAnchor={align} fontStyle="italic">
      {lines.map((line, i) => (
        <text key={line + i} x={x} y={ys[i]} fontSize={sizes[i]} fill={i > 0 && i === lines.length - 1 ? accent : color} letterSpacing={1}>{line}</text>
      ))}
      {year ? <text x={x} y={ys[ys.length - 1]! + 34} fontSize={26} fill={color} fontStyle="normal" fontWeight={700} letterSpacing={6}>{year}</text> : null}
    </g>
  );
}

/** Sponsor logos on a white band so every logo stays readable. */
function SponsorStrip({ sponsors, y, w, h }: { sponsors: PosterData['sponsors']; y: number; w: number; h: number }) {
  if (!sponsors.length) return null;
  const list = sponsors.slice(0, 10);
  const slot = (w - 80) / list.length;
  return (
    <g>
      <rect x={0} y={y} width={w} height={h} fill="#FFFFFF" />
      {list.map((s, i) => {
        const cx = 40 + slot * i + slot / 2;
        const lw = Math.min(slot - 18, 150);
        return s.logo ? (
          <image key={i} href={s.logo} x={cx - lw / 2} y={y + 14} width={lw} height={h - 28} preserveAspectRatio="xMidYMid meet" />
        ) : (
          <text key={i} x={cx} y={y + h / 2 + 8} textAnchor="middle" fontFamily={D} fontWeight={800} fontSize={fit(s.name, lw, 24)} fill="#14181F">{s.name}</text>
        );
      })}
    </g>
  );
}

// --- the poster ----------------------------------------------------------------------------------------------------------
export const RacePoster = forwardRef<SVGSVGElement, { kind: PosterKind; layout: PosterLayout; size: PosterSize; data: PosterData }>(function RacePoster({ kind, layout, size, data }, ref) {
  const { w, h } = SIZES[size];
  const story = size === 'story';
  const stripH = data.sponsors.length ? (story ? 130 : 110) : 0;
  const body = kind === 'route' ? routeLayout : layout === 'bold' ? boldLayout : layout === 'clean' ? cleanLayout : splitLayout;
  return (
    <svg ref={ref} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${w} ${h}`} width={w} height={h} style={{ width: '100%', height: 'auto', display: 'block' }}>
      {body({ kind, data, w, h: h - stripH, story })}
      <SponsorStrip sponsors={data.sponsors} y={h - stripH} w={w} h={stripH} />
    </svg>
  );
});

type LayoutArgs = { kind: PosterKind; data: PosterData; w: number; h: number; story: boolean };

/** One size for every label in a list: the largest that fits the longest one. */
function labelSize(labels: string[], maxWidth: number, size: number, ratio = 0.74) {
  return Math.min(...labels.map((l) => fit(l.toUpperCase(), maxWidth, size, ratio)), size);
}

/** Big headline: a brush-script word over a heavy block word, with an accent rule (the samples' "Start TIMES"). */
/** Where the headline's two words go. `bottom` is the baseline of the block word. */
function headlineGeom(data: PosterData, y: number, scriptSize: number, blockSize: number, maxWidth: number, align: 'start' | 'middle' = 'start') {
  // A short script word ("Start") sits above and left of the block word, as in the samples; a longer one gets its own line.
  const sSize = fit(data.headline.script, maxWidth, scriptSize, 0.42);
  const short = data.headline.script.length <= 7;
  const indent = align === 'middle' ? 0 : short ? sSize * 0.9 : 0;
  const bSize = fit(data.headline.block.toUpperCase(), maxWidth - indent, blockSize);
  const bottom = y + (short ? bSize * 0.92 : sSize * 0.32 + bSize * 0.95);
  return { sSize, bSize, indent, bottom };
}

function Headline({ data, x, y, scriptSize, blockSize, color, accent, maxWidth, align = 'start' }: { data: PosterData; x: number; y: number; scriptSize: number; blockSize: number; color: string; accent: string; maxWidth: number; align?: 'start' | 'middle' }) {
  const { sSize, bSize, indent, bottom } = headlineGeom(data, y, scriptSize, blockSize, maxWidth, align);
  return (
    <g textAnchor={align}>
      <text x={x} y={y} fontFamily={S} fontSize={sSize} fill={color}>{data.headline.script}</text>
      <text x={x + indent} y={bottom} fontFamily={D} fontWeight={900} fontSize={bSize} fill={accent} letterSpacing={2}>
        {data.headline.block.toUpperCase()}
      </text>
    </g>
  );
}

function boldLayout({ kind, data, w, h, story }: LayoutArgs) {
  const bg = data.primary;
  const text = ink(bg);
  const pill = mix(bg, '#FFFFFF', 0.2);
  const top = story ? 110 : 60;
  const els: ReactNode[] = [
    <rect key="bg" x={0} y={0} width={w} height={h} fill={bg} />,
    <path key="glow" d={`M ${w * 0.55} 0 L ${w} 0 L ${w} ${h * 0.55} Z`} fill={mix(bg, '#FFFFFF', 0.06)} />,
    <path key="glow2" d={`M 0 ${h} L ${w * 0.45} ${h} L 0 ${h * 0.6} Z`} fill={mix(bg, '#000000', 0.08)} />,
    <Logo key="logo" src={data.logo} x={60} y={top} size={story ? 160 : 140} ring={data.accent} />,
    <Wordmark key="wm" name={data.raceName} year={data.year} x={w - 60} y={top + 60} color={text} accent={data.accent} />,
    <Chevrons key="ch" x={w - 190} y={top + (data.year ? 190 : 150)} color={data.accent} scale={1.2} />,
  ];
  const crowded = !story && kind === 'start' && data.rows.length > 4;
  // A race-pack story has less to say than the start times: centre it in the tall frame instead of leaving the bottom empty.
  const hy = story ? top + (kind === 'pack' ? 720 : 430) : crowded ? top + 250 : top + 300;
  const hs = { script: story ? 190 : crowded ? 118 : 150, block: story ? 140 : crowded ? 88 : 110, max: story ? 860 : 740 };
  const g = headlineGeom(data, hy, hs.script, hs.block, hs.max);
  els.push(<Headline key="hl" data={data} x={110} y={hy} scriptSize={hs.script} blockSize={hs.block} color={text} accent={data.accent} maxWidth={hs.max} />);
  els.push(<rect key="rule" x={110} y={g.bottom + (story ? 34 : 24)} width={w - 220} height={7} rx={3} fill={data.accent} />);
  let y = g.bottom + (story ? 100 : 62);
  if (kind === 'start') {
    const reserve = (data.gatesOpen ? (story ? 90 : 70) : 0) + (data.lateNote ? (story ? 60 : 48) : 0) + 30;
    const rowH = Math.min(story ? 140 : 96, (h - y - reserve) / Math.max(1, data.rows.length) - 14);
    const tagFont = labelSize(data.rows.map((r) => r.label), 196, rowH * 0.42);
    data.rows.forEach((r, i) => {
      const ry = y + i * (rowH + 14);
      els.push(
        <g key={`r${i}`}>
          <rect x={300} y={ry} width={w - 400} height={rowH} rx={rowH / 2.6} fill={pill} />
          <text x={300 + (w - 400) / 2} y={ry + rowH * 0.68} textAnchor="middle" fontFamily={B} fontWeight={600} fontSize={rowH * 0.52} fill={text}>{r.time}</text>
          <Tag x={36} y={ry + 6} w={250} h={rowH - 12} color={data.accent}>
            <text x={58} y={ry + rowH / 2 + tagFont * 0.36} fontFamily={D} fontWeight={900} fontSize={tagFont} fill={ink(data.accent)}>{r.label.toUpperCase()}</text>
          </Tag>
        </g>,
      );
    });
    y += data.rows.length * (rowH + 14) + 30;
    if (data.gatesOpen) els.push(<text key="gates" x={w / 2} y={y + 20} textAnchor="middle" fontFamily={B} fontWeight={500} fontSize={story ? 44 : 38} fill={text}>Gates open at {data.gatesOpen}</text>);
    if (data.lateNote) els.push(<text key="late" x={w / 2} y={y + (story ? 80 : 68)} textAnchor="middle" fontFamily={B} fontSize={story ? 28 : 24} fill={text} opacity={0.9}>{data.lateNote}</text>);
  } else if (data.pack) {
    els.push(...packBlock({ data, x: 110, y: y - (story ? 90 : 76), w: w - 220, story, text, card: pill, noTitle: true }));
  }
  if (data.footer) els.push(<text key="foot" x={w / 2} y={h - 34} textAnchor="middle" fontFamily={B} fontSize={24} fill={text} opacity={0.85}>{data.footer}</text>);
  return <g>{els}</g>;
}

function cleanLayout({ kind, data, w, h, story }: LayoutArgs) {
  const band = story ? 520 : 360;
  const text = ink(data.primary);
  const els: ReactNode[] = [
    <rect key="bg" x={0} y={0} width={w} height={h} fill="#F6F4EF" />,
    <rect key="band" x={0} y={0} width={w} height={band} fill={data.primary} />,
    <rect key="acc" x={0} y={band} width={w} height={14} fill={data.accent} />,
    <Logo key="logo" src={data.logo} x={w / 2 - 70} y={story ? 80 : 46} size={140} ring="#FFFFFF" />,
  ];
  const nameY = data.logo ? (story ? 330 : 236) : story ? 250 : 170;
  els.push(<text key="name" x={w / 2} y={nameY} textAnchor="middle" fontFamily={D} fontWeight={900} fontSize={fit(data.raceName.toUpperCase(), w - 140, 66)} fill={text} letterSpacing={2}>{data.raceName.toUpperCase()}</text>);
  if (data.year) els.push(<text key="yr" x={w / 2} y={nameY + 46} textAnchor="middle" fontFamily={D} fontWeight={700} fontSize={26} fill={text} letterSpacing={8} opacity={0.85}>{data.year}</text>);
  els.push(<text key="hl" x={w / 2} y={nameY + (data.year ? 130 : 84)} textAnchor="middle" fontFamily={S} fontSize={story ? 80 : 66} fill={data.accent}>{`${data.headline.script} ${data.headline.block.toLowerCase()}`}</text>);
  let y = band + (story ? 90 : 56);
  if (kind === 'start') {
    const reserve = (data.gatesOpen ? (story ? 150 : 128) : 0) + (data.lateNote ? 50 : 0) + 40;
    const rowH = Math.min(story ? 120 : 96, (h - y - reserve) / Math.max(1, data.rows.length));
    const lf = labelSize(data.rows.map((r) => r.label), 560, rowH * 0.4, 0.7);
    data.rows.forEach((r, i) => {
      const ry = y + i * rowH;
      els.push(
        <g key={`r${i}`}>
          {i > 0 ? <line x1={90} x2={w - 90} y1={ry} y2={ry} stroke="#D9D4C7" strokeWidth={2} /> : null}
          <text x={90} y={ry + rowH * 0.62} fontFamily={D} fontWeight={800} fontSize={lf} fill="#14181F">{r.label.toUpperCase()}</text>
          <text x={w - 90} y={ry + rowH * 0.62} textAnchor="end" fontFamily={D} fontWeight={900} fontSize={rowH * 0.46} fill={data.primary}>{r.time}</text>
        </g>,
      );
    });
    y += data.rows.length * rowH + 40;
    if (data.gatesOpen) {
      els.push(<rect key="gbox" x={90} y={y} width={w - 180} height={story ? 110 : 92} rx={20} fill={data.primary} />);
      els.push(<text key="gates" x={w / 2} y={y + (story ? 70 : 60)} textAnchor="middle" fontFamily={B} fontWeight={700} fontSize={story ? 42 : 36} fill={text}>Gates open {data.gatesOpen}</text>);
      y += story ? 150 : 128;
    }
    if (data.lateNote) els.push(<text key="late" x={w / 2} y={y + 10} textAnchor="middle" fontFamily={B} fontSize={story ? 28 : 24} fill="#4A4F57">{data.lateNote}</text>);
  } else if (data.pack) {
    els.push(...packBlock({ data, x: 90, y, w: w - 180, story, text: '#14181F', card: '#FFFFFF', light: true }));
  }
  if (data.footer) els.push(<text key="foot" x={w / 2} y={h - 30} textAnchor="middle" fontFamily={B} fontSize={22} fill="#4A4F57">{data.footer}</text>);
  return <g>{els}</g>;
}

function splitLayout({ kind, data, w, h, story }: LayoutArgs) {
  const panel = story ? w : 400;
  const panelH = story ? 640 : h;
  const text = ink(data.primary);
  const els: ReactNode[] = [
    <rect key="bg" x={0} y={0} width={w} height={h} fill="#FFFFFF" />,
    <rect key="panel" x={0} y={0} width={panel} height={panelH} fill={data.primary} />,
    <path key="cut" d={story ? `M 0 ${panelH} L ${w} ${panelH - 90} L ${w} ${panelH} Z` : `M ${panel} 0 L ${panel + 70} 0 L ${panel} ${h} Z`} fill={data.primary} />,
    <Logo key="logo" src={data.logo} x={60} y={60} size={120} ring={data.accent} />,
  ];
  const tx = 60;
  els.push(<Wordmark key="wm" name={data.raceName} year={data.year} x={tx} y={story ? 290 : 300} color={text} accent={data.accent} align="start" size={story ? 72 : 52} maxWidth={story ? w - 120 : panel - 70} />);
  els.push(<text key="script" x={tx} y={story ? 500 : 560} fontFamily={S} fontSize={story ? 120 : 96} fill={text}>{data.headline.script}</text>);
  els.push(<text key="block" x={tx} y={story ? 590 : 650} fontFamily={D} fontWeight={900} fontSize={story ? 92 : fit(data.headline.block, 300, 72)} fill={data.accent}>{data.headline.block.toUpperCase()}</text>);
  els.push(<Chevrons key="ch" x={tx} y={story ? 380 : 700} color={data.accent} />);
  const cx = story ? 80 : panel + 110;
  const cw = story ? w - 160 : w - panel - 160;
  let y = story ? panelH + 80 : 120;
  if (kind === 'start') {
    const rowH = story ? 128 : Math.min(120, (h - 300) / Math.max(1, data.rows.length));
    data.rows.forEach((r, i) => {
      const ry = y + i * (rowH + 16);
      els.push(
        <g key={`r${i}`}>
          <rect x={cx} y={ry} width={8} height={rowH} fill={data.accent} />
          <text x={cx + 30} y={ry + rowH * 0.42} fontFamily={D} fontWeight={800} fontSize={labelSize(data.rows.map((x) => x.label), cw - 40, rowH * 0.3, 0.7)} fill="#14181F">{r.label.toUpperCase()}</text>
          <text x={cx + 30} y={ry + rowH * 0.86} fontFamily={D} fontWeight={900} fontSize={rowH * 0.42} fill={data.primary}>{r.time}</text>
        </g>,
      );
    });
    y += data.rows.length * (rowH + 16) + 20;
    if (data.gatesOpen) els.push(<text key="gates" x={cx} y={y + 30} fontFamily={B} fontWeight={700} fontSize={story ? 40 : 32} fill="#14181F">Gates open {data.gatesOpen}</text>);
    if (data.lateNote) els.push(<text key="late" x={cx} y={y + (story ? 84 : 72)} fontFamily={B} fontSize={story ? 26 : 22} fill="#4A4F57">{data.lateNote}</text>);
  } else if (data.pack) {
    els.push(...packBlock({ data, x: cx, y, w: cw, story, text: '#14181F', card: '#F2F2F2', light: true }));
  }
  if (data.footer) els.push(<text key="foot" x={story ? w / 2 : cx} y={h - 30} textAnchor={story ? 'middle' : 'start'} fontFamily={B} fontSize={22} fill="#4A4F57">{data.footer}</text>);
  return <g>{els}</g>;
}

/** Race-pack collection: a big calendar block (weekday, day, month), the time window and the place. */
function packBlock({ data, x, y, w, story, text, card, light, noTitle }: { data: PosterData; x: number; y: number; w: number; story: boolean; text: string; card: string; light?: boolean; noTitle?: boolean }): ReactNode[] {
  const p = data.pack!;
  const cal = story ? 330 : 250;
  const calX = x;
  const els: ReactNode[] = noTitle
    ? []
    : [<text key="ptitle" x={x} y={y + 40} fontFamily={D} fontWeight={900} fontSize={fit('RACE PACK COLLECTION', w, story ? 54 : 46)} fill={light ? data.primary : text} letterSpacing={2}>RACE PACK COLLECTION</text>];
  const by = y + (story ? 90 : 76);
  els.push(<rect key="cal" x={calX} y={by} width={cal} height={cal} rx={28} fill={data.accent} />);
  els.push(<rect key="calTop" x={calX} y={by} width={cal} height={cal * 0.26} rx={28} fill={mix(data.accent, '#000000', 0.18)} />);
  els.push(<rect key="calTopFix" x={calX} y={by + cal * 0.14} width={cal} height={cal * 0.12} fill={mix(data.accent, '#000000', 0.18)} />);
  els.push(<text key="wd" x={calX + cal / 2} y={by + cal * 0.18} textAnchor="middle" fontFamily={D} fontWeight={800} fontSize={cal * 0.13} fill={ink(data.accent)} letterSpacing={3}>{p.weekday.toUpperCase()}</text>);
  els.push(<text key="dd" x={calX + cal / 2} y={by + cal * 0.7} textAnchor="middle" fontFamily={D} fontWeight={900} fontSize={cal * 0.42} fill={ink(data.accent)}>{p.day}</text>);
  els.push(<text key="mm" x={calX + cal / 2} y={by + cal * 0.9} textAnchor="middle" fontFamily={D} fontWeight={800} fontSize={cal * 0.12} fill={ink(data.accent)} letterSpacing={4}>{p.month.toUpperCase()}</text>);
  const ix = calX + cal + 40;
  const iw = w - cal - 40;
  els.push(<rect key="card" x={ix} y={by} width={iw} height={cal} rx={28} fill={card} />);
  els.push(<text key="tl" x={ix + 32} y={by + cal * 0.24} fontFamily={B} fontWeight={600} fontSize={story ? 28 : 24} fill={text} opacity={0.8}>TIME</text>);
  els.push(<text key="tv" x={ix + 32} y={by + cal * 0.44} fontFamily={D} fontWeight={900} fontSize={fit(`${p.from} - ${p.to}`, iw - 64, story ? 64 : 52)} fill={text}>{`${p.from} - ${p.to}`}</text>);
  els.push(<text key="vl" x={ix + 32} y={by + cal * 0.66} fontFamily={B} fontWeight={600} fontSize={story ? 28 : 24} fill={text} opacity={0.8}>VENUE</text>);
  els.push(<text key="vv" x={ix + 32} y={by + cal * 0.86} fontFamily={D} fontWeight={800} fontSize={fit(p.place, iw - 64, story ? 44 : 36)} fill={text}>{p.place}</text>);
  if (p.note) els.push(<text key="note" x={x} y={by + cal + 64} fontFamily={B} fontSize={story ? 30 : 26} fill={light ? '#4A4F57' : text}>{p.note}</text>);
  return els;
}

// --- route poster ------------------------------------------------------------------------------------------------------
const POI_STYLE: Record<string, { label: string; draw: (x: number, y: number, r: number, c: { accent: string; primary: string }) => ReactNode }> = {
  water: { label: 'Water and support', draw: (x, y, r, c) => <circle cx={x} cy={y} r={r} fill={c.accent} stroke="#FFFFFF" strokeWidth={r * 0.28} /> },
  sponge: { label: 'Sponges', draw: (x, y, r, c) => <circle cx={x} cy={y} r={r} fill="#FFFFFF" stroke={c.accent} strokeWidth={r * 0.4} /> },
  medical: {
    label: 'Medical support',
    draw: (x, y, r) => (
      <g>
        <circle cx={x} cy={y} r={r} fill="#FFFFFF" stroke="#D6246E" strokeWidth={r * 0.18} />
        <rect x={x - r * 0.18} y={y - r * 0.62} width={r * 0.36} height={r * 1.24} fill="#D6246E" />
        <rect x={x - r * 0.62} y={y - r * 0.18} width={r * 1.24} height={r * 0.36} fill="#D6246E" />
      </g>
    ),
  },
  toilets: {
    label: 'Toilets',
    draw: (x, y, r) => (
      <g>
        <rect x={x - r} y={y - r} width={r * 2} height={r * 2} rx={r * 0.35} fill="#14181F" />
        <text x={x} y={y + r * 0.42} textAnchor="middle" fontFamily={D} fontWeight={900} fontSize={r * 1.25} fill="#FFFFFF">T</text>
      </g>
    ),
  },
  cheer: { label: 'Cheer zone', draw: (x, y, r, c) => <polygon points={`${x},${y - r} ${x + r * 0.95},${y + r * 0.8} ${x - r * 0.95},${y + r * 0.8}`} fill={c.primary} stroke="#FFFFFF" strokeWidth={r * 0.2} /> },
  bag_drop: {
    label: 'Bag drop',
    draw: (x, y, r, c) => (
      <g>
        <rect x={x - r} y={y - r} width={r * 2} height={r * 2} rx={r * 0.3} fill={c.primary} />
        <text x={x} y={y + r * 0.42} textAnchor="middle" fontFamily={D} fontWeight={900} fontSize={r * 1.2} fill="#FFFFFF">B</text>
      </g>
    ),
  },
  // Cycling: feed zones and roadside mechanics.
  feed: {
    label: 'Feed zone',
    draw: (x, y, r, c) => (
      <g>
        <rect x={x - r} y={y - r} width={r * 2} height={r * 2} rx={r * 0.3} fill={c.accent} stroke="#FFFFFF" strokeWidth={r * 0.2} />
        <text x={x} y={y + r * 0.42} textAnchor="middle" fontFamily={D} fontWeight={900} fontSize={r * 1.2} fill="#FFFFFF">F</text>
      </g>
    ),
  },
  mechanic: {
    label: 'Bike mechanic',
    draw: (x, y, r) => (
      <g>
        <circle cx={x} cy={y} r={r} fill="#14181F" stroke="#FFFFFF" strokeWidth={r * 0.2} />
        <text x={x} y={y + r * 0.42} textAnchor="middle" fontFamily={D} fontWeight={900} fontSize={r * 1.2} fill="#FFFFFF">M</text>
      </g>
    ),
  },
};

function EndPill({ x, y, label, color }: { x: number; y: number; label: string; color: string }) {
  const w = label.length * 17 + 34;
  return (
    <g>
      <rect x={x - w / 2} y={y - 48} width={w} height={36} rx={18} fill={color} stroke="#FFFFFF" strokeWidth={3} />
      <text x={x} y={y - 23} textAnchor="middle" fontFamily={D} fontWeight={900} fontSize={20} fill={ink(color)} letterSpacing={1}>{label}</text>
      <circle cx={x} cy={y} r={9} fill={color} stroke="#FFFFFF" strokeWidth={4} />
    </g>
  );
}

function MapBox({ data, x, y, w, h }: { data: PosterData; x: number; y: number; w: number; h: number }) {
  const r = data.route;
  const colors = { accent: data.accent, primary: data.primary };
  if (!r) return null;
  if (r.ownImage) return <image href={r.ownImage} x={x} y={y} width={w} height={h} preserveAspectRatio="xMidYMid meet" />;
  const m = r.map;
  if (!m) return <rect x={x} y={y} width={w} height={h} fill="#EEF0EC" />;
  const sx = w / m.width;
  const sy = h / m.height;
  const sameEnd = Math.hypot(m.start[0] - m.finish[0], m.start[1] - m.finish[1]) < 30;
  return (
    <g>
      <image href={m.image} x={x} y={y} width={w} height={h} preserveAspectRatio="none" />
      <g transform={`translate(${x} ${y}) scale(${sx} ${sy})`}>
        <path d={m.path} fill="none" stroke="#FFFFFF" strokeWidth={13} strokeLinejoin="round" strokeLinecap="round" />
        <path d={m.path} fill="none" stroke={data.primary} strokeWidth={7} strokeLinejoin="round" strokeLinecap="round" />
        {m.pois.map((p, i) => <g key={i}>{POI_STYLE[p.type]?.draw(p.x, p.y, 15, colors)}</g>)}
        {sameEnd ? <EndPill x={m.start[0]} y={m.start[1]} label="START / FINISH" color={data.accent} /> : (
          <>
            <EndPill x={m.start[0]} y={m.start[1]} label="START" color={data.accent} />
            <EndPill x={m.finish[0]} y={m.finish[1]} label="FINISH" color={data.accent} />
          </>
        )}
      </g>
      <rect x={x + w - 230} y={y + h - 26} width={230} height={26} fill="#FFFFFF" opacity={0.8} />
      <text x={x + w - 8} y={y + h - 8} textAnchor="end" fontFamily={B} fontSize={14} fill="#4A4F57">{MAP_CREDIT}</text>
    </g>
  );
}

function Legend({ data, x, y, color, gap = 62, columns = 1, colWidth = 300 }: { data: PosterData; x: number; y: number; color: string; gap?: number; columns?: number; colWidth?: number }) {
  const r = data.route;
  const types = [...new Set((r?.map?.pois ?? []).map((p) => p.type))].filter((t) => POI_STYLE[t]);
  const items: { key: string; label: string; icon: ReactNode }[] = [
    { key: 'ends', label: 'Start / finish', icon: <rect x={-26} y={-15} width={52} height={30} rx={15} fill={data.accent} stroke="#FFFFFF" strokeWidth={3} /> },
    ...types.map((t) => ({ key: t, label: POI_STYLE[t]!.label, icon: POI_STYLE[t]!.draw(0, 0, 17, { accent: data.accent, primary: data.primary }) })),
  ];
  if (r?.ownImage) return null;
  return (
    <g>
      {items.map((it, i) => {
        const col = i % columns;
        const row = Math.floor(i / columns);
        return (
          <g key={it.key} transform={`translate(${x + col * colWidth} ${y + row * gap})`}>
            <g transform="translate(26 0)">{it.icon}</g>
            <text x={72} y={10} fontFamily={B} fontWeight={600} fontSize={fit(it.label, colWidth - 90, 28, 0.55)} fill={color}>{it.label}</text>
          </g>
        );
      })}
    </g>
  );
}

function routeLayout({ data, w, h, story }: LayoutArgs) {
  const r = data.route;
  const text = ink(data.primary);
  const title = (r?.title ?? '').toUpperCase();
  if (!story) {
    const panel = 380;
    return (
      <g>
        <rect x={0} y={0} width={w} height={h} fill={data.primary} />
        <Logo src={data.logo} x={50} y={50} size={110} ring={data.accent} />
        <Wordmark name={data.raceName} year={data.year} x={50} y={data.logo ? 238 : 110} color={text} accent={data.accent} align="start" size={44} maxWidth={panel - 90} />
        <text x={50} y={data.logo ? 430 : 330} fontFamily={D} fontWeight={900} fontSize={fit(title, panel - 80, 92)} fill={text}>{title}</text>
        <text x={56} y={data.logo ? 500 : 400} fontFamily={S} fontSize={64} fill={data.accent}>{data.headline.script || 'Route'}</text>
        <Chevrons x={230} y={data.logo ? 462 : 362} color={data.accent} scale={0.9} />
        {r?.subtitle ? <text x={50} y={data.logo ? 552 : 452} fontFamily={B} fontWeight={600} fontSize={26} fill={text} opacity={0.9}>{r.subtitle}</text> : null}
        <rect x={34} y={data.logo ? 590 : 490} width={panel - 68} height={h - (data.logo ? 620 : 520)} rx={26} fill={mix(data.primary, '#FFFFFF', 0.14)} />
        <Legend data={data} x={52} y={data.logo ? 640 : 545} color={text} gap={60} />
        <MapBox data={data} x={panel} y={0} w={w - panel} h={h} />
      </g>
    );
  }
  const head = 520;
  const mapH = h - head - 300;
  return (
    <g>
      <rect x={0} y={0} width={w} height={h} fill={data.primary} />
      <Logo src={data.logo} x={60} y={80} size={140} ring={data.accent} />
      <Wordmark name={data.raceName} year={data.year} x={w - 60} y={140} color={text} accent={data.accent} />
      <text x={60} y={430} fontFamily={D} fontWeight={900} fontSize={fit(title, 560, 130)} fill={text}>{title}</text>
      <text x={70 + Math.min(560, title.length * 92)} y={430} fontFamily={S} fontSize={100} fill={data.accent}>{data.headline.script || 'Route'}</text>
      {r?.subtitle ? <text x={60} y={488} fontFamily={B} fontWeight={600} fontSize={32} fill={text} opacity={0.9}>{r.subtitle}</text> : null}
      <MapBox data={data} x={0} y={head} w={w} h={mapH} />
      <Legend data={data} x={60} y={head + mapH + 70} color={text} gap={66} columns={2} colWidth={490} />
    </g>
  );
}
