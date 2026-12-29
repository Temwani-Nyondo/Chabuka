// Bookings a venue already has, usually in a book at the desk: one day, or the same time on chosen days for weeks or
// months, under the name of whoever has it. Players only see that the time is taken.

import { z } from 'zod';
import { DAY_KEYS, DAY_LABELS, addDaysYmd, weekdayOf } from './venueSpaces.js';
import type { DayKey } from './venueSpaces.js';

export const MAX_HOLD_LINES = 200;
/** A year of one daily hold, inclusive of a leap day. */
export const MAX_HOLD_DAYS = 366;
/** Every date of every line in one go. */
export const MAX_HOLD_BOOKINGS = 3000;

const WEEK: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const isRealDate = (ymd: string) => {
  const t = new Date(`${ymd}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === ymd;
};
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date').refine(isRealDate, 'That date does not exist.');

const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** As an end time, midnight means the end of the day. */
export const holdEndMinutes = (t: string) => (t === '00:00' ? 1440 : minutesOf(t));
const daysBetween = (from: string, until: string) => Math.round((Date.parse(`${until}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export const holdSchema = z
  .object({
    spaceId: z.string().min(1).max(80),
    name: z.string().trim().min(2, 'Who has it?').max(80),
    phone: z.string().trim().max(30).refine((v) => !v || (/^\+?[\d\s().-]+$/.test(v) && v.replace(/\D/g, '').length >= 6), 'That phone number does not look right.').optional(),
    /** Which days of the week. Empty means every day between the two dates. */
    days: z.array(z.enum(DAY_KEYS)).max(7).default([]),
    startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a start time'),
    endTime: z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, 'Choose an end time'),
    from: ymd,
    until: ymd,
    note: z.string().trim().max(200).optional(),
  })
  .refine((v) => holdEndMinutes(v.endTime) > minutesOf(v.startTime), { message: 'The end time must be after the start time.' })
  .refine((v) => v.until >= v.from, { message: 'The last date is before the first.' })
  .refine((v) => daysBetween(v.from, v.until) < MAX_HOLD_DAYS, { message: 'One year at a time is the most.' });
export type Hold = z.infer<typeof holdSchema>;

export const holdBookingsSchema = z.object({
  venueId: z.string().uuid(),
  holds: z.array(holdSchema).min(1, 'Add at least one booking.').max(MAX_HOLD_LINES),
  /** Say what would happen, and change nothing. */
  dryRun: z.boolean().default(false),
});

/** What happens to one line: how many dates get booked, and which cannot be. */
export interface HoldResult {
  index: number;
  dates: number;
  taken: string[];
  already: number;
  past: number;
  problem?: string;
}

/** Every date a hold falls on, in order. */
export function holdDates(hold: { from: string; until: string; days?: DayKey[] }): string[] {
  const out: string[] = [];
  for (let d = hold.from, n = 0; d <= hold.until && n < MAX_HOLD_DAYS; d = addDaysYmd(d, 1), n += 1) {
    if (!hold.days?.length || hold.days.includes(DAY_KEYS[weekdayOf(d)]!)) out.push(d);
  }
  return out;
}

/** "Every day", "Tue and Thu". */
export function holdDaysLabel(days: DayKey[]): string {
  const set = WEEK.filter((d) => days.includes(d)).map((d) => DAY_LABELS[d].slice(0, 3));
  if (set.length === 0 || set.length === 7) return 'Every day';
  return set.length === 1 ? set[0]! : `${set.slice(0, -1).join(', ')} and ${set.at(-1)}`;
}

// --- Reading a filled-in sheet ---------------------------------------------------------------------------------------

export const HOLD_COLUMNS = ['Name', 'Phone', 'Space', 'Days', 'Start time', 'End time', 'First date', 'Last date', 'Note'] as const;

export const HOLD_HELP: string[][] = [
  ['Column', 'What to put', 'Example'],
  ['Name', 'Who has the booking', 'Mwansa Phiri'],
  ['Phone', 'Optional', '0977 000000'],
  ['Space', 'The pitch, court or hall, spelt as on the Spaces sheet', 'Pitch 1'],
  ['Days', 'For a booking that repeats. Leave empty for one day only', 'Tue, Thu  or  Every day  or  Mon-Fri'],
  ['Start time', '24-hour, or with am and pm', '18:00  or  6pm'],
  ['End time', 'Leave empty for one slot', '20:00'],
  ['First date', 'Day, month, year', '05/01/2027'],
  ['Last date', 'The last day it repeats. Leave empty for one day only', '31/03/2027'],
  ['Note', 'Optional', 'Paid up to February'],
];

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Day first, as written here: 5/1/2027, 05-01-27, 5 Jan 2027, or 2027-01-05. Null when it is not a date. */
export function readDate(text: string, today: string): string | null {
  const t = text.trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1');
  const build = (y: number, m: number, d: number) => {
    const out = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return isRealDate(out) ? out : null;
  };
  const year = (v: string | undefined, m: number, d: number) => {
    if (v) return v.length === 2 ? 2000 + Number(v) : Number(v);
    // No year written: the next time that day comes round.
    const now = Number(today.slice(0, 4));
    return (build(now, m, d) ?? '') >= today ? now : now + 1;
  };
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?: .*)?$/.exec(t);
  if (m) return build(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}|\d{2}))?(?: \d{1,2}:\d{2})?$/.exec(t);
  if (m) return build(year(m[3], Number(m[2]), Number(m[1])), Number(m[2]), Number(m[1]));
  m = /^(\d{1,2})[ -]([a-z]{3,9})[ ,-]*(\d{4}|\d{2})?$/.exec(t);
  if (m) {
    const month = MONTHS.indexOf(m[2]!.slice(0, 3)) + 1;
    return month ? build(year(m[3], month, Number(m[1])), month, Number(m[1])) : null;
  }
  return null;
}

/** 18:00, 18h00, 1800, 6pm, 6.30 pm. A bare 18 is 18:00. Null when it is not a time. */
export function readTime(text: string): string | null {
  const m = /^(\d{1,2})(?:[:h.]?(\d{2}))?\s*(am|pm)?$/.exec(text.trim().toLowerCase().replace(/\s*(hrs?|h)$/, ''));
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3] === 'pm' ? 12 : 0);
  }
  if (h > 24 || min > 59 || (h === 24 && min)) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/** "Tue, Thu", "Mon-Fri", "Weekends", "Every day". Empty text is no days. Null when a word is not understood. */
export function readDays(text: string): DayKey[] | null {
  const t = text.trim().toLowerCase();
  if (!t) return [];
  if (/^(every ?day|daily|all( days| week)?|whole week)$/.test(t)) return [...WEEK];
  const found = new Set<DayKey>();
  const day = (word: string) => WEEK.find((d) => new RegExp(`^${d}[a-z]*s?$`).test(word));
  for (const part of t.replace(/\s*(-|–|to)\s*/g, '-').split(/\s*(?:,|&|\/|\+|;|\band\b|\s)\s*/).filter(Boolean)) {
    if (/^weekdays?$/.test(part)) WEEK.slice(0, 5).forEach((d) => found.add(d));
    else if (/^weekends?$/.test(part)) WEEK.slice(5).forEach((d) => found.add(d));
    else {
      const [a, b] = part.split('-').map(day);
      if (!a || (part.includes('-') && !b)) return null;
      if (!b) found.add(a);
      else for (let i = WEEK.indexOf(a); ; i = (i + 1) % 7) {
        found.add(WEEK[i]!);
        if (WEEK[i] === b) break;
      }
    }
  }
  return WEEK.filter((d) => found.has(d));
}

export interface HoldSpace {
  id: string;
  name: string;
  /** How long one slot is here, for a line with no end time. */
  slotMinutes: number;
}

export interface HoldLine {
  /** The row in the file, as Excel numbers it. */
  row: number;
  hold?: Hold;
  problem?: string;
  text: string;
}

const HEADINGS: Record<string, RegExp> = {
  name: /^(name|booked by|customer|client|who)$/i,
  phone: /^(phone|phone number|mobile|contact|number)$/i,
  space: /^(space|pitch|court|field|hall|table|venue)$/i,
  days: /^days?( of the week)?$/i,
  start: /^(start( time)?|from|time)$/i,
  end: /^(end( time)?|to|until time)$/i,
  first: /^(first date|start date|date|from date)$/i,
  last: /^(last date|end date|until|to date|repeat until)$/i,
  note: /^(note|notes|comment)$/i,
};

/** A filled-in sheet as lines to check. A line that cannot be read says why, and the others still go through. */
export function holdsFromRows(rows: string[][], spaces: HoldSpace[], today: string): HoldLine[] {
  const head = rows.findIndex((r) => r.some((c) => HEADINGS['name']!.test(c)) && r.some((c) => HEADINGS['first']!.test(c)));
  if (head < 0) throw new Error('The first sheet needs the headings from the template: Name, Space, Start time, First date and the rest.');
  const at = Object.fromEntries(Object.entries(HEADINGS).map(([key, re]) => [key, rows[head]!.findIndex((c) => re.test(c))]));
  const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return rows.slice(head + 1).map((r, i): HoldLine => {
    const cell = (key: string) => (at[key]! >= 0 ? (r[at[key]!] ?? '').trim() : '');
    const line = { row: head + i + 2, text: [cell('name'), cell('space'), cell('days'), cell('start'), cell('first')].filter(Boolean).join(' · ') };
    const no = (problem: string) => ({ ...line, problem });
    const space = spaces.find((s) => squash(s.name) === squash(cell('space'))) ?? (spaces.length === 1 && !cell('space') ? spaces[0] : undefined);
    if (!space) return no(cell('space') ? `There is no space called "${cell('space')}".` : 'Say which space.');
    const startTime = readTime(cell('start'));
    if (!startTime || startTime === '24:00') return no(cell('start') ? `"${cell('start')}" is not a time.` : 'Give a start time.');
    const slotEnd = minutesOf(startTime) + space.slotMinutes;
    const endTime = cell('end') ? readTime(cell('end')) : `${String(Math.floor(slotEnd / 60)).padStart(2, '0')}:${String(slotEnd % 60).padStart(2, '0')}`;
    if (!endTime) return no(`"${cell('end')}" is not a time.`);
    const from = readDate(cell('first'), today);
    if (!from) return no(cell('first') ? `"${cell('first')}" is not a date. Write it as 05/01/2027.` : 'Give the date.');
    const until = cell('last') ? readDate(cell('last'), from) : from;
    if (!until) return no(`"${cell('last')}" is not a date. Write it as 31/03/2027.`);
    let days = readDays(cell('days'));
    if (!days) return no(`"${cell('days')}" is not a day. Write Mon, Tue and so on.`);
    // A repeat with no days named is weekly, on the first date's day. Every day of the month is asked for by name.
    if (!days.length && until !== from) days = [DAY_KEYS[weekdayOf(from)]!];
    const parsed = holdSchema.safeParse({ spaceId: space.id, name: cell('name'), phone: cell('phone') || undefined, days, startTime, endTime, from, until, note: cell('note') || undefined });
    return parsed.success ? { ...line, hold: parsed.data } : no(parsed.error.issues[0]?.message ?? 'Check this line.');
  });
}
