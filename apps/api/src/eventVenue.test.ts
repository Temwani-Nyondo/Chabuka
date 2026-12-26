import { describe, expect, it, vi } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';
import { ActionError } from './actions.js';

const asked: Record<string, unknown>[] = [];
vi.mock('./venueBooking.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./venueBooking.js')>();
  return {
    ...real,
    requestSpace: async (_svc: unknown, _u: string, input: Record<string, unknown>) => {
      asked.push(input);
      if (input['spaceId'] === 'pitch-2' && input['date'] === '2027-03-15') throw new ActionError(409, 'Pitch 2 is taken then.');
      return { state: 'requested', made: [{ id: 'b', date: input['date'], status: 'pending', checkoutUrl: null }] };
    },
  };
});
const ev = await import('./eventVenue.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const COMP = id(1);
const VENUE = id(2);
const ORGANISER = id(10);
const STRANGER = id(11);

function world() {
  const t: Record<string, Map<string, Row>> = { competitions: new Map(), org_staff: new Map(), bookings: new Map(), waitapp_bookings: new Map() };
  const client = { from: (table: string) => new FakeQuery(t[table]!, (x) => String(x['id'])) };
  t['competitions']!.set(COMP, { id: COMP, name: 'Testing Day Cup', organiser_id: ORGANISER, org_id: null, venue_id: null });
  return { t, svc: withRpc(client) as never };
}

describe('booking the venue for the event', () => {
  it('sends one request per space per day, linked to the event, and reports what was not free', async () => {
    const w = world();
    asked.length = 0;
    const r = await ev.bookEventVenue(w.svc, ORGANISER, { competitionId: COMP, venueId: VENUE, spaceIds: ['pitch-1', 'pitch-2'], dates: ['2027-03-15', '2027-03-14'], startTime: '08:00', hours: 8 });
    expect(asked).toHaveLength(4);
    expect(asked[0]).toMatchObject({ competitionId: COMP, date: '2027-03-14', weeks: 1, note: 'For Testing Day Cup' });
    expect(r.booked).toBe(3);
    expect(r.results.find((x) => x.state === 'taken')).toMatchObject({ spaceId: 'pitch-2', date: '2027-03-15', reason: 'Pitch 2 is taken then.' });
    expect(w.t['competitions']!.get(COMP)!['venue_id']).toBe(VENUE);
  });

  it('only the event organisers can', async () => {
    const w = world();
    await expect(ev.bookEventVenue(w.svc, STRANGER, { competitionId: COMP, venueId: VENUE, spaceIds: ['pitch-1'], dates: ['2027-03-14'], startTime: '08:00', hours: 2 })).rejects.toThrow(/organisers/);
    await expect(ev.eventVenueBookings(w.svc, STRANGER, COMP)).rejects.toThrow(/organisers/);
  });
});
