import { useMemo } from 'react';
import { addDaysYmd, hourCells, openWindowFor, venueTime, venueYmd } from '@chabuka/shared';
import type { CellState, HourCell } from '@chabuka/shared';
import type { CalendarView } from '../lib/venueBooking';
import { dayChip } from '../lib/venueBooking';
import { cx } from './ui';

// The owner's calendar: a week strip (with how busy each day is), then the chosen day as an hour grid with one column
// per space. The same grid for a Chabuka-only venue and a WaitApp-linked one.

const CELL: Record<CellState, string> = {
  free: 'bg-surface border-line-strong text-muted hover:border-brand',
  partly: 'bg-brand-soft border-brand-soft text-brand-text',
  requested: 'bg-hl border-hl text-hl-text',
  booked: 'bg-brand border-brand text-on-brand',
  closed: 'slot-hatched border-line text-muted line-through',
  past: 'bg-surface-2 border-line text-muted opacity-60',
  shut: 'bg-surface-2 border-transparent text-muted opacity-50',
};

const LABEL: Record<CellState, string> = {
  free: 'Free',
  partly: 'Part booked',
  requested: 'Requested',
  booked: 'Booked',
  closed: 'Closed',
  past: '',
  shut: '',
};

export function CalendarLegend() {
  return (
    <div className="flex flex-wrap gap-3 text-[12px] text-muted">
      {(['free', 'partly', 'requested', 'booked', 'closed'] as CellState[]).map((s) => (
        <span key={s} className="inline-flex items-center gap-1.5">
          <span className={cx('h-3 w-3 rounded border', CELL[s].split(' hover:')[0])} />
          {LABEL[s]}
        </span>
      ))}
    </div>
  );
}

/** What a partly taken hour of a single pitch still has: "Free from 18:30". */
function partLabel(cell: HourCell, units: number): string {
  if (cell.state !== 'partly' || units > 1 || !cell.booked || !cell.freeFrom || !cell.freeTo) return LABEL[cell.state];
  if (cell.freeFrom > cell.start) return `Free from ${cell.freeFrom}`;
  return `Free to ${cell.freeTo}`;
}

/** One space's hours on one day. The range is the venue's opening hours, so every space's rows line up. */
export function dayCells(cal: CalendarView, s: CalendarView['spaces'][number], date: string): HourCell[] {
  const open = openWindowFor(date, cal.hours);
  // A booking made before the hours were narrowed is still there to be opened and cancelled.
  const starts = open ? [Math.floor(open.open / 60)] : [];
  const ends = open ? [Math.ceil(open.close / 60)] : [];
  for (const b of liveOn(cal, date)) {
    const hour = Number(venueTime(b.startsAt, cal.timeZone).slice(0, 2));
    starts.push(hour);
    ends.push(Math.min(24, hour + Math.max(1, Math.ceil((Date.parse(b.endsAt) - Date.parse(b.startsAt)) / 3_600_000))));
  }
  return hourCells({
    date,
    timeZone: cal.timeZone,
    hours: cal.hours,
    spaceId: s.id,
    unitCount: s.unit_count,
    bookings: cal.bookings
      .filter((b) => b.spaceId === s.id && (b.status === 'confirmed' || b.status === 'requested'))
      .map((b) => ({ id: b.id, unit_no: b.unitNo, starts_at: b.startsAt, ends_at: b.endsAt, status: b.status })),
    closures: cal.closures.map((c) => ({ space_id: c.space_id, starts_at: c.starts_at, ends_at: c.ends_at })),
    fromHour: starts.length ? Math.min(...starts) : 8,
    toHour: ends.length ? Math.max(...ends) : 22,
  });
}

const liveOn = (cal: CalendarView, date: string) => cal.bookings.filter((b) => (b.status === 'confirmed' || b.status === 'requested') && venueYmd(b.startsAt, cal.timeZone) === date);

export default function VenueCalendar({
  cal,
  from,
  date,
  onDate,
  onCell,
}: {
  cal: CalendarView;
  from: string;
  date: string;
  onDate: (d: string) => void;
  onCell: (spaceId: string, cell: HourCell) => void;
}) {
  // A space switched off keeps its column on a day it is still booked.
  const booked = new Set(liveOn(cal, date).map((b) => b.spaceId));
  const spaces = cal.spaces.filter((s) => s.active || booked.has(s.id));
  const shut = !openWindowFor(date, cal.hours) && booked.size === 0;
  const days = Array.from({ length: 7 }, (_, i) => addDaysYmd(from, i));
  const today = venueYmd(new Date(), cal.timeZone);

  const perDay = useMemo(() => {
    const m = new Map<string, { booked: number; requested: number }>();
    for (const b of cal.bookings) {
      const d = venueYmd(b.startsAt, cal.timeZone);
      const cur = m.get(d) ?? { booked: 0, requested: 0 };
      if (b.status === 'confirmed') cur.booked += 1;
      if (b.status === 'requested') cur.requested += 1;
      m.set(d, cur);
    }
    return m;
  }, [cal.bookings, cal.timeZone]);

  const columns = spaces.map((s) => ({ space: s, cells: dayCells(cal, s, date) }));
  const hours = columns[0]?.cells.map((c) => c.start) ?? [];

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-7 gap-1.5" role="group" aria-label="Choose a day">
        {days.map((d) => {
          const c = dayChip(d);
          const n = perDay.get(d);
          const on = d === date;
          return (
            <button
              key={d}
              type="button"
              onClick={() => onDate(d)}
              aria-pressed={on}
              className={cx(
                'flex cursor-pointer flex-col items-center gap-0.5 rounded-xl border py-2 text-[12px] font-semibold',
                on ? 'border-brand bg-brand text-on-brand' : 'border-line bg-surface text-ink hover:bg-surface-2',
              )}
            >
              <span className={on ? '' : 'text-muted'}>{d === today ? 'Today' : c.dow}</span>
              <span className="text-[17px] font-bold leading-none">{c.day}</span>
              <span className={cx('text-[11px]', on ? '' : 'text-muted')}>
                {[n?.booked ? `${n.booked} in` : '', n?.requested ? `${n.requested} ?` : ''].filter(Boolean).join(', ') || ' '}
              </span>
            </button>
          );
        })}
      </div>

      {spaces.length === 0 ? null : shut ? (
        <p className="m-0 text-[14px] text-muted">Closed all day under your opening hours.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-1" style={{ minWidth: 72 + spaces.length * 110 }}>
            <thead>
              <tr>
                <th className="w-14" />
                {columns.map(({ space }) => (
                  <th key={space.id} className="truncate px-1 pb-1 text-left text-[13px] font-bold">
                    {space.name}
                    {space.unit_count > 1 ? <span className="ml-1 font-semibold text-muted">x{space.unit_count}</span> : null}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {hours.map((h, row) => (
                <tr key={h}>
                  <td className="pr-1 text-right align-top text-[12px] font-semibold text-muted">{h}</td>
                  {columns.map(({ space, cells }) => {
                    const cell = cells[row]!;
                    const clickable = cell.state !== 'shut' || cell.bookingIds.length > 0;
                    return (
                      <td key={space.id} className="p-0">
                        <button
                          type="button"
                          disabled={!clickable}
                          onClick={() => onCell(space.id, cell)}
                          className={cx(
                            'flex h-11 w-full cursor-pointer items-center justify-between rounded-lg border px-2 text-left text-[12px] font-semibold disabled:cursor-default',
                            CELL[cell.state],
                          )}
                          aria-label={`${space.name} ${cell.start}: ${partLabel(cell, space.unit_count) || 'unavailable'}`}
                        >
                          <span className="truncate">{partLabel(cell, space.unit_count) || (cell.bookingIds.length ? 'Booked' : '')}</span>
                          {space.unit_count > 1 && (cell.booked > 0 || cell.requested > 0) ? (
                            <span>
                              {cell.booked}/{cell.units}
                            </span>
                          ) : null}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
