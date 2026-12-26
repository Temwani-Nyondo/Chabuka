import { useState } from 'react';
import { ChevronDown, Clock } from 'lucide-react';
import { DAY_KEYS, addDaysYmd, openStatus, openWindowFor, venueTime, venueYmd, weekdayOf } from '@chabuka/shared';
import type { WeeklyHours } from '@chabuka/shared';
import { longDay } from '../../lib/venueBooking';
import type { PublicVenueView } from '../../lib/venuePublic';
import { cx } from '../ui';

const NAMES: Record<string, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };

const hm = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

// "Open now, closes 22:00" or "Closed, opens 08:00 tomorrow". Tap for the week and coming closures.
export default function OpenHours({ hours, closures, zone }: { hours: WeeklyHours; closures: PublicVenueView['closures']; zone?: string }) {
  const [open, setOpen] = useState(false);
  const status = openStatus(hours, closures, new Date(), zone);
  const today = venueYmd(new Date(), zone);
  const when = (ymd: string) => (ymd === today ? 'today' : ymd === addDaysYmd(today, 1) ? 'tomorrow' : `on ${longDay(ymd).split(/[ ,]/)[0]}`);
  const line = status.open
    ? status.always
      ? 'Open now'
      : `Open now${status.closesAt ? `, closes ${status.closesAt}` : ''}`
    : status.next
      ? `Closed, opens ${status.next.time} ${when(status.next.ymd)}`
      : 'Closed';
  const todayKey = DAY_KEYS[weekdayOf(today)]!;
  const coming = closures.filter((c) => !c.space_id).slice(0, 4);
  return (
    <div className="rounded-2xl border border-line bg-surface">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-4 py-3 text-left">
        <Clock size={18} style={{ color: status.open ? 'var(--slot-free)' : 'var(--loss)' }} />
        <span className="flex-1 text-[15px] font-bold" style={{ color: status.open ? 'var(--slot-free)' : 'var(--loss)' }}>{line}</span>
        <span className="text-[13px] font-semibold text-muted">Hours</span>
        <ChevronDown size={16} className={cx('text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open ? (
        <div className="border-t border-line px-4 py-3 text-[14px]">
          {DAY_KEYS.map((key, i) => {
            // A date that falls on this weekday, to read its window the same way bookings do.
            const date = addDaysYmd(today, (i - weekdayOf(today) + 7) % 7);
            const w = openWindowFor(date, hours);
            return (
              <div key={key} className={cx('flex justify-between py-1', key === todayKey && 'font-bold')}>
                <span>{NAMES[key]}</span>
                <span className={w ? '' : 'text-muted'}>{w ? (w.open === 0 && w.close >= 1440 ? '24 hours' : `${hm(w.open)} to ${hm(w.close)}`) : 'Closed'}</span>
              </div>
            );
          })}
          {coming.length ? (
            <div className="mt-2 border-t border-line pt-2">
              <p className="m-0 mb-1 text-[13px] font-bold text-muted">Coming closures</p>
              {coming.map((c) => (
                <p key={c.id} className="m-0 text-[13px]">
                  {longDay(venueYmd(c.starts_at, zone))}, {venueTime(c.starts_at, zone)}
                  {venueYmd(c.ends_at, zone) === venueYmd(c.starts_at, zone) ? ` to ${venueTime(c.ends_at, zone)}` : ` to ${longDay(venueYmd(c.ends_at, zone))}`}
                  {c.reason ? `: ${c.reason}` : ''}
                </p>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
