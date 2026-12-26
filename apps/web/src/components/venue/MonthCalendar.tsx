import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { addDaysYmd, weekdayOf } from '@chabuka/shared';
import { dayChip } from '../../lib/venueBooking';
import type { PublicDay } from '../../lib/venuePublic';
import { cx } from '../ui';

// A week strip that opens into the month. Every day says how free it is, in colour and in a word.

export function loadOf(day: PublicDay | undefined): { word: string; colour: string; bars: number } {
  if (!day) return { word: '', colour: 'var(--border-strong)', bars: 0 };
  if (day.closed || day.load === 'closed') return { word: 'Closed', colour: 'var(--border-strong)', bars: 0 };
  if (day.load === 'past') return { word: 'Gone', colour: 'var(--border-strong)', bars: 0 };
  if (day.slots.every((s) => s.state === 'far' || s.state === 'past' || s.state === 'closed')) return { word: 'Later', colour: 'var(--border-strong)', bars: 0 };
  if (day.load === 'full') return { word: 'Full', colour: 'var(--loss)', bars: 0 };
  if (day.load === 'almost') return { word: 'Few', colour: 'var(--slot-last)', bars: 1 };
  if (day.load === 'some') return { word: 'Some', colour: 'var(--slot-free)', bars: 2 };
  return { word: 'Free', colour: 'var(--slot-free)', bars: 3 };
}

/** Days since Monday. `weekdayOf` counts from Sunday; this calendar's columns start on Monday. */
const mondayIndex = (ymd: string) => (weekdayOf(ymd) + 6) % 7;

/** The Monday of the week a date falls in. */
export const weekStart = (ymd: string) => addDaysYmd(ymd, -mondayIndex(ymd));

export function monthDays(month: string): string[] {
  const first = `${month}-01`;
  const [y, m] = month.split('-').map(Number) as [number, number];
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => addDaysYmd(first, i));
}

export const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};

const monthName = (month: string) => new Date(`${month}-15T12:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });

function Bars({ load }: { load: ReturnType<typeof loadOf> }) {
  return (
    <span className="flex gap-0.5" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span key={i} className="h-1 w-2 rounded-full" style={{ background: i < load.bars ? load.colour : 'var(--border)' }} />
      ))}
    </span>
  );
}

export default function MonthCalendar({
  today,
  selected,
  days,
  expanded,
  month,
  onSelect,
  onMonth,
  onExpand,
}: {
  today: string;
  selected: string;
  days: Map<string, PublicDay>;
  expanded: boolean;
  /** The month on show when expanded (YYYY-MM). */
  month: string;
  onSelect: (ymd: string) => void;
  onMonth: (month: string) => void;
  onExpand: (on: boolean) => void;
}) {
  const start = weekStart(selected);
  const grid = expanded ? monthDays(month) : Array.from({ length: 7 }, (_, i) => addDaysYmd(start, i));
  const blanks = expanded ? mondayIndex(grid[0]!) : 0;
  const lastMonth = shiftMonth(today.slice(0, 7), 6);
  const back = () => {
    if (expanded) return onMonth(shiftMonth(month, -1));
    const prev = addDaysYmd(selected, -7);
    onSelect(prev < today ? today : prev);
  };
  const forward = () => (expanded ? onMonth(shiftMonth(month, 1)) : onSelect(addDaysYmd(selected, 7)));
  const canBack = expanded ? month > today.slice(0, 7) : start > weekStart(today);
  const canForward = expanded ? month < lastMonth : selected.slice(0, 7) < lastMonth;
  const nav = 'flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-line bg-surface text-ink disabled:cursor-default disabled:opacity-30';
  return (
    <div className="rounded-2xl border border-line bg-surface p-3">
      <div className="mb-2 flex items-center gap-2">
        <button type="button" className={nav} onClick={back} disabled={!canBack} aria-label={expanded ? 'Month before' : 'Week before'}>
          <ChevronLeft size={17} />
        </button>
        <p className="m-0 flex-1 text-center text-[15px] font-bold">{monthName(expanded ? month : selected.slice(0, 7))}</p>
        <button type="button" className={nav} onClick={forward} disabled={!canForward} aria-label={expanded ? 'Month after' : 'Week after'}>
          <ChevronRight size={17} />
        </button>
        <button type="button" className={cx(nav, expanded && 'border-brand bg-brand-soft text-brand-text')} onClick={() => onExpand(!expanded)} aria-pressed={expanded} aria-label="Whole month">
          <CalendarDays size={17} />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1">
        {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => (
          <span key={d} className="text-center text-[11px] font-bold text-muted">{d}</span>
        ))}
        {Array.from({ length: blanks }, (_, i) => (
          <span key={`b${i}`} />
        ))}
        {grid.map((d) => {
          const load = loadOf(days.get(d));
          const past = d < today;
          const on = d === selected;
          return (
            <button
              key={d}
              type="button"
              disabled={past}
              aria-pressed={on}
              aria-label={`${d}${load.word ? `, ${load.word}` : ''}`}
              onClick={() => onSelect(d)}
              className={cx(
                'flex min-h-14 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border',
                on ? 'border-brand bg-brand text-on-brand' : d === today ? 'border-brand bg-surface text-ink' : 'border-transparent bg-surface-2 text-ink',
                past && 'cursor-default bg-transparent opacity-30',
              )}
            >
              <span className="text-[16px] font-bold leading-none">{dayChip(d).day}</span>
              {past ? null : (
                <>
                  <Bars load={load} />
                  <span className={cx('text-[10px] font-semibold leading-none', on ? '' : 'text-muted')}>{load.word}</span>
                </>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
