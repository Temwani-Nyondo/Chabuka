// The logo on the venue TV: the C changes colour, and in a sting the ball may leave it, lap it and come back.
// The same mark is used large in the full-screen sting between scenes. It rests unless told to move.

import { useEffect, useRef } from 'react';

const C_PATH = 'M50 12H12V52H50';
// From the ball's home, out through the mouth of the C, right round it, and back in.
const LAP = 'M42 32C54 32 62 20 58 10C52 -1 36 2 24 3C6 3 2 12 2 32C2 52 6 61 24 61C36 62 52 65 58 54C62 44 54 32 42 32';

/** `lap` sends the ball round once; `loop` keeps it going (loading only). Otherwise it rests at home. */
export function LiveMark({ size, lap, loop }: { size: number; lap?: boolean; loop?: boolean }) {
  const ball = useRef<SVGCircleElement>(null);
  const route = useRef<SVGPathElement>(null);
  // Moved by hand, frame by frame: the SVG's own animation clock does not restart for a mark added later.
  useEffect(() => {
    if (!lap && !loop) return;
    const WAIT = lap ? 900 : 0;
    const TAKES = 2600;
    let frame = 0;
    let began: number | null = null;
    const step = (now: number) => {
      began ??= now;
      const t = Math.max(0, now - began - WAIT) / TAKES;
      const x = loop ? t % 1 : Math.min(t, 1);
      const eased = x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2;
      const path = route.current;
      if (path && ball.current) {
        const at = path.getPointAtLength(eased * path.getTotalLength());
        ball.current.setAttribute('cx', String(at.x));
        ball.current.setAttribute('cy', String(at.y));
      }
      if (loop || x < 1) frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
  }, [lap, loop]);
  return (
    <svg className="tvx-mark" width={size} height={size} viewBox="-3 -5 69 74" aria-hidden="true">
      <path ref={route} d={LAP} fill="none" stroke="none" />
      <path className="tvx-c" d={C_PATH} fill="none" strokeWidth="7" />
      <path className="tvx-c" d="M12 23A9 9 0 0 1 12 41" fill="none" strokeWidth="2.6" />
      <circle ref={ball} className="tvx-ball" cx="42" cy="32" r="9" />
    </svg>
  );
}

const LETTERS: [number, string][] = [
  [5.5, 'M39.3 0H5A5 5 0 0 0 0 5V33A5 5 0 0 0 5 38H39.3'],
  [59.6, 'M0 -22V43.5M0 5A5 5 0 0 1 5 0H31A5 5 0 0 1 36 5V43.5'],
  [117.7, 'M5 0H31A5 5 0 0 1 36 5V33A5 5 0 0 1 31 38H5A5 5 0 0 1 0 33V5A5 5 0 0 1 5 0ZM36 -5.5V43.5'],
  [175.7, 'M0 -22V43.5M5 0H31A5 5 0 0 1 36 5V33A5 5 0 0 1 31 38H5A5 5 0 0 1 0 33V5A5 5 0 0 1 5 0Z'],
  [233.7, 'M0 -5.5V33A5 5 0 0 0 5 38H31A5 5 0 0 0 36 33V-5.5M36 33V43.5'],
  [291.6, 'M0 -22V43.5M36 -5.5L2.2 22.8M13.68 13.68L37.65 43.5'],
  [345.8, 'M5 0H31A5 5 0 0 1 36 5V33A5 5 0 0 1 31 38H5A5 5 0 0 1 0 33V5A5 5 0 0 1 5 0ZM36 -5.5V43.5'],
];

export const STING_MS = 4200;
/** The screen is fully covered here, so the scene changes underneath. */
export const CUT_MS = 1600;

const SHAPES = ['wipe', 'iris', 'bands', 'doors'] as const;
// Background and ink.
const PALETTES: [string, string][] = [
  ['#FFD60A', '#141414'],
  ['#0B6672', '#ffffff'],
  ['#141414', '#FFD60A'],
  ['#AD431C', '#ffffff'],
  ['#17713F', '#ffffff'],
];

/**
 * Covers the screen between scenes. The shape and colour change each time, and the logo takes turns: with the name
 * beside it and the ball at rest, or alone in the middle with the ball taking one slow lap.
 */
export function Sting({ n, label, event }: { n: number; label: string; event?: string }) {
  const shape = SHAPES[(n - 1) % SHAPES.length]!;
  const [bg, ink] = PALETTES[(n - 1) % PALETTES.length]!;
  const solo = n % 2 === 0;
  return (
    <div className={`tvx-sting is-${shape}`} style={{ ['--s-bg' as string]: bg, ['--s-ink' as string]: ink }} aria-hidden="true">
      <div className="tvx-sting-cover">
        {Array.from({ length: shape === 'bands' ? 5 : shape === 'doors' ? 2 : 1 }, (_, i) => (
          <i key={i} style={{ ['--i' as string]: i }} />
        ))}
      </div>
      <div className="tvx-sting-body">
        <div className="tvx-sting-logo">
          {solo ? (
            <LiveMark size={360} lap />
          ) : (
            <>
              <LiveMark size={220} />
              <svg viewBox="0 -28.5 389.3 73" fill="none" stroke="currentColor" strokeWidth="11" className="tvx-word">
                {LETTERS.map(([x, d], i) => (
                  <path key={x} d={d} transform={`translate(${x} 0)`} style={{ animationDelay: `${0.8 + i * 0.1}s` }} />
                ))}
              </svg>
            </>
          )}
        </div>
        {event ? <p>{event}</p> : null}
        <p className={event ? 'is-under' : ''}>{label}</p>
      </div>
    </div>
  );
}
