import { useEffect, useState } from 'react';
import { CROWD_LABELS } from '@chabuka/shared';
import { Link } from 'react-router-dom';
import { MapPin, Repeat } from 'lucide-react';
import { LEVEL_LABELS, dayIn, hasSides, turnout } from '@chabuka/shared';
import { fetchMatchPeople, type MatchListing, type MatchPerson } from '../lib/matches';
import { priceLabel } from '../lib/waitapp';
import { WhatsAppInvite } from './ShareInvite';
import { Avatar, Badge, ButtonLink, Meter, cx } from './ui';
import { SportIcon, sportBackdrop as backdropFor } from './ui/sport';


// Sport names are stored lower-case ("basketball"); show them as names.
export function sportLabel(name: string | null | undefined): string {
  return (name ?? '').replace(/\b\w/g, (c) => c.toUpperCase());
}

// The sport photo lives with the other sport identity pieces; re-exported here for existing imports.
export { sportBackdrop } from './ui/sport';

// Every time here is read on the clock where the game is played (`zone`); without one, on this device's.
type Zone = string | null | undefined;
const fmt = (at: Date, zone: Zone, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, { ...options, ...(zone ? { timeZone: zone } : {}) }).format(at);
const dayNumber = (at: Date, zone: Zone) => {
  if (!zone) return Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / 86400000;
  return Date.parse(dayIn(at, zone)) / 86400000;
};
const daysAway = (iso: string, zone: Zone) => dayNumber(new Date(iso), zone) - dayNumber(new Date(), zone);

// "Today", "Tomorrow", or "Sat 16 Nov".
export function dayLabel(iso: string, zone?: Zone): string {
  const diff = daysAway(iso, zone);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return fmt(new Date(iso), zone, { weekday: 'short', day: 'numeric', month: 'short' });
}

// Fits a 44px date block: "Today", "Tmrw", or the weekday ("Sat").
export function dayShort(iso: string, zone?: Zone): string {
  const label = dayLabel(iso, zone);
  if (label === 'Today' || label === 'Yesterday') return label === 'Today' ? 'Today' : 'Yday';
  if (label === 'Tomorrow') return 'Tmrw';
  return fmt(new Date(iso), zone, { weekday: 'short' });
}

export function timeLabel(iso: string, zone?: Zone): string {
  return fmt(new Date(iso), zone, { hour: '2-digit', minute: '2-digit' });
}

export function placeLabel(l: MatchListing): string {
  return [l.venue?.name ?? l.match.venue_name, l.match.area ?? l.venue?.area].filter(Boolean).join(' · ') || 'Place to be confirmed';
}

// Status word for a game, or null when it is simply open with room.
export function statusBadge(l: MatchListing): { label: string; tone: 'live' | 'hl' | 'muted' | 'brand' } | null {
  const m = l.match;
  if (m.status === 'cancelled') return { label: 'Cancelled', tone: 'live' };
  if (m.status === 'postponed') return { label: 'Postponed', tone: 'hl' };
  // A run has no result to wait for: once it is over it is done.
  const outing = m.kind === 'players' && !hasSides(l.sport?.name);
  if (outing && (m.status === 'finished' || m.status === 'no_result' || Date.now() - new Date(m.starts_at).getTime() > 4 * 3600 * 1000)) return { label: 'Done', tone: 'muted' };
  if (m.status === 'finished') return { label: 'Finished', tone: 'muted' };
  if (m.status === 'no_result') return { label: 'No result', tone: 'muted' };
  const startedAgo = Date.now() - new Date(m.starts_at).getTime();
  if (startedAgo > 4 * 3600 * 1000) return { label: 'Awaiting result', tone: 'muted' };
  if (startedAgo >= 0) return { label: 'Under way', tone: 'live' };
  if (m.kind === 'players' && (m.status === 'full' || (m.capacity != null && l.joinedCount >= m.capacity))) return { label: 'Full', tone: 'muted' };
  return null;
}

interface Props {
  listing: MatchListing;
  // Tile: fixed-width card for horizontal carousels. Row: full-width list item.
  variant?: 'tile' | 'row';
  onJoin?: (listing: MatchListing) => void;
  busy?: boolean;
  /** Later games of the same weekly series, shown as one line instead of their own cards. */
  laterDates?: string[];
}

/** "Every Thursday · next 24 Dec, 31 Dec" for a weekly series. */
export function seriesLine(startsAt: string, laterDates: string[], zone?: Zone): string {
  const next = laterDates.slice(0, 2).map((d) => fmt(new Date(d), zone, { day: 'numeric', month: 'short' }));
  return `Every ${fmt(new Date(startsAt), zone, { weekday: 'long' })}${next.length ? ` · next ${next.join(', ')}` : ''}`;
}

export default function GameCard({ listing, variant = 'row', onJoin, busy, laterDates }: Props) {
  const { match, sport, joinedCount, isParticipant, isOrganiser, ticketing } = listing;
  const status = statusBadge(listing);
  const open = !status && match.kind === 'players';
  const href = `/games/${match.id}`;
  const canJoin = open && !isParticipant && !ticketing && onJoin;

  const mine = isOrganiser ? 'You host' : isParticipant ? 'You’re in' : null;

  return (
    <article
      className={cx(
        'relative flex flex-col gap-2.5 rounded-2xl border border-line bg-surface p-3.5',
        variant === 'tile' ? 'w-[272px] shrink-0' : 'w-full',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <Badge tone="brand">
            <span className="inline-flex items-center gap-1">
              <SportIcon name={sport?.name} size={12} strokeWidth={2.2} />
              {sport ? sportLabel(sport.name) : 'Game'}
              {match.format ? ` · ${match.format}` : ''}
            </span>
          </Badge>
          {match.kind === 'team-vs-team' ? <Badge tone="muted">Team game</Badge> : null}
          {match.crowd && match.crowd !== 'adults' ? <Badge tone="muted">{CROWD_LABELS[match.crowd]}</Badge> : null}
        </span>
        {status ? (
          <Badge tone={status.tone}>{status.label}</Badge>
        ) : (
          <span className={cx('text-[12px] font-bold', dayLabel(match.starts_at, match.time_zone) === 'Today' ? 'rounded-full bg-hl px-2 py-0.5 text-hl-text' : 'text-muted')}>
            {dayLabel(match.starts_at, match.time_zone)}
          </span>
        )}
      </div>

      <div className="flex items-baseline gap-2.5">
        <span className="tnum text-[24px] font-extrabold leading-none tracking-[-0.03em]">{timeLabel(match.starts_at, match.time_zone)}</span>
        {status || dayLabel(match.starts_at, match.time_zone) === 'Today' ? <span className="text-[13px] font-semibold text-muted">{dayLabel(match.starts_at, match.time_zone)}</span> : null}
      </div>

      <Link to={href} className="font-bold text-ink no-underline [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-2xl after:content-['']">
        {match.title}
      </Link>

      <span className="flex items-center gap-1.5 text-[13px] text-muted">
        <MapPin size={14} aria-hidden="true" />
        <span className="truncate">{placeLabel(listing)}</span>
      </span>

      {laterDates && laterDates.length > 0 ? (
        <span className="flex items-center gap-1.5 text-[13px] font-semibold text-brand-text">
          <Repeat size={14} aria-hidden="true" />
          <span className="truncate">{seriesLine(match.starts_at, laterDates, match.time_zone)}</span>
        </span>
      ) : null}

      {match.kind === 'players' ? (
        <div className="flex flex-col gap-1.5 border-t border-line pt-2.5">
          <div className="flex items-center justify-between gap-2 text-[13px]">
            <span className="text-muted">
              <strong className="tnum text-ink">{turnout(joinedCount, match.capacity).count}</strong>
              {open && turnout(joinedCount, match.capacity).left ? ` · ${turnout(joinedCount, match.capacity).left}` : ''}
              {match.level ? ` · ${LEVEL_LABELS[match.level]}` : ''}
            </span>
            {ticketing ? <span className="font-bold text-ink">{priceLabel(ticketing)}</span> : null}
          </div>
          {match.capacity != null ? <Meter value={joinedCount} max={match.capacity} /> : null}
        </div>
      ) : null}

      {mine || canJoin ? (
        <div className="relative z-10 flex items-center justify-between gap-2">
          {mine ? <span className="text-[13px] font-bold text-brand-text">{mine}</span> : <span />}
          {canJoin ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => onJoin?.(listing)}
              className="h-9 cursor-pointer rounded-[10px] border-0 bg-brand px-4 text-[13px] font-bold text-on-brand disabled:opacity-50"
            >
              {busy ? 'Joining…' : 'Join'}
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function countdownWords(iso: string, zone?: Zone): string {
  const days = daysAway(iso, zone);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return `In ${days} days`;
}

/**
 * Today's hero: the next game you play, big, with its sport photo, who's in and the two things you do with it
 * (invite people, open it).
 */
export function NextGameHero({ listing, laterDates = [] }: { listing: MatchListing; laterDates?: string[] }) {
  const { match, sport, venue, joinedCount, isOrganiser } = listing;
  const [people, setPeople] = useState<MatchPerson[]>([]);
  useEffect(() => {
    let live = true;
    fetchMatchPeople(match.id, match.organiser_id)
      .then((r) => {
        if (live) setPeople(r.players);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [match.id, match.organiser_id]);

  const status = statusBadge(listing);
  const players = match.kind === 'players';
  const spotsLeft = match.capacity == null ? Infinity : Math.max(0, match.capacity - joinedCount);
  const place = venue?.name ?? match.venue_name ?? match.area ?? venue?.area ?? null;
  const canInvite = players && !status && (isOrganiser || listing.isParticipant || match.visibility !== 'private');
  const shown = people.slice(0, 4);

  return (
    <article className="overflow-hidden rounded-[20px] border border-line bg-surface shadow-[var(--shadow-lg)]">
      <Link to={`/games/${match.id}`} className="relative block h-[150px] text-white no-underline">
        <img src={backdropFor(sport?.name, match.format, false, true)} alt="" className="h-full w-full object-cover" />
        <span className="absolute inset-0 bg-black/40" aria-hidden="true" />
        <span className="absolute left-3.5 top-3 inline-flex items-center gap-1.5 rounded-full bg-white/90 px-2.5 py-1 text-[12px] font-bold text-[#1b3fd8]">
          <SportIcon name={sport?.name} size={13} strokeWidth={2.2} />
          {sport ? sportLabel(sport.name) : 'Game'}
          {match.format ? ` · ${match.format}` : ''}
        </span>
        <span className="absolute right-3.5 top-3 rounded-full bg-hl px-2.5 py-1 text-[12px] font-bold text-hl-text">{status ? status.label : countdownWords(match.starts_at, match.time_zone)}</span>
        <span className="absolute bottom-3 left-4">
          <span className="tnum block text-[34px] font-extrabold leading-none tracking-[-0.03em]">{timeLabel(match.starts_at, match.time_zone)}</span>
          <span className="block text-[13px] font-semibold">
            {fmt(new Date(match.starts_at), match.time_zone, { weekday: 'long', day: 'numeric', month: 'long' })}
            {place ? ` · ${place}` : ''}
          </span>
        </span>
      </Link>
      <div className="flex flex-col gap-3 px-4 pb-4 pt-3.5">
        <div className="flex items-center justify-between gap-2">
          <Link to={`/games/${match.id}`} className="min-w-0 truncate text-[18px] font-extrabold text-ink no-underline">
            {match.title}
          </Link>
          <span className="shrink-0 rounded-full bg-brand-soft px-2 py-0.5 text-[12px] font-bold text-brand-text">{isOrganiser ? 'You host' : 'You’re in'}</span>
        </div>
        {players ? (
          <>
            <div className="flex items-center gap-2.5">
              <span className="flex">
                {shown.map((p, i) => (
                  <span key={p.id} className={cx('rounded-full border-2 border-surface', i > 0 && '-ml-2')}>
                    <Avatar name={p.name} src={p.photoUrl} size={28} />
                  </span>
                ))}
                {spotsLeft > 0 ? <span className={cx('h-8 w-8 rounded-full border-2 border-dashed border-line-strong', shown.length > 0 && '-ml-2')} aria-hidden="true" /> : null}
              </span>
              <span className="text-[13px] text-muted">
                <strong className="tnum text-ink">{turnout(joinedCount, match.capacity).count}</strong>
                {turnout(joinedCount, match.capacity).left ? ` · ${turnout(joinedCount, match.capacity).left}` : ''}
              </span>
            </div>
            {match.capacity != null ? <Meter value={joinedCount} max={match.capacity} /> : null}
          </>
        ) : null}
        <div className={cx('grid gap-2.5', canInvite ? 'grid-cols-2' : 'grid-cols-1')}>
          {canInvite ? <WhatsAppInvite matchId={match.id} block /> : null}
          <ButtonLink to={`/games/${match.id}`} block>
            View
          </ButtonLink>
        </div>
        {laterDates.length > 0 ? (
          <span className="flex items-center gap-1.5 text-[13px] text-muted">
            <Repeat size={14} aria-hidden="true" />
            {seriesLine(match.starts_at, laterDates, match.time_zone)}
          </span>
        ) : null}
      </div>
    </article>
  );
}
