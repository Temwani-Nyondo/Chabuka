// Sport identity in lists: a small icon, an accent colour and a photo thumbnail, so football, basketball and running
// read at a glance. Team kit badges live here too (a shirt in the team's colour instead of letters).
import type { CSSProperties, ReactNode } from 'react';
import { Bike, CircleDot, Flag, Footprints, Shirt, Volleyball } from 'lucide-react';
import { cx, kitColour } from './index';

// Atmosphere photo for a sport (match centre, onboarding, lists). Decorative only:
// never presented as a picture of a real venue.
const BACKDROPS: [RegExp, string][] = [
  [/snooker/i, '/sports/snooker.jpg'],
  [/pool|billiard/i, '/sports/pool.jpg'],
  [/golf/i, '/sports/golf.jpg'],
  [/futsal|5.?a.?side|five/i, '/sports/futsal.jpg'],
  [/football|soccer/i, '/sports/football.jpg'],
  [/basket/i, '/sports/basketball.jpg'],
  [/netball/i, '/sports/netball.jpg'],
  [/padel/i, '/sports/padel.jpg'],
  [/tennis/i, '/sports/tennis.jpg'],
  [/cycl|bike/i, '/sports/road-cycling.jpg'],
  [/hik|trail/i, '/sports/trail.jpg'],
  [/run|walk|marathon/i, '/sports/road-run.jpg'],
];
export function sportBackdrop(name: string | null | undefined, format?: string | null): string {
  const key = `${format ?? ''} ${name ?? ''}`;
  return BACKDROPS.find(([re]) => re.test(key))?.[1] ?? '/brand/hero-pitch.jpg';
}

/** Each sport brings its own palette, from its playing surface. Kit colours lead on top of it; brand green is app chrome only. */
export interface SportTheme {
  /** The playing surface, dark enough to sit text on. */
  surface: string;
  /** A lift colour for numbers and small marks. */
  accent: string;
}
const THEMES: [RegExp, SportTheme][] = [
  [/pool|billiard|snooker/i, { surface: '#0c3f33', accent: '#e0c27a' }],
  [/basket/i, { surface: '#3a2412', accent: '#f09a45' }],
  [/netball/i, { surface: '#1f2f5c', accent: '#f2c75c' }],
  [/tennis|padel/i, { surface: '#16365f', accent: '#e8e06a' }],
  [/golf/i, { surface: '#1c4a2a', accent: '#d9e6a8' }],
  [/futsal|football|soccer|five|5.?a.?side/i, { surface: '#0f3a20', accent: '#9fe0a6' }],
];
export function sportTheme(name: string | null | undefined): SportTheme {
  return THEMES.find(([re]) => re.test(name ?? ''))?.[1] ?? { surface: '#17352b', accent: '#bfe3c9' };
}

type Kind = 'football' | 'basketball' | 'running' | 'cycling' | 'golf' | 'pool' | 'other';
function kindOf(name: string | null | undefined): Kind {
  const n = (name ?? '').toLowerCase();
  if (/football|soccer|futsal/.test(n)) return 'football';
  if (/basket|netball/.test(n)) return 'basketball';
  if (/run|walk|marathon|hik|trail/.test(n)) return 'running';
  if (/cycl|bike/.test(n)) return 'cycling';
  if (/golf/.test(n)) return 'golf';
  if (/pool|billiard|snooker/.test(n)) return 'pool';
  return 'other';
}

const ACCENTS: Record<Kind, string> = {
  football: 'var(--brand)',
  basketball: '#c2581b',
  running: '#1d5fa8',
  cycling: '#1d5fa8',
  golf: 'var(--brand)',
  pool: 'var(--brand)',
  other: 'var(--brand)',
};
/** One accent per sport family; everything else stays on the brand green. */
export function sportAccent(name: string | null | undefined): string {
  return ACCENTS[kindOf(name)];
}

function Ball({ size, strokeWidth }: { size: number; strokeWidth: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="m12 8 3.5 2.5-1.3 4h-4.4l-1.3-4z" />
      <path d="M12 3v5M20.5 9.5l-5 1M16.5 19.5l-2.3-5M7.5 19.5l2.3-5M3.5 9.5l5 1" />
    </svg>
  );
}
function Hoop({ size, strokeWidth }: { size: number; strokeWidth: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3v18M3 12h18M5.6 5.6a12 12 0 0 1 0 12.8M18.4 5.6a12 12 0 0 0 0 12.8" />
    </svg>
  );
}

export function SportIcon({ name, size = 18, strokeWidth = 2, className }: { name: string | null | undefined; size?: number; strokeWidth?: number; className?: string }) {
  const k = kindOf(name);
  const icon: ReactNode =
    k === 'football' ? (
      <Ball size={size} strokeWidth={strokeWidth} />
    ) : k === 'basketball' ? (
      <Hoop size={size} strokeWidth={strokeWidth} />
    ) : k === 'running' ? (
      <Footprints size={size} strokeWidth={strokeWidth} aria-hidden="true" />
    ) : k === 'cycling' ? (
      <Bike size={size} strokeWidth={strokeWidth} aria-hidden="true" />
    ) : k === 'golf' ? (
      <Flag size={size} strokeWidth={strokeWidth} aria-hidden="true" />
    ) : k === 'pool' ? (
      <CircleDot size={size} strokeWidth={strokeWidth} aria-hidden="true" />
    ) : (
      <Volleyball size={size} strokeWidth={strokeWidth} aria-hidden="true" />
    );
  return <span className={cx('inline-flex shrink-0 items-center justify-center', className)}>{icon}</span>;
}

/** Small round badge in the sport's accent, for the corner of a thumbnail or team badge. */
function CornerBadge({ name, size }: { name: string | null | undefined; size: number }) {
  return (
    <span
      className="absolute -bottom-1 -right-1 flex items-center justify-center rounded-full border-2 border-surface text-white"
      style={{ width: size, height: size, background: sportAccent(name) }}
    >
      <SportIcon name={name} size={Math.round(size * 0.55)} strokeWidth={2.4} />
    </span>
  );
}

/** Rounded sport photo (or a given cover) with the sport badge in the corner. */
export function SportThumb({ name, format, src, size = 56 }: { name: string | null | undefined; format?: string | null; src?: string | null; size?: number }) {
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }}>
      <img src={src || sportBackdrop(name, format)} alt="" className="h-full w-full rounded-[14px] object-cover" loading="lazy" />
      {name ? <CornerBadge name={name} size={Math.round(size * 0.43)} /> : null}
    </span>
  );
}

/** Square tile with the sport icon in its accent, for rows that have no photo. */
export function SportTile({ name, size = 40 }: { name: string | null | undefined; size?: number }) {
  const accent = sportAccent(name);
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-xl"
      style={{ width: size, height: size, color: accent, background: `color-mix(in srgb, ${accent} 12%, var(--surface))` }}
    >
      <SportIcon name={name} size={Math.round(size * 0.55)} strokeWidth={1.8} />
    </span>
  );
}

/** A team in a list: its logo if it has one, otherwise a shirt in its kit colour, with the sport in the corner. */
export function TeamBadge({
  team,
  sportName,
  size = 44,
}: {
  team: { id: string; logo_url?: string | null; kit_colour?: string | null };
  sportName?: string | null;
  size?: number;
}) {
  const colour = team.kit_colour || kitColour(team.id);
  const box: CSSProperties = { width: size, height: size, borderRadius: Math.round(size * 0.28) };
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }}>
      {team.logo_url ? (
        <img src={team.logo_url} alt="" style={box} className="object-cover" />
      ) : (
        <span style={{ ...box, background: `color-mix(in srgb, ${colour} 14%, var(--surface))` }} className="flex items-center justify-center">
          <Shirt size={Math.round(size * 0.62)} fill={colour} stroke={colour} strokeWidth={1.2} aria-hidden="true" />
        </span>
      )}
      {sportName ? <CornerBadge name={sportName} size={Math.round(size * 0.45)} /> : null}
    </span>
  );
}
