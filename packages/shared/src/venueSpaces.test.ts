import { describe, expect, it } from 'vitest';
import {
  addClosureSchema,
  dayLoad,
  daySlots,
  fromPrice,
  openSlots,
  slotRun,
  sportsForSpace,
  openStatus,
  slotTypeSchema,
  closuresAsBookings,
  computeSpaceSlots,
  firstFreeUnit,
  hourCells,
  openWindowFor,
  priceLine,
  requestSpaceSchema,
  venueInstant,
  venueTime,
  venueYmd,
  weeklyDates,
  type SlotType,
} from './venueSpaces';

// Same cases as WaitApp's lib/utils/spaceSlots.test.ts, so both apps offer the same times.
const DATE = '2026-11-19';
const BEFORE = new Date('2026-11-18T10:00:00Z');
const win = { open: 8 * 60, close: 12 * 60 };
const booked = (unitId: string, fromH: number, toH: number) => ({
  unitId,
  startsAt: `2026-11-19T${String(fromH - 2).padStart(2, '0')}:00:00.000Z`,
  endsAt: `2026-11-19T${String(toH - 2).padStart(2, '0')}:00:00.000Z`,
});

describe('computeSpaceSlots (WaitApp parity)', () => {
  it('offers every hour inside opening hours, with the longest booking that fits', () => {
    const slots = computeSpaceSlots({ date: DATE, window: win, unitIds: ['u1'], bookings: [], now: BEFORE });
    expect(slots.map((s) => s.start)).toEqual(['08:00', '09:00', '10:00', '11:00']);
    expect(slots.map((s) => s.maxHours)).toEqual([4, 3, 2, 1]);
    expect(slots[0]!.startsAt).toBe('2026-11-19T06:00:00.000Z');
  });
  it('hides taken times and shortens the ones just before a booking', () => {
    const slots = computeSpaceSlots({ date: DATE, window: win, unitIds: ['u1'], bookings: [booked('u1', 9, 11)], now: BEFORE });
    expect(slots.map((s) => `${s.start}:${s.maxHours}`)).toEqual(['08:00:1', '11:00:1']);
  });
  it('stays available while another unit is free', () => {
    const slots = computeSpaceSlots({ date: DATE, window: win, unitIds: ['u1', 'u2'], bookings: [booked('u1', 9, 11)], now: BEFORE });
    const nine = slots.find((s) => s.start === '09:00')!;
    expect(nine.unitsFree).toBe(1);
    expect(nine.maxHours).toBe(3);
    const both = computeSpaceSlots({
      date: DATE,
      window: win,
      unitIds: ['u1', 'u2'],
      bookings: [booked('u1', 9, 11), booked('u2', 9, 11)],
      now: BEFORE,
    });
    expect(both.find((s) => s.start === '09:00')).toBeUndefined();
  });
  it('returns nothing on a closed day or with no units, and skips past times', () => {
    expect(computeSpaceSlots({ date: DATE, window: null, unitIds: ['u1'], bookings: [], now: BEFORE })).toEqual([]);
    expect(computeSpaceSlots({ date: DATE, window: win, unitIds: [], bookings: [], now: BEFORE })).toEqual([]);
    const slots = computeSpaceSlots({ date: DATE, window: win, unitIds: ['u1'], bookings: [], now: new Date('2026-11-19T07:30:00Z') });
    expect(slots.map((s) => s.start)).toEqual(['10:00', '11:00']);
  });
  it('caps the offered length', () => {
    const long = computeSpaceSlots({ date: DATE, window: { open: 0, close: 1440 }, unitIds: ['u1'], bookings: [], maxHoursCap: 3, now: BEFORE });
    expect(Math.max(...long.map((s) => s.maxHours))).toBe(3);
  });
});

describe('firstFreeUnit', () => {
  const b = [booked('u1', 9, 11)];
  it('gives the first unit free for the whole window', () => {
    expect(firstFreeUnit(['u1', 'u2'], b, '2026-11-19T07:00:00.000Z', '2026-11-19T09:00:00.000Z')).toBe('u2');
    expect(firstFreeUnit(['u1', 'u2'], b, '2026-11-19T09:00:00.000Z', '2026-11-19T10:00:00.000Z')).toBe('u1');
  });
  it('returns null when every unit clashes', () => {
    expect(firstFreeUnit(['u1'], b, '2026-11-19T08:00:00.000Z', '2026-11-19T10:00:00.000Z')).toBeNull();
  });
});

describe('opening hours and time', () => {
  it('reads the weekday window; empty means always open; closed day is null', () => {
    // 2026-11-19 is a Thursday
    expect(openWindowFor(DATE, { thu: { open: '17:00', close: '22:00' } })).toEqual({ open: 1020, close: 1320 });
    expect(openWindowFor(DATE, {})).toEqual({ open: 0, close: 1440 });
    expect(openWindowFor(DATE, { thu: { open: '17:00', close: '22:00', closed: true } })).toBeNull();
    expect(openWindowFor(DATE, { fri: { open: '17:00', close: '22:00' } })).toBeNull();
    expect(openWindowFor(DATE, { thu: { open: '08:00', close: '00:00' } })).toEqual({ open: 480, close: 1440 });
  });
  it('converts Lusaka local time both ways', () => {
    const at = venueInstant('2026-11-19', '18:00');
    expect(at.toISOString()).toBe('2026-11-19T16:00:00.000Z');
    expect(venueYmd('2026-11-19T22:30:00Z')).toBe('2026-11-20');
    expect(venueTime(at)).toBe('18:00');
    expect(weeklyDates('2026-11-26', 3)).toEqual(['2026-11-26', '2026-12-03', '2026-12-10']);
  });
});

describe('closures', () => {
  const closure = { space_id: null, starts_at: '2026-11-19T07:00:00.000Z', ends_at: '2026-11-19T08:00:00.000Z' };
  it('venue-wide closures block every unit of every space', () => {
    const bookings = closuresAsBookings([closure], 'space-a', ['1', '2']);
    expect(bookings).toHaveLength(2);
    const slots = computeSpaceSlots({ date: DATE, window: win, unitIds: ['1', '2'], bookings, now: BEFORE });
    expect(slots.find((s) => s.start === '09:00')).toBeUndefined();
    expect(slots.find((s) => s.start === '08:00')!.maxHours).toBe(1);
  });
  it('a space closure only blocks that space', () => {
    expect(closuresAsBookings([{ ...closure, space_id: 'space-b' }], 'space-a', ['1'])).toEqual([]);
  });
  it('refuses a closure that ends before it starts', () => {
    const bad = addClosureSchema.safeParse({
      venueId: '00000000-0000-4000-8000-000000000001',
      startsAt: '2026-11-19T10:00:00Z',
      endsAt: '2026-11-19T09:00:00Z',
      reason: 'Maintenance',
    });
    expect(bad.success).toBe(false);
  });
});

describe('hourCells', () => {
  const hours = { thu: { open: '08:00', close: '12:00' } };
  it('marks booked, requested, partly, closed and free hours', () => {
    const cells = hourCells({
      date: DATE,
      hours,
      spaceId: 's',
      unitCount: 2,
      now: BEFORE,
      bookings: [
        { id: 'b1', unit_no: 1, starts_at: '2026-11-19T06:00:00.000Z', ends_at: '2026-11-19T07:00:00.000Z', status: 'confirmed' },
        { id: 'b2', unit_no: 2, starts_at: '2026-11-19T06:00:00.000Z', ends_at: '2026-11-19T07:00:00.000Z', status: 'confirmed' },
        { id: 'b3', unit_no: 1, starts_at: '2026-11-19T07:00:00.000Z', ends_at: '2026-11-19T08:00:00.000Z', status: 'requested' },
      ],
      closures: [{ space_id: 's', starts_at: '2026-11-19T09:00:00.000Z', ends_at: '2026-11-19T10:00:00.000Z' }],
    });
    expect(cells.map((c) => `${c.start}:${c.state}`)).toEqual(['08:00:booked', '09:00:partly', '10:00:free', '11:00:closed']);
  });

  it('shows a half-hour booking as half an hour, with the rest still open', () => {
    const at = (from: string, to: string, n = 1) => ({ id: from, unit_no: n, starts_at: venueInstant(DATE, from).toISOString(), ends_at: venueInstant(DATE, to).toISOString(), status: 'confirmed' });
    const cells = (bookings: ReturnType<typeof at>[], unitCount = 1) => hourCells({ date: DATE, hours, spaceId: 's', unitCount, now: BEFORE, bookings, closures: [] });
    expect(cells([at('08:00', '08:30')])[0]).toMatchObject({ state: 'partly', full: false, freeFrom: '08:30', freeTo: '09:00' });
    expect(cells([at('09:30', '10:00')])[1]).toMatchObject({ state: 'partly', freeFrom: '09:00', freeTo: '09:30' });
    expect(cells([at('08:00', '08:30'), at('08:30', '09:00')])[0]).toMatchObject({ state: 'booked', full: true, booked: 1, freeFrom: null });
    // Two courts, one half each at different times: never both taken at once.
    expect(cells([at('08:00', '08:30', 1), at('08:30', '09:00', 2)], 2)[0]).toMatchObject({ state: 'partly', booked: 1 });
  });
});

describe('inputs and price', () => {
  it('defaults a request to one week', () => {
    const r = requestSpaceSchema.parse({
      venueId: '00000000-0000-4000-8000-000000000001',
      spaceId: 'x',
      date: DATE,
      startTime: '18:00',
      hours: 1,
    });
    expect(r.weeks).toBe(1);
    expect(r.skipTaken).toBe(false);
  });
  it('says who collects the money', () => {
    expect(priceLine({ hourly_price: null }, 1, false)).toBe('Free');
    expect(priceLine({ hourly_price: 300, currency: 'ZMW' }, 2, false)).toBe('ZMW 600, pay at the venue');
    expect(priceLine({ hourly_price: 300, currency: 'ZMW' }, 1, true)).toBe('ZMW 300, paid through WaitApp');
  });
});

// Slot types: the same cases as WaitApp's lib/utils/slotTypes.test.ts.
const type = (over: Partial<SlotType>): SlotType => ({ id: 'a', name: 'Game', minutes: 60, price: 300, days: ['thu'], from: '08:00', to: '12:00', everyMin: 60, ...over });
const taken = (unitId: string, from: string, to: string) => ({ unitId, startsAt: venueInstant(DATE, from).toISOString(), endsAt: venueInstant(DATE, to).toISOString() });
const show = (slots: ReturnType<typeof daySlots>) => slots.map((s) => `${s.start}-${s.end} ${s.sessionId} ${s.state}`);

describe('slot types', () => {
  const base = { date: DATE, window: win, unitIds: ['1'], bookings: [], now: BEFORE };

  it('runs back to back, or on the venue\'s grid, and never past closing', () => {
    expect(show(daySlots({ ...base, types: [type({ minutes: 90, everyMin: 0, to: '24:00' })] }))).toEqual(['08:00-09:30 a free', '09:30-11:00 a free']);
    expect(daySlots({ ...base, types: [type({ minutes: 90, everyMin: 30 })] }).map((s) => s.start)).toEqual(['08:00', '08:30', '09:00', '09:30', '10:00', '10:30']);
  });

  it('only runs on its days and inside opening hours', () => {
    expect(daySlots({ ...base, types: [type({ days: ['fri'] })] })).toEqual([]);
    expect(daySlots({ ...base, types: [type({ from: '06:00', to: '10:00' })] }).map((s) => s.start)).toEqual(['08:00', '09:00']);
    expect(daySlots({ ...base, window: null, types: [type({})] })).toEqual([]);
  });

  it('lets two types share the time: booking one takes it from the other', () => {
    const types = [type({ id: 'h' }), type({ id: 'n', minutes: 90, everyMin: 0 })];
    const slots = daySlots({ ...base, types, bookings: [taken('1', '09:00', '10:00')] });
    expect(show(slots)).toEqual([
      '08:00-09:00 h free',
      '08:00-09:30 n booked',
      '09:00-10:00 h booked',
      '09:30-11:00 n booked',
      '10:00-11:00 h free',
      '11:00-12:00 h free',
    ]);
  });

  it('counts units, and says when one is left', () => {
    const [first, second] = daySlots({ ...base, unitIds: ['1', '2'], types: [type({})], bookings: [taken('1', '08:00', '09:00')] });
    expect([first!.state, first!.unitsFree, second!.state, second!.unitsFree]).toEqual(['last', 1, 'free', 2]);
  });

  it('marks closed, past, too soon and too far ahead', () => {
    const closures = [{ startsAt: venueInstant(DATE, '10:00').toISOString(), endsAt: venueInstant(DATE, '11:00').toISOString(), reason: 'Maintenance' }];
    const slots = daySlots({ ...base, types: [type({})], closures, now: venueInstant(DATE, '08:30'), minNoticeMin: 60 });
    expect(slots.map((s) => s.state)).toEqual(['past', 'soon', 'closed', 'free']);
    expect(slots[2]!.reason).toBe('Maintenance');
    expect(daySlots({ ...base, types: [type({})], maxDaysAhead: 0 }).every((s) => s.state === 'far')).toBe(true);
    expect(daySlots({ ...base, types: [type({})], maxDaysAhead: 1 }).every((s) => s.state === 'free')).toBe(true);
  });

  it('offers only what can be booked, with the slot\'s own price and length', () => {
    const open = openSlots(daySlots({ ...base, types: [type({ minutes: 120, everyMin: 0 })], bookings: [taken('1', '08:00', '09:00')] }));
    expect(open).toEqual([{ start: '10:00', startsAt: venueInstant(DATE, '10:00').toISOString(), end: '12:00', maxHours: 0, unitsFree: 1, sessionId: 'a', name: 'Game', minutes: 120, price: 300 }]);
  });

  it('says how free a day is', () => {
    const day = (bookings: ReturnType<typeof taken>[]) => dayLoad(daySlots({ ...base, types: [type({})], bookings }));
    expect(day([])).toBe('plenty');
    expect(day([taken('1', '08:00', '10:00')])).toBe('some');
    expect(day([taken('1', '08:00', '11:00')])).toBe('almost');
    expect(day([taken('1', '08:00', '12:00')])).toBe('full');
    expect(dayLoad([])).toBe('closed');
    expect(dayLoad(daySlots({ ...base, types: [type({})], now: venueInstant(DATE, '13:00') }))).toBe('past');
  });

  it('refuses hours too short for one slot', () => {
    expect(slotTypeSchema.safeParse(type({ minutes: 120, from: '10:00', to: '11:00' })).success).toBe(false);
    expect(slotTypeSchema.safeParse(type({ from: '23:00', to: '00:00' })).success).toBe(true);
  });

  it('shows the cheapest price', () => {
    expect(fromPrice({ sessions: [type({ price: 500 }), type({ id: 'b', price: 300 })] })).toBe(300);
    expect(fromPrice({ sessions: [type({ price: null })], hourly_price: 100 })).toBeNull();
    expect(fromPrice({ hourly_price: 250, sessions: [] })).toBe(250);
  });
});

describe('openStatus', () => {
  const hours = { thu: { open: '08:00', close: '22:00' }, fri: { open: '09:00', close: '00:00' } };
  it('says open until closing, or when it next opens', () => {
    expect(openStatus(hours, [], venueInstant(DATE, '10:00'))).toEqual({ open: true, always: false, closesAt: '22:00', next: null });
    expect(openStatus(hours, [], venueInstant(DATE, '07:00')).next).toEqual({ ymd: DATE, time: '08:00' });
    expect(openStatus(hours, [], venueInstant(DATE, '22:30')).next).toEqual({ ymd: '2026-11-20', time: '09:00' });
    expect(openStatus({}, [], BEFORE)).toMatchObject({ open: true, always: true });
  });
  it('respects a venue-wide closure but not one space\'s', () => {
    const closure = { space_id: null, starts_at: venueInstant(DATE, '08:00').toISOString(), ends_at: venueInstant(DATE, '12:00').toISOString() };
    expect(openStatus(hours, [closure], venueInstant(DATE, '10:00')).next).toEqual({ ymd: DATE, time: '12:00' });
    expect(openStatus(hours, [{ ...closure, space_id: 's' }], venueInstant(DATE, '10:00')).open).toBe(true);
  });
});

describe('back-to-back slots', () => {
  const at = (start: string, end: string, sessionId = 'a') => ({ start, end, sessionId });
  const free = [at('17:00', '17:30'), at('17:30', '18:00'), at('17:30', '18:00', 'b'), at('18:00', '18:30'), at('19:00', '19:30')];
  it('runs on only while the same slot type follows straight after', () => {
    expect(slotRun(free, 'a', '17:00').map((s) => s.start)).toEqual(['17:00', '17:30', '18:00']);
    expect(slotRun(free, 'a', '17:00', 2)).toHaveLength(2);
    expect(slotRun(free, 'b', '17:30')).toHaveLength(1);
    expect(slotRun(free, 'a', '18:30')).toEqual([]);
  });
});

describe('the sports a space is for', () => {
  const all = [{ name: 'Football' }, { name: 'padel' }, { name: 'tennis' }];
  const names = (space: string[], venue: string[]) => sportsForSpace(all, space, venue).map((s) => s.name);
  it('is what the space names, else the venue, else anything', () => {
    expect(names(['Padel'], ['Football', 'padel'])).toEqual(['padel']);
    expect(names([], ['Football', 'Tennis'])).toEqual(['Football', 'tennis']);
    expect(names(['5-a-side'], ['Football'])).toEqual(['Football']);
    expect(names([], [])).toHaveLength(3);
  });
});
