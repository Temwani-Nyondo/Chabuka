import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarCheck, ChevronRight, Lock, Users } from 'lucide-react';
import { formatMoney, isBookable } from '@chabuka/shared';
import type { PublicSlot, PublicSpace } from '../../lib/venuePublic';
import { Chip, cx } from '../ui';

// Every time of the day with its state, not only the free ones.

const PARTS = [
  { name: 'Morning', from: '00:00' },
  { name: 'Afternoon', from: '12:00' },
  { name: 'Evening', from: '17:00' },
] as const;
const partOf = (start: string) => [...PARTS].reverse().find((p) => start >= p.from)!.name;

function priceOf(slot: PublicSlot, space: PublicSpace): string {
  if (!slot.price) return 'Free';
  const p = formatMoney(slot.price, space.currency);
  if (space.booking_kind === 'tee') return `${p} a player`;
  return slot.name ? p : `${p} an hour`;
}

function Join({ slot }: { slot: PublicSlot }) {
  const g = slot.game!;
  return (
    <Link
      to={`/games/${g.id}`}
      className="flex items-center gap-2 rounded-xl px-3 py-2 text-[13px] font-semibold no-underline"
      style={{ background: 'var(--slot-game-bg)', color: 'var(--slot-game)' }}
    >
      <Users size={15} />
      <span className="min-w-0 flex-1 truncate">
        {g.sport ?? g.title}, {g.placesLeft == null ? 'open to everyone' : g.placesLeft === 0 ? 'full' : `${g.placesLeft} ${g.placesLeft === 1 ? 'place' : 'places'} left`}
      </span>
      <span className="inline-flex items-center font-bold">{g.placesLeft === 0 ? 'View' : 'Join'}<ChevronRight size={14} /></span>
    </Link>
  );
}

function Slot({ slot, space, onPick }: { slot: PublicSlot; space: PublicSpace; onPick: (s: PublicSlot) => void }) {
  const can = isBookable(slot);
  const state = slot.mine && !can ? 'mine' : slot.game && !can ? 'game' : slot.state;
  const tee = space.booking_kind === 'tee';
  const left = tee ? `${slot.unitsFree} ${slot.unitsFree === 1 ? 'place' : 'places'}` : space.unit_count > 1 && can ? `${slot.unitsFree} left` : null;
  const word: Record<string, string> = {
    free: left ?? 'Free',
    last: 'Last one',
    booked: 'Booked',
    closed: slot.reason || 'Closed',
    past: 'Gone',
    soon: 'Too soon to book',
    far: 'Not open yet',
    mine: 'Yours',
    game: 'Open to join',
  };
  const time = (
    <span className="flex w-[64px] shrink-0 flex-col">
      <span className="text-[17px] font-extrabold leading-tight tabular-nums">{slot.start}</span>
      <span className="text-[12px] tabular-nums opacity-70">{slot.end}</span>
    </span>
  );
  const middle = (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-[14px] font-bold">{slot.name || (tee ? 'Tee time' : space.name)}</span>
      <span className="block truncate text-[12px] font-semibold">
        {slot.mine ? 'Yours' : null}
        {slot.mine && can ? ', ' : null}
        {slot.mine && !can ? null : word[state]}
      </span>
    </span>
  );

  if (can) {
    const edge = slot.mine ? 'var(--slot-mine)' : state === 'last' ? 'var(--slot-last)' : 'var(--slot-free)';
    return (
      <div className="flex flex-col gap-1">
        <button
          type="button"
          onClick={() => onPick(slot)}
          className="flex min-h-[60px] w-full cursor-pointer items-center gap-3 rounded-2xl border border-line py-2 pl-3 pr-3 text-left text-ink hover:border-line-strong"
          style={{ borderLeft: `5px solid ${edge}`, background: state === 'last' ? 'var(--slot-last-bg)' : 'var(--surface)' }}
        >
          {time}
          {middle}
          <span className="shrink-0 text-[14px] font-bold" style={{ color: edge }}>{priceOf(slot, space)}</span>
          <ChevronRight size={16} className="shrink-0 text-muted" />
        </button>
        {slot.game ? <Join slot={slot} /> : null}
      </div>
    );
  }
  if (state === 'game') {
    return (
      <div className="flex flex-col gap-1 rounded-2xl p-1" style={{ background: 'var(--slot-game-bg)' }}>
        <div className="flex items-center gap-3 px-3 pt-2 text-ink">{time}{middle}</div>
        <Join slot={slot} />
      </div>
    );
  }
  return (
    <div
      className={cx('flex min-h-[56px] items-center gap-3 rounded-2xl px-3 py-2', state === 'closed' ? 'slot-hatched text-muted' : state === 'mine' ? 'text-white' : 'bg-surface-2 text-muted', state === 'past' && 'opacity-50')}
      style={state === 'mine' ? { background: 'var(--slot-mine)' } : undefined}
    >
      {time}
      {middle}
      {state === 'mine' ? <CalendarCheck size={18} /> : state === 'booked' ? <Lock size={15} /> : null}
    </div>
  );
}

export default function SlotList({ slots, space, onPick }: { slots: PublicSlot[]; space: PublicSpace; onPick: (s: PublicSlot) => void }) {
  const [type, setType] = useState('');
  const [earlier, setEarlier] = useState(false);
  const types = [...new Map(slots.filter((s) => s.name && s.sessionId !== 'tee').map((s) => [s.sessionId, s.name])).entries()];
  const chosen = types.some(([id]) => id === type) ? type : '';
  const listed = slots.filter((s) => !chosen || s.sessionId === chosen);
  const gone = listed.filter((s) => s.state === 'past' && !s.mine);
  const shown = earlier ? listed : listed.filter((s) => !gone.includes(s));
  return (
    <div className="flex flex-col gap-3">
      {types.length > 1 ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Kind of booking">
          <Chip on={!chosen} onClick={() => setType('')}>All</Chip>
          {types.map(([id, name]) => (
            <Chip key={id} on={chosen === id} onClick={() => setType(id)}>{name}</Chip>
          ))}
        </div>
      ) : null}
      {gone.length ? (
        <button type="button" onClick={() => setEarlier((v) => !v)} className="min-h-11 cursor-pointer self-start border-0 bg-transparent p-0 text-[14px] font-semibold text-muted underline">
          {earlier ? 'Hide earlier times' : `Show ${gone.length} earlier ${gone.length === 1 ? 'time' : 'times'}`}
        </button>
      ) : null}
      {PARTS.map((part) => {
        const list = shown.filter((s) => partOf(s.start) === part.name);
        if (!list.length) return null;
        const free = list.filter(isBookable).length;
        return (
          <div key={part.name}>
            <p className="m-0 mb-1.5 flex items-baseline justify-between text-[13px] font-bold">
              <span className="uppercase tracking-[0.06em]">{part.name}</span>
              <span className="font-semibold text-muted">{free === 0 ? 'none free' : `${free} free`}</span>
            </p>
            <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
              {list.map((s) => (
                <Slot key={s.key} slot={s} space={space} onPick={onPick} />
              ))}
            </div>
          </div>
        );
      })}
      {!listed.length ? <p className="m-0 text-[14px] text-muted">No times this day. Try another day.</p> : null}
    </div>
  );
}
