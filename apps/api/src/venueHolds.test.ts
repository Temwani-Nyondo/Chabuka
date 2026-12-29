import { describe, expect, it, vi } from 'vitest';
import { holdsFromRows, sheetRows, xlsxFile, HOLD_COLUMNS, readDays } from '@chabuka/shared';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

vi.mock('./waitapp.js', () => ({ venueCall: async () => ({ status: 200, data: {} }) }));
const vb = await import('./venueBooking.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OWNER = id(1);
const STRANGER = id(4);
const VENUE = id(10);
const NOW = new Date('2026-11-18T08:00:00Z'); // Wed 10:00 Lusaka
const deps = { now: NOW };

async function world(units = 1) {
  const t: Record<string, Map<string, Row>> = {};
  for (const n of ['venues', 'venue_spaces', 'venue_closures', 'venue_staff', 'booking_groups', 'bookings', 'tickets', 'waitapp_bookings', 'profiles', 'teams']) t[n] = new Map();
  const client = withRpc({ from: (table: string) => new FakeQuery(t[table]!, (r) => String(r['id'])) } as never);
  t['venues']!.set(VENUE, { id: VENUE, name: 'Arena', owner_id: OWNER, status: 'approved', sports: [], opening_hours: {}, waitapp_restaurant_id: null });
  const { spaceId } = (await vb.upsertSpace(client, OWNER, { venueId: VENUE, name: 'Pitch 1', unitCount: units })) as { spaceId: string };
  const bookings = () => [...t['bookings']!.values()];
  return { t, client, spaceId, bookings };
}

const hold = (spaceId: string, over: Record<string, unknown> = {}) => ({ spaceId, name: 'Mwansa Phiri', startTime: '18:00', endTime: '18:30', days: ['tue', 'thu'], from: '2026-11-19', until: '2026-12-03', ...over });

describe('bookings a venue already has', () => {
  it('books each chosen day until the last date, under one name and one group', async () => {
    const w = await world();
    const out = await vb.holdBookings(w.client, OWNER, { venueId: VENUE, holds: [hold(w.spaceId)] }, deps);
    expect(out.results[0]).toMatchObject({ dates: 5, taken: [] });
    const rows = w.bookings();
    expect(rows.map((r) => r['starts_at']).sort()[0]).toBe('2026-11-19T16:00:00.000Z');
    expect(rows.every((r) => r['source'] === 'owner' && r['status'] === 'confirmed' && r['guest_name'] === 'Mwansa Phiri')).toBe(true);
    expect(new Set(rows.map((r) => r['group_id'])).size).toBe(1);
    expect(w.t['booking_groups']!.size).toBe(1);
  });

  it('only checks on a dry run, and names the dates already taken, by an earlier line too', async () => {
    const w = await world();
    const holds = [hold(w.spaceId), hold(w.spaceId, { name: 'Bwalya', until: '2026-11-26' })];
    const out = await vb.holdBookings(w.client, OWNER, { venueId: VENUE, holds, dryRun: true }, deps);
    expect(out.results[1]).toMatchObject({ dates: 0, taken: ['2026-11-19', '2026-11-24', '2026-11-26'] });
    expect(w.bookings()).toHaveLength(0);
  });

  it('does not book the same person twice when a list is sent again', async () => {
    const w = await world(2);
    await vb.holdBookings(w.client, OWNER, { venueId: VENUE, holds: [hold(w.spaceId)] }, deps);
    const again = await vb.holdBookings(w.client, OWNER, { venueId: VENUE, holds: [hold(w.spaceId)] }, deps);
    expect(again.results[0]).toMatchObject({ dates: 0, already: 5 });
    expect(w.bookings()).toHaveLength(5);
  });

  it('skips past dates and closed ones, and the whole run can be ended at once', async () => {
    const w = await world();
    await vb.addClosure(w.client, OWNER, { venueId: VENUE, startsAt: '2026-11-24T00:00:00Z', endsAt: '2026-11-25T00:00:00Z', reason: 'Painting' }, deps);
    const out = await vb.holdBookings(w.client, OWNER, { venueId: VENUE, holds: [hold(w.spaceId, { from: '2026-11-17' })] }, deps);
    expect(out.results[0]).toMatchObject({ dates: 4, past: 1, taken: ['2026-11-24'] });
    const groupId = String(w.bookings()[0]!['group_id']);
    await vb.cancelSpaceBooking(w.client, OWNER, { venueId: VENUE, groupId }, deps);
    expect(w.bookings().every((r) => r['status'] === 'cancelled')).toBe(true);
  });

  it('is for the venue only', async () => {
    const w = await world();
    await expect(vb.holdBookings(w.client, STRANGER, { venueId: VENUE, holds: [hold(w.spaceId)] }, deps)).rejects.toThrow(/owner or its staff/);
  });
});

describe('the Excel template', () => {
  const spaces = [{ id: 's1', name: 'Pitch 1', slotMinutes: 90 }];

  it('is read back as it was filled in', async () => {
    const file = xlsxFile([{ name: 'Bookings', rows: [HOLD_COLUMNS, ['Mwansa & Sons', '0977 000000', 'pitch 1', 'Tue, Thu', '6pm', '', '5/1/2027', '31 March 2027', '']] }, { name: 'Help', rows: [['x']] }]);
    const [line] = holdsFromRows(await sheetRows('a.xlsx', file), spaces, '2026-11-18');
    expect(line!.hold).toMatchObject({ name: 'Mwansa & Sons', spaceId: 's1', days: ['tue', 'thu'], startTime: '18:00', endTime: '19:30', from: '2027-01-05', until: '2027-03-31' });
  });

  it('says what is wrong with a line and keeps the rest', () => {
    const rows = [[...HOLD_COLUMNS], ['A B', '', 'Court 9', '', '18:00', '', '05/01/2027', '', ''], ['C D', '', '', '', '8:00', '9:00', '05/01/2027', '26/01/2027', '']];
    const lines = holdsFromRows(rows, spaces, '2026-11-18');
    expect(lines[0]!.problem).toMatch(/Court 9/);
    expect(lines[1]!.hold).toMatchObject({ days: ['tue'], startTime: '08:00' });
  });

  it('understands ways of writing days', () => {
    expect(readDays('Mon-Fri')).toHaveLength(5);
    expect(readDays('Weekends and Wed')).toEqual(['wed', 'sat', 'sun']);
    expect(readDays('Fri to Mon')).toEqual(['mon', 'fri', 'sat', 'sun']);
    expect(readDays('Funday')).toBeNull();
  });
});
