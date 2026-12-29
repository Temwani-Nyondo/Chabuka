import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { addDaysYmd, isBookable, slotRun, venueYmd } from '@chabuka/shared';
import { useAuth } from '../../auth/AuthContext';
import { longDay } from '../../lib/venueBooking';
import { stashPendingNext } from '../../lib/pendingInvite';
import { fetchPublicCalendar } from '../../lib/venuePublic';
import type { PublicDay, PublicSlot, PublicVenueView } from '../../lib/venuePublic';
import { ErrorNote, Skeleton } from '../ui';
import BookingSheet from './BookingSheet';
import type { BookingFixed } from './BookingSheet';
import MonthCalendar, { loadOf, monthDays, weekStart } from './MonthCalendar';
import SlotList from './SlotList';
import SpaceCards from './SpaceCards';

// Space, day, time: the one booking screen, used by the venue page and by fixtures and games. Signed out, everything
// shows and booking works with a name and email; signing in adds team bookings and open games.

export default function VenueBooker({ view, fixed, narrow, onBooked }: { view: PublicVenueView; fixed?: BookingFixed; narrow?: boolean; onBooked?: () => void }) {
  const { session, user } = useAuth();
  const token = session?.access_token;
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const venueId = view.venue.id;
  const today = venueYmd(new Date(), view.venue.timeZone);

  const wantedDate = params.get('date') ?? fixed?.date ?? '';
  const [spaceId, setSpaceId] = useState(() => view.spaces.find((s) => s.id === params.get('space'))?.id ?? view.spaces[0]?.id ?? '');
  const [date, setDate] = useState(() => (/^\d{4}-\d{2}-\d{2}$/.test(wantedDate) && wantedDate >= today ? wantedDate : today));
  const [expanded, setExpanded] = useState(() => !narrow && typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches);
  const [month, setMonth] = useState(() => date.slice(0, 7));
  const [days, setDays] = useState<Map<string, PublicDay>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<PublicSlot | null>(null);
  const [round, setRound] = useState(0);
  const space = view.spaces.find((s) => s.id === spaceId) ?? view.spaces[0];

  // Whole months at a time: the one on show, and both months a week can straddle.
  const months = useMemo(() => {
    const week = weekStart(date);
    return [...new Set([expanded ? month : date.slice(0, 7), date.slice(0, 7), week.slice(0, 7), addDaysYmd(week, 6).slice(0, 7)])].filter((m) => m >= today.slice(0, 7)).sort();
  }, [date, month, expanded, today]);
  const loaded = useRef(new Set<string>());

  useEffect(() => {
    loaded.current = new Set();
    setDays(new Map());
  }, [spaceId, token, round]);

  useEffect(() => {
    if (!space) return;
    for (const m of months) {
      if (loaded.current.has(m)) continue;
      loaded.current.add(m);
      const all = monthDays(m);
      const from = all[0]! < today ? today : all[0]!;
      const asked = loaded.current;
      fetchPublicCalendar(venueId, space.id, from, all.filter((d) => d >= from).length, token)
        .then((r) => {
          if (asked !== loaded.current) return; // another space was chosen meanwhile
          setError(null);
          setDays((cur) => new Map([...cur, ...r.days.map((d) => [d.date, d] as const)]));
        })
        .catch((e: unknown) => {
          asked.delete(m);
          setError(e instanceof Error ? e.message : 'Could not load the times.');
        });
    }
  }, [months, venueId, space, token, today, round]);

  // A guest who would rather sign in comes back to this very time.
  const signIn = useCallback(() => {
    if (!pick) return;
    const q = new URLSearchParams(location.search);
    q.set('space', spaceId);
    q.set('date', date);
    q.set('at', pick.key);
    const from = `${location.pathname}?${q.toString()}`;
    stashPendingNext(from);
    navigate('/login', { state: { from } });
  }, [pick, location, spaceId, date, navigate]);

  // Back from signing in: open the time that was chosen.
  const day = days.get(date);
  const at = params.get('at');
  useEffect(() => {
    if (!at || !user || !day) return;
    const slot = day.slots.find((s) => s.key === at);
    if (slot && isBookable(slot)) setPick(slot);
    setParams(
      (cur) => {
        cur.delete('at');
        return cur;
      },
      { replace: true },
    );
  }, [at, user, day, setParams]);

  if (!space) return null;

  const select = (d: string) => {
    setDate(d);
    setMonth(d.slice(0, 7));
  };
  const load = loadOf(day);

  return (
    <div className="flex flex-col gap-4">
      <SpaceCards spaces={view.spaces} sports={view.venue.sports} chosen={space.id} onChoose={setSpaceId} />
      <div className={narrow ? 'flex flex-col gap-4' : 'grid grid-cols-1 gap-4 lg:grid-cols-[minmax(320px,380px)_1fr] lg:items-start'}>
        <div className={narrow ? '' : 'lg:sticky lg:top-4'}>
          <MonthCalendar
            today={today}
            selected={date}
            days={days}
            expanded={expanded}
            month={month}
            onSelect={select}
            onMonth={setMonth}
            onExpand={(on) => {
              setExpanded(on);
              setMonth(date.slice(0, 7));
            }}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <p className="m-0 flex items-baseline justify-between gap-2">
            <span className="text-[17px] font-extrabold">{date === today ? 'Today' : longDay(date)}</span>
            <span className="text-[13px] font-semibold" style={{ color: load.bars ? load.colour : 'var(--muted)' }}>{load.word}</span>
          </p>
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          {!day ? (
            error ? null : <Skeleton className="h-48" />
          ) : day.closed ? (
            <p className="slot-hatched m-0 rounded-2xl px-4 py-6 text-center text-[14px] font-semibold text-muted">Closed this day</p>
          ) : (
            <SlotList slots={day.slots} space={space} onPick={setPick} />
          )}
        </div>
      </div>

      {pick ? (
        <BookingSheet
          token={token}
          userId={user?.id}
          onSignIn={signIn}
          venueId={venueId}
          space={space}
          date={date}
          slot={pick}
          run={pick.sessionId && day ? slotRun(day.slots.filter(isBookable), pick.sessionId, pick.start) : undefined}
          linked={view.linked}
          sports={view.venue.sports}
          fixed={fixed}
          onClose={() => setPick(null)}
          onDone={() => {
            setPick(null);
            setRound((r) => r + 1);
            onBooked?.();
          }}
        />
      ) : null}
    </div>
  );
}
