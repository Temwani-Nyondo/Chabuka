// The Chabuka logo: half a court, which makes a C. Three painted lines, the key and the ball.
// It always sits on its own tile (blue, or black on a bib colour), because white and lime need a dark ground.

import { BIB_PATH } from '../../lib/sportArt';

const BLUE = '#1B3FD8';
const LIME = '#E4FF3A';

export function LogoMark({ size = 28, ink, className }: { size?: number; ink?: boolean; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className={className ?? 'shrink-0'}>
      <rect width="64" height="64" rx="8" fill={ink ? '#141414' : BLUE} />
      {size <= 22 ? (
        <>
          <path d="M53 11H11V53H53" fill="none" stroke="#fff" strokeWidth="10" />
          <circle cx="42" cy="32" r="10.5" fill={LIME} />
        </>
      ) : (
        <>
          <path d="M50 12H12V52H50" fill="none" stroke="#fff" strokeWidth="7" />
          <path d="M12 23A9 9 0 0 1 12 41" fill="none" stroke="#fff" strokeWidth="2.6" />
          <circle cx="42" cy="32" r="9" fill={LIME} />
        </>
      )}
    </svg>
  );
}

/** "chabuka", drawn so it looks the same on every phone, in the colour of the text around it. */
function Word({ height }: { height: number }) {
  const letters: [number, string][] = [
    [5.5, 'M39.3 0H5A5 5 0 0 0 0 5V33A5 5 0 0 0 5 38H39.3'],
    [59.6, 'M0 -22V43.5M0 5A5 5 0 0 1 5 0H31A5 5 0 0 1 36 5V43.5'],
    [117.7, 'M5 0H31A5 5 0 0 1 36 5V33A5 5 0 0 1 31 38H5A5 5 0 0 1 0 33V5A5 5 0 0 1 5 0ZM36 -5.5V43.5'],
    [175.7, 'M0 -22V43.5M5 0H31A5 5 0 0 1 36 5V33A5 5 0 0 1 31 38H5A5 5 0 0 1 0 33V5A5 5 0 0 1 5 0Z'],
    [233.7, 'M0 -5.5V33A5 5 0 0 0 5 38H31A5 5 0 0 0 36 33V-5.5M36 33V43.5'],
    [291.6, 'M0 -22V43.5M36 -5.5L2.2 22.8M13.68 13.68L37.65 43.5'],
    [345.8, 'M5 0H31A5 5 0 0 1 36 5V33A5 5 0 0 1 31 38H5A5 5 0 0 1 0 33V5A5 5 0 0 1 5 0ZM36 -5.5V43.5'],
  ];
  return (
    <svg height={height} width={(height * 389.3) / 73} viewBox="0 -28.5 389.3 73" fill="none" stroke="currentColor" strokeWidth="11" aria-hidden="true">
      {letters.map(([x, d]) => (
        <path key={x} d={d} transform={`translate(${x} 0)`} />
      ))}
    </svg>
  );
}

export function Wordmark({ size = 28, ink }: { size?: number; ink?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 text-ink" role="img" aria-label="Chabuka">
      <LogoMark size={size} ink={ink} />
      <Word height={Math.round(size * 0.66)} />
    </span>
  );
}

/** A training bib: what people, teams and the default badges are. */
export function Bib({ size, fill, ink = '#141414', text, label }: { size: number; fill: string; ink?: string; text?: string | number | null; label?: string }) {
  const shown = text == null ? '' : String(text);
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} className="block">
      <path d={BIB_PATH} fill={fill} stroke="#141414" strokeWidth={size < 40 ? 3.6 : 2.4} strokeLinejoin="round" />
      {shown ? (
        <text x="32" y="47" textAnchor="middle" fontSize={shown.length > 2 ? 19 : 25} fontWeight="800" fill={ink} style={{ fontFamily: 'var(--font-head)' }}>
          {shown}
        </text>
      ) : null}
    </svg>
  );
}
