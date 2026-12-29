import { beforeEach, describe, expect, it, vi } from 'vitest';
import { blankCard, parseGpx, parseResultsCsv, poiKm } from '@chabuka/shared';
import type { RoutePoint } from '@chabuka/shared';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

const sent: { ids: string[]; type: string }[] = [];
vi.mock('./actions.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./actions.js')>()),
  notifyUsers: async (ids: string[], type: string) => void sent.push({ ids, type }),
}));
vi.mock('./waitapp.js', () => ({ waitappCall: async () => ({ status: 200, data: {} }) }));

// Loaded first so that it is bound to the mocked notifyUsers above.
await import('./notes.js');
const r = await import('./races.js');
const gd = await import('./golfDays.js');
const pool = await import('./pool.js');
const { saveCourse } = await import('./golf.js');
const { refusePast } = await import('./pastDates.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1);
const RUNNER = id(2);
const STRANGER = id(4);
const NOW = new Date('2026-11-20T08:00:00Z');

function world() {
  const names = ['competitions', 'race_distances', 'race_routes', 'race_entries', 'race_entry_private', 'race_results', 'race_finish_marks', 'race_officials', 'competition_sponsors', 'profiles', 'sports', 'golf_courses', 'golf_holes', 'venues', 'venue_staff', 'golf_entries', 'golf_flights', 'golf_scores', 'golf_side_results', 'golf_rounds', 'pool_entries', 'pool_matches', 'guardians'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const keys: Record<string, (x: Row) => string> = {
    race_routes: (x) => String(x['distance_id']),
    race_entry_private: (x) => String(x['entry_id']),
    race_results: (x) => String(x['entry_id']),
    golf_holes: (x) => `${String(x['course_id'])}:${String(x['hole_no'])}`,
    golf_scores: (x) => `${String(x['entry_id'])}:${String(x['hole_no'])}`,
  };
  const client = {
    from(table: string) {
      const map = (t[table] ??= new Map());
      return new FakeQuery(map, keys[table] ?? ((x) => String(x['id'])));
    },
  } as never;
  return { t, client: withRpc(client) };
}

const distance = { name: '5K', km: 5, startsAt: '2027-03-06T05:30:00+02:00', fieldLimit: 10, bibFrom: 1, bibTo: 100 };

async function race() {
  const w = world();
  const made = await r.createRace(w.client, ORG, { name: 'Run', sportId: id(40), area: 'Lusaka', startsOn: '2027-03-06', distances: [distance] });
  const enter = async (runnerName: string, user = RUNNER) =>
    ((await r.enterRace(w.client, user, { competitionId: made.competitionId, distanceId: made.distanceIds[0], runnerName, gender: 'female', phone: '0977000000', emergencyName: 'Bob', emergencyPhone: '0977000001', acceptWaiver: true }, { now: NOW })) as { entryId: string }).entryId;
  const publish = () => r.publishRace(w.client, ORG, { competitionId: made.competitionId });
  return { ...w, ...made, enter, publish, D: made.distanceIds[0]! };
}

beforeEach(() => {
  sent.length = 0;
});

describe('races', () => {
  it('an unpublished race does not exist for a stranger', async () => {
    const w = await race();
    await expect(r.getRaceView(w.client, STRANGER, w.competitionId)).rejects.toThrow(/not found/);
    await expect(r.raceEntryForm(w.client, w.competitionId, NOW)).rejects.toThrow(/not found/);
    await expect(r.getRaceView(w.client, ORG, w.competitionId)).resolves.toBeTruthy();
    await w.publish();
    await expect(r.getRaceView(w.client, STRANGER, w.competitionId)).resolves.toBeTruthy();
  });

  it('the organiser hears when a runner pulls out', async () => {
    const w = await race();
    await w.publish();
    const entryId = await w.enter('Ann');
    await r.cancelRaceEntry(w.client, RUNNER, { entryId });
    expect(sent.at(-1)).toEqual({ ids: [ORG], type: 'entry_pulled_out' });
  });

  it('the clock needs confirming before race day, and empty results cannot be published', async () => {
    const w = await race();
    await w.publish();
    await w.enter('Ann');
    await expect(r.startGun(w.client, ORG, { distanceId: w.D }, { now: NOW })).rejects.toThrow(/before race day/);
    await expect(r.publishResults(w.client, ORG, { distanceId: w.D })).rejects.toThrow(/no results/);
    expect(w.t.competitions!.get(w.competitionId)!['status']).toBe('registration');
    await expect(r.startGun(w.client, ORG, { distanceId: w.D, confirmEarly: true }, { now: NOW })).resolves.toMatchObject({ state: 'started' });
  });

  it('the line counts runners, not taps', async () => {
    const w = await race();
    await w.publish();
    await w.enter('Ann');
    await w.enter('Ben');
    await r.startGun(w.client, ORG, { distanceId: w.D, at: '2027-03-06T03:30:00Z' });
    const at = '2027-03-06T03:50:00Z';
    for (const [i, bib] of [1, 1, 55].entries()) await r.finishMark(w.client, ORG, { distanceId: w.D, bib, clientId: `mark-${i}00`, deviceAt: at }, { now: new Date(at) });
    const line = await r.getLineState(w.client, ORG, w.D);
    expect(line).toMatchObject({ finished: 1, starters: 2 });
    expect(line.marks).toHaveLength(3);
  });

  it('moving the date moves the start and tells entrants; a past date is refused', async () => {
    const w = await race();
    await w.publish();
    await w.enter('Ann');
    await expect(r.updateRace(w.client, ORG, { competitionId: w.competitionId, startsOn: '2025-01-04' }, { now: NOW })).rejects.toThrow(/passed/);
    await r.updateRace(w.client, ORG, { competitionId: w.competitionId, startsOn: '2027-03-13' }, { now: NOW });
    expect(w.t.race_distances!.get(w.D)!['starts_at']).toBe('2027-03-13T03:30:00.000Z');
    expect(sent.at(-1)).toEqual({ ids: [RUNNER], type: 'race_date_changed' });
    await expect(r.updateRace(w.client, STRANGER, { competitionId: w.competitionId, name: 'Mine' })).rejects.toThrow(/organiser/);
  });

  it('a saved course can be deleted, and one with no length is refused', async () => {
    const w = await race();
    const points = [[-15.4, 28.3], [-15.41, 28.3], [-15.4, 28.3]];
    await expect(r.saveRoute(w.client, ORG, { distanceId: w.D, points: [points[0], points[0]], source: 'drawn' })).rejects.toThrow(/no length/);
    await r.saveRoute(w.client, ORG, { distanceId: w.D, points, source: 'drawn' });
    await expect(r.deleteRoute(w.client, STRANGER, { distanceId: w.D })).rejects.toThrow(/organiser/);
    await r.deleteRoute(w.client, ORG, { distanceId: w.D });
    expect(w.t.race_routes!.size).toBe(0);
  });

  it('a finish pin on an out-and-back is at the end, a stray 0,0 point is dropped and a zero time refused', () => {
    const points: RoutePoint[] = [[-15.4, 28.3], [-15.41, 28.3], [-15.4, 28.3]];
    expect(poiKm('finish', -15.4, 28.3, points).km).toBeGreaterThan(2);
    expect(poiKm('start', -15.4, 28.3, points).km).toBe(0);
    const gpx = '<gpx><trk><trkseg><trkpt lat="-15.4" lon="28.3"/><trkpt lat="0" lon="0"/><trkpt lat="-15.41" lon="28.3"/></trkseg></trk></gpx>';
    expect(parseGpx(gpx).points).toHaveLength(2);
    const csv = parseResultsCsv('bib,time\n1,0:00\n2,25:10');
    expect(csv.rows.map((x) => x.bib)).toEqual([2]);
    expect(csv.errors[0]!.message).toMatch(/zero/);
  });
});

describe('golf days', () => {
  async function golfDay(w: ReturnType<typeof world>, extra: Record<string, unknown> = {}) {
    w.t.sports!.set(id(40), { id: id(40), name: 'golf' });
    w.t.venues!.set(id(10), { id: id(10), name: 'Club', owner_id: ORG, status: 'approved', sports: ['golf'], opening_hours: {}, waitapp_restaurant_id: null });
    const course = await saveCourse(w.client, ORG, { venueId: id(10), name: 'Main', holes: 9, card: blankCard(9) });
    return (await gd.createGolfDay(w.client, ORG, { name: 'Day', area: 'Lusaka', settings: { courseId: course.id, scoring: 'stableford', firstTeeAt: '2027-03-06T06:00:00.000Z', intervalMin: 10, fieldLimit: 8, ...extra } })).competitionId;
  }

  it('no side contest on a hole the course lacks', async () => {
    await expect(golfDay(world(), { sideContests: [{ type: 'longest_drive', hole: 18 }] })).rejects.toThrow(/no hole 18/);
  });

  it('nothing to publish means not published; a cancelled day takes no more work', async () => {
    const w = world();
    const gid = await golfDay(w);
    await expect(gd.publishGolfResults(w.client, ORG, { competitionId: gid })).rejects.toThrow(/no scores/);
    w.t.competitions!.get(gid)!['status'] = 'cancelled';
    await expect(gd.buildFlights(w.client, ORG, { competitionId: gid })).rejects.toThrow(/cancelled/);
  });
});

describe('pool', () => {
  it('only the organiser cancels a tournament, entrants are told and no one can enter after', async () => {
    const w = world();
    w.t.sports!.set(id(41), { id: id(41), name: 'pool' });
    w.t.profiles!.set(ORG, { id: ORG, birth_year: 1990 });
    const { competitionId } = await pool.createPoolEvent(w.client, ORG, { name: 'Friday', area: 'Lusaka', settings: { game: '8-ball', format: 'knockout', startsAt: '2027-03-06T18:00:00+02:00', raceTo: 3, fieldLimit: 8, entryFee: 0, adultsOnly: false } });
    await pool.enterPool(w.client, RUNNER, { competitionId, playerName: 'Ann' }, { now: NOW });
    await expect(pool.cancelPool(w.client, STRANGER, { competitionId })).rejects.toThrow(/organiser/);
    await pool.cancelPool(w.client, ORG, { competitionId });
    expect(w.t.competitions!.get(competitionId)!['status']).toBe('cancelled');
    expect(sent.at(-1)).toEqual({ ids: [RUNNER], type: 'competition_cancelled' });
    await expect(pool.enterPool(w.client, STRANGER, { competitionId, playerName: 'Late' }, { now: NOW })).rejects.toThrow(/closed/);
  });
});

describe('past dates', () => {
  it('refuses yesterday and before, allows today', () => {
    expect(() => refusePast('2025-01-04', 'a race', NOW)).toThrow(/passed/);
    expect(() => refusePast('2025-01-01T10:00:00Z', 'a game', NOW)).toThrow(/passed/);
    expect(() => refusePast('2026-11-20', 'a race', NOW)).not.toThrow();
  });
});
