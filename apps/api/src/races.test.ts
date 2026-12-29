import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

const waCalls: { path: string; body?: unknown }[] = [];
vi.mock('./waitapp.js', () => ({
  waitappCall: async (_s: unknown, _u: string, path: string, init: { body?: unknown }) => {
    waCalls.push({ path, body: init.body });
    const tiers = ((init.body as { tiers?: { name: string }[] })?.tiers ?? []).map((t) => ({ id: `tier-${t.name}`, name: t.name }));
    return { status: 200, data: { eventId: 'evt-1', checkoutUrl: 'https://waitapp.online/checkout/event/evt-1/', tiers } };
  },
}));

const r = await import('./races.js');
const { raceBoard } = await import('./tvEvents.js');
const bc = await import('./broadcast.js');
const sl = await import('./scoreLinks.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1);
const RUNNER = id(2);
const OFFICIAL = id(3);
const STRANGER = id(4);
const SPORT = id(40);
const NOW = new Date('2026-11-20T08:00:00Z');

function world() {
  const t: Record<string, Map<string, Row>> = {
    competitions: new Map(),
    race_distances: new Map(),
    race_routes: new Map(),
    race_entries: new Map(),
    race_entry_private: new Map(),
    race_results: new Map(),
    race_finish_marks: new Map(),
    race_officials: new Map(),
    race_split_marks: new Map(),
    score_links: new Map(),
    score_link_log: new Map(),
    competition_sponsors: new Map(),
    profiles: new Map(),
    sports: new Map(),
    route_snap_usage: new Map(),
  };
  const keys: Record<string, (row: Row) => string> = {
    race_routes: (x) => String(x['distance_id']),
    race_entry_private: (x) => String(x['entry_id']),
    race_results: (x) => String(x['entry_id']),
    race_officials: (x) => `${String(x['competition_id'])}:${String(x['user_id'])}:${String(x['role'])}`,
    route_snap_usage: (x) => `${String(x['day'])}:${String(x['race_id'])}:${String(x['user_id'])}`,
  };
  const client = {
    from(table: string) {
      const map = t[table];
      if (!map) throw new Error(`unexpected table ${table}`);
      return new FakeQuery(map, keys[table] ?? ((x) => String(x['id'])));
    },
    auth: { admin: { listUsers: async () => ({ data: { users: [{ id: OFFICIAL, email: 'line@example.test' }] } }) } },
  } as never;
  return { t, client: withRpc(client) };
}

const dist = (name: string, km: number, bibFrom: number, extra: Record<string, unknown> = {}) => ({
  name,
  km,
  startsAt: '2026-12-06T05:30:00+02:00',
  fieldLimit: 3,
  bibFrom,
  bibTo: bibFrom + 99,
  ...extra,
});

/** A race as runners meet it: created, then published by the organiser. */
async function race(distances = [dist('5K', 5, 1), dist('10K', 10, 500)]) {
  const w = world();
  const made = await r.createRace(w.client, ORG, { name: 'Lusaka Fun Run', sportId: SPORT, area: 'Lusaka', startsOn: '2026-12-06', distances });
  await r.publishRace(w.client, ORG, { competitionId: made.competitionId });
  return { ...w, ...made };
}

const runner = (competitionId: string, distanceId: string, extra: Record<string, unknown> = {}) => ({
  competitionId,
  distanceId,
  runnerName: 'Ann Banda',
  gender: 'female',
  phone: '0977000000',
  emergencyName: 'Bob Banda',
  emergencyPhone: '0977000001',
  acceptWaiver: true,
  ...extra,
});

beforeEach(() => {
  waCalls.length = 0;
});

describe('setting up a race', () => {
  it('creates the race and its distances; bib ranges may not overlap', async () => {
    const w = await race();
    expect(w.t.competitions!.get(w.competitionId)).toMatchObject({ kind: 'race', format: 'race', status: 'registration' });
    expect(w.distanceIds).toHaveLength(2);
    await expect(race([dist('5K', 5, 1), dist('10K', 10, 50)])).rejects.toThrow(/overlap/);
  });

  it('saves a route, measures it and gives each water station its km', async () => {
    const w = await race();
    const pts = Array.from({ length: 51 }, (_, i) => [-15.4167 + i * 0.1 * 0.0089932, 28.2833]);
    const out = (await r.saveRoute(w.client, ORG, {
      distanceId: w.distanceIds[0],
      points: pts,
      source: 'drawn',
      pois: [{ type: 'water', lat: -15.4167 + 2.5 * 0.0089932, lng: 28.2834, km: 0 }],
    })) as { distanceM: number; warning: string | null };
    expect(out.distanceM).toBeGreaterThan(4950);
    expect(out.warning).toBeNull();
    const route = w.t.race_routes!.get(w.distanceIds[0]!)!;
    expect((route['pois'] as { km: number }[])[0]!.km).toBeCloseTo(2.5, 1);
    await expect(r.saveRoute(w.client, STRANGER, { distanceId: w.distanceIds[0], points: pts, source: 'drawn' })).rejects.toThrow(/organiser/);
  });
});

describe('entering', () => {
  it('a free distance confirms at once with the first bib and private details stored; no age asked', async () => {
    const w = await race();
    const out = (await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!), { now: NOW })) as { state: string; bib: number; entryId: string };
    expect(out).toMatchObject({ state: 'confirmed', bib: 1 });
    const row = w.t.race_entries!.get(out.entryId)!;
    expect(row).toMatchObject({ age_group: null, age_confirmed_at: null, status: 'confirmed' });
    expect(row['birth_date']).toBeUndefined();
    expect(w.t.race_entry_private!.get(out.entryId)).toMatchObject({ emergency_name: 'Bob Banda' });
    const again = (await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!, { runnerName: 'Child Banda' }), { now: NOW })) as { bib: number };
    expect(again.bib).toBe(2);
  });

  it('with age groups on, the entrant picks a band from the race (no date of birth)', async () => {
    const w = await race();
    const settings = { ...(w.t.competitions!.get(w.competitionId)!['race_settings'] as object), ageGroups: true };
    await r.updateRaceSettings(w.client, ORG, { competitionId: w.competitionId, settings });
    await expect(r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!), { now: NOW })).rejects.toThrow(/age group/);
    await expect(r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!, { ageGroup: '35-39' }), { now: NOW })).rejects.toThrow(/age group/);
    const out = (await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!, { ageGroup: '30-39' }), { now: NOW })) as { entryId: string };
    expect(w.t.race_entries!.get(out.entryId)).toMatchObject({ age_group: '30-39' });
    const form = await r.raceEntryForm(w.client, w.competitionId, NOW);
    expect(form).toMatchObject({ ageGroups: true });
    expect(form.ageBands).toContain('30-39');
  });

  it('refuses duplicates, a full field, and a minimum-age distance without the age confirmed', async () => {
    const w = await race([dist('5K', 5, 1), dist('Half', 21.1, 500, { minAge: 18 })]);
    await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!), { now: NOW });
    await expect(r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!), { now: NOW })).rejects.toThrow(/already entered/);
    await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!, { runnerName: 'B Two' }), { now: NOW });
    await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!, { runnerName: 'C Three' }), { now: NOW });
    await expect(r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!, { runnerName: 'D Four' }), { now: NOW })).rejects.toThrow(/full/);
    await expect(r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[1]!, { runnerName: 'E Five' }), { now: NOW })).rejects.toThrow(/Confirm the age limit/);
    const ok = (await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[1]!, { runnerName: 'E Five', ageConfirmed: true }), { now: NOW })) as { entryId: string };
    expect(w.t.race_entries!.get(ok.entryId)!['age_confirmed_at']).toBe(NOW.toISOString());
  });

  it('entering yourself saves only your gender to your profile, never a date of birth', async () => {
    const w = await race();
    w.t.profiles!.set(RUNNER, { id: RUNNER, gender: null });
    await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!, { forSelf: true, saveToProfile: true }), { now: NOW });
    expect(w.t.profiles!.get(RUNNER)).toEqual({ id: RUNNER, gender: 'female' });
  });

  it('a guest entry from WaitApp: no account, same age rule, email kept, duplicates caught by email', async () => {
    const w = await race([dist('5K', 5, 1), dist('Half', 21.1, 500, { minAge: 18 })]);
    await expect(r.enterRace(w.client, null, runner(w.competitionId, w.distanceIds[1]!), { now: NOW, guestEmail: 'kid@x.test' })).rejects.toThrow(/Confirm the age limit/);
    await expect(r.enterRace(w.client, null, runner(w.competitionId, w.distanceIds[0]!), { now: NOW })).rejects.toThrow(/email/);
    const out = (await r.enterRace(w.client, null, runner(w.competitionId, w.distanceIds[0]!), { now: NOW, guestEmail: 'Ann@X.test' })) as { state: string; entryId: string; bib: number };
    expect(out).toMatchObject({ state: 'confirmed', bib: 1 });
    expect(w.t.race_entries!.get(out.entryId)).toMatchObject({ user_id: null, guest_email: 'ann@x.test', source: 'waitapp' });
    await expect(r.enterRace(w.client, null, runner(w.competitionId, w.distanceIds[0]!), { now: NOW, guestEmail: 'ann@x.test' })).rejects.toThrow(/already entered/);
    // The same runner from a Chabuka account is a different entrant.
    await expect(r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!), { now: NOW })).resolves.toMatchObject({ state: 'confirmed' });
  });

  it('the entry form lists distances with their age rules and spots left', async () => {
    const w = await race([dist('5K', 5, 1), dist('Half', 21.1, 500, { minAge: 18 })]);
    await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!), { now: NOW });
    const form = await r.raceEntryForm(w.client, w.competitionId, NOW);
    expect(form).toMatchObject({ kind: 'race', open: true, name: 'Lusaka Fun Run' });
    expect(form.distances.map((d) => [d.name, d.minAge, d.spotsLeft])).toEqual([['5K', null, 2], ['Half', 18, 3]]);
  });

  it('a paid distance: on sale on WaitApp, entry pending with a checkout link, ticket.issued confirms once', async () => {
    const w = await race([dist('10K', 10, 500, { price: 250 })]);
    await expect(r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!), { now: NOW })).rejects.toThrow(/not open yet/);
    await r.openRaceEntries(w.client, ORG, { competitionId: w.competitionId });
    expect(waCalls[0]!.body).toMatchObject({ chabukaMatchId: w.competitionId, tiers: [{ name: '10K', price: 250, capacity: 3 }] });
    const out = (await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!, { runnerName: 'Paid Runner' }), { now: NOW })) as { state: string; entryId: string; checkoutUrl: string };
    expect(out.state).toBe('pending_payment');
    expect(out.checkoutUrl).toContain(`cref=race%3A${out.entryId}`);
    expect(out.checkoutUrl).toContain('tier=tier-10K&qty=1');
    const ticket = { eventId: 'evt-1', paymentId: 'pay-1', ticketIds: ['t1'], ref: `race:${out.entryId}` };
    await r.confirmRaceFromTicket(w.client, ticket);
    await r.confirmRaceFromTicket(w.client, ticket);
    expect(w.t.race_entries!.get(out.entryId)).toMatchObject({ status: 'confirmed', bib: 500, paid_ref: 'pay-1' });
    const raceRow = (await r.raceForEvent(w.client, 'evt-1'))!;
    await r.raceTicketsRefunded(w.client, raceRow as never, ['t1']);
    expect(w.t.race_entries!.get(out.entryId)!['status']).toBe('refunded');
    // A runner cannot cancel a paid entry themselves.
    const other = (await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!, { runnerName: 'Second Payer' }), { now: NOW })) as { entryId: string };
    await r.confirmRaceFromTicket(w.client, { eventId: 'evt-1', paymentId: 'pay-2', ticketIds: ['t2'], ref: `race:${other.entryId}` });
    await expect(r.cancelRaceEntry(w.client, RUNNER, { entryId: other.entryId })).rejects.toThrow(/organiser/);
  });

  it('paying for a different ticket type puts the runner in the distance they paid for', async () => {
    const w = await race([dist('10K', 10, 500, { price: 250 }), dist('Half', 21.1, 1000, { price: 400 })]);
    await r.openRaceEntries(w.client, ORG, { competitionId: w.competitionId });
    const out = (await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[1]!), { now: NOW })) as { entryId: string };
    await r.confirmRaceFromTicket(w.client, { eventId: 'evt-1', paymentId: 'pay-9', ticketIds: ['t9'], ref: `race:${out.entryId}`, tierName: '10K' });
    expect(w.t.race_entries!.get(out.entryId)).toMatchObject({ distance_id: w.distanceIds[0], bib: 500, status: 'confirmed' });
  });

  it('an unpaid entry stops holding a place after two hours', async () => {
    const w = await race([dist('10K', 10, 500, { price: 250, fieldLimit: 1 })]);
    await r.openRaceEntries(w.client, ORG, { competitionId: w.competitionId });
    await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!), { now: NOW });
    await expect(r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!, { runnerName: 'Late One' }), { now: NOW })).rejects.toThrow(/full/);
    const later = new Date(NOW.getTime() + 3 * 3600_000);
    await expect(r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!, { runnerName: 'Late One' }), { now: later })).resolves.toMatchObject({ state: 'pending_payment' });
  });
});

describe('race day', () => {
  async function field() {
    const w = await race([dist('5K', 5, 1, { fieldLimit: 10 }), dist('10K', 10, 500)]);
    const names: [string, 'female' | 'male', string][] = [ // the third value is unused now (no dates of birth)
      ['Ann', 'female', '1990-01-01'],
      ['Ben', 'male', '1985-01-01'],
      ['Cat', 'female', '1970-01-01'],
      ['Dan', 'male', '2000-01-01'],
    ];
    for (const [n, g] of names) await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!, { runnerName: n, gender: g }), { now: NOW });
    await r.appointRaceOfficial(w.client, ORG, { competitionId: w.competitionId, email: 'line@example.test', role: 'finish' });
    return w;
  }

  it('officials start the clock and record bibs; blank marks are fixed later; wrong distance is flagged', async () => {
    const w = await field();
    const D = w.distanceIds[0]!;
    await expect(r.finishMark(w.client, OFFICIAL, { distanceId: D, bib: 1, clientId: 'm-000001', deviceAt: NOW.toISOString() }, { now: NOW })).rejects.toThrow(/Start the clock/);
    await r.startGun(w.client, OFFICIAL, { distanceId: D, at: '2026-12-06T03:30:00Z' });
    const at = (min: number) => new Date(Date.parse('2026-12-06T03:30:00Z') + min * 60_000);
    const m1 = (await r.finishMark(w.client, OFFICIAL, { distanceId: D, bib: 2, clientId: 'm-000001', deviceAt: at(20).toISOString() }, { now: at(20) })) as { position: number; time: string; runner: string };
    expect(m1).toMatchObject({ position: 1, time: '20:00', runner: 'Ben' });
    const dup = (await r.finishMark(w.client, OFFICIAL, { distanceId: D, bib: 2, clientId: 'm-000001', deviceAt: at(20).toISOString() }, { now: at(20) })) as { state: string };
    expect(dup.state).toBe('duplicate');
    const blank = (await r.finishMark(w.client, OFFICIAL, { distanceId: D, bib: null, clientId: 'm-000002', deviceAt: at(22).toISOString() }, { now: at(22) })) as { markId: string };
    await r.finishMark(w.client, OFFICIAL, { distanceId: D, bib: 1, clientId: 'm-000003', deviceAt: at(25).toISOString() }, { now: at(25) });
    await r.resolveMark(w.client, OFFICIAL, { markId: blank.markId, bib: 3 });
    const wrong = (await r.finishMark(w.client, OFFICIAL, { distanceId: D, bib: 999, clientId: 'm-000004', deviceAt: at(26).toISOString() }, { now: at(26) })) as { warning: string };
    expect(wrong.warning).toMatch(/No confirmed runner/);
    await expect(r.finishMark(w.client, STRANGER, { distanceId: D, bib: 4, clientId: 'm-000005', deviceAt: at(27).toISOString() }, { now: at(27) })).rejects.toThrow(/officials/);

    await r.setResult(w.client, ORG, { entryId: [...w.t.race_entries!.values()].find((e) => e['runner_name'] === 'Dan')!['id'], status: 'dnf' });
    const pub = (await r.publishResults(w.client, ORG, { distanceId: D })) as { finishers: number };
    expect(pub.finishers).toBe(3);
    const res = await r.getRaceResults(w.client, STRANGER, w.competitionId);
    expect(res.results.map((x) => [x.name, x.overall, x.genderPos])).toEqual([
      ['Ben', 1, 1],
      ['Cat', 2, 1],
      ['Ann', 3, 2],
      ['Dan', null, null],
    ]);
  });

  it('a timing CSV replaces results and reports unknown bibs', async () => {
    const w = await field();
    const out = (await r.importResults(w.client, ORG, {
      distanceId: w.distanceIds[0],
      mode: 'replace',
      rows: [
        { bib: 1, gunSeconds: 1500, chipSeconds: 1490, status: 'finished' },
        { bib: 77, gunSeconds: 1600, chipSeconds: null, status: 'finished' },
      ],
    })) as { imported: number; unknownBibs: number[] };
    expect(out).toMatchObject({ imported: 1, unknownBibs: [77] });
    await expect(r.importResults(w.client, OFFICIAL, { distanceId: w.distanceIds[0], rows: [{ bib: 1, gunSeconds: 1, chipSeconds: null, status: 'finished' }] })).rejects.toThrow(/organiser/);
  });

  it('results stay hidden from others until published; my races shows the time once published', async () => {
    const w = await field();
    await r.importResults(w.client, ORG, { distanceId: w.distanceIds[0], rows: [{ bib: 1, gunSeconds: 1500, chipSeconds: null, status: 'finished' }] });
    expect((await r.getRaceResults(w.client, STRANGER, w.competitionId)).results).toHaveLength(0);
    expect((await r.myRaces(w.client, RUNNER)).find((x) => x.bib === 1)!.result).toBeNull();
    await r.publishResults(w.client, ORG, { distanceId: w.distanceIds[0] });
    expect((await r.myRaces(w.client, RUNNER)).find((x) => x.bib === 1)!.result).toMatchObject({ seconds: 1500, overall: 1 });
  });
});

describe('publishing a race', () => {
  it('a new race is hidden; only the organiser can enter it until it is published', async () => {
    const w = world();
    const made = await r.createRace(w.client, ORG, { name: 'Quiet Ride', sportId: SPORT, area: 'Lusaka', startsOn: '2026-12-06', distances: [dist('50 km', 50, 1)] });
    expect(w.t.competitions!.get(made.competitionId)).toMatchObject({ visibility: 'private' });
    await expect(r.enterRace(w.client, RUNNER, runner(made.competitionId, made.distanceIds[0]!), { now: NOW })).rejects.toThrow(/not open for entries yet/);
    await expect(r.publishRace(w.client, STRANGER, { competitionId: made.competitionId })).rejects.toThrow(/organiser/);
    await r.enterRace(w.client, ORG, runner(made.competitionId, made.distanceIds[0]!, { runnerName: 'Test Entry' }), { now: NOW });
    await r.publishRace(w.client, ORG, { competitionId: made.competitionId });
    expect(w.t.competitions!.get(made.competitionId)).toMatchObject({ visibility: 'public' });
    await r.enterRace(w.client, RUNNER, runner(made.competitionId, made.distanceIds[0]!), { now: NOW });
    await r.unpublishRace(w.client, ORG, { competitionId: made.competitionId });
    expect(w.t.competitions!.get(made.competitionId)).toMatchObject({ visibility: 'private' });
  });

  it('paid entries go on sale only once the race is published', async () => {
    const w = world();
    const made = await r.createRace(w.client, ORG, { name: 'Paid Ride', sportId: SPORT, area: 'Lusaka', startsOn: '2026-12-06', distances: [dist('100 km', 100, 1, { price: 300 })] });
    await expect(r.openRaceEntries(w.client, ORG, { competitionId: made.competitionId })).rejects.toThrow(/Publish the race/);
    expect(waCalls).toHaveLength(0);
  });

  it('keeps the map centre on the race settings', async () => {
    const w = await race();
    await r.setRaceMapCentre(w.client, ORG, { competitionId: w.competitionId, lat: -15.4, lng: 28.31 });
    expect((w.t.competitions!.get(w.competitionId)!['race_settings'] as { mapCentre: unknown }).mapCentre).toEqual({ lat: -15.4, lng: 28.31 });
  });
});

describe('following roads (Google, capped)', () => {
  const line = (n: number, step = 0.002): number[][] => Array.from({ length: n }, (_, i) => [-15.4 + i * step, 28.3]);
  // Google's encoded polyline for two points, enough for the planner to join.
  const POLY = '_p~iF~ps|U_ulLnnqC';

  function google(opts: { roadsOk?: boolean } = {}) {
    const calls: { url: string; body?: unknown }[] = [];
    const f = (async (url: string, init?: { body?: string }) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
      if (url.includes('roads.googleapis.com')) {
        const path = decodeURIComponent(url.split('path=')[1]!.split('&')[0]!).split('|');
        const snappedPoints = opts.roadsOk === false
          ? [{ location: { latitude: -15.4, longitude: 28.3 }, originalIndex: 0 }, { location: { latitude: -10, longitude: 28.3 }, originalIndex: 1 }]
          : path.map((p, i) => { const [a, b] = p.split(','); return { location: { latitude: Number(a), longitude: Number(b) + 0.0001 }, originalIndex: i }; });
        return { ok: true, json: async () => ({ snappedPoints }) };
      }
      return { ok: true, json: async () => ({ routes: [{ polyline: { encodedPolyline: POLY } }] }) };
    }) as unknown as typeof fetch;
    return { calls, f };
  }

  it('joins taps with the Routes API, 12 points a request, and counts the use', async () => {
    const w = await race();
    const g = google();
    const out = await r.snapRoute(w.client, ORG, { competitionId: w.competitionId, mode: 'tap', points: line(23) }, { fetch: g.f, key: 'k', now: NOW });
    expect(out.points!.length).toBeGreaterThanOrEqual(2);
    expect(g.calls).toHaveLength(2);
    expect((g.calls[0]!.body as { intermediates: unknown[] }).intermediates).toHaveLength(10);
    expect([...w.t.route_snap_usage!.values()][0]).toMatchObject({ routes_calls: 2, roads_calls: 0, user_id: ORG });
  });

  it('traces a drawn line with the Roads API, 100 points a request', async () => {
    const w = await race();
    const g = google();
    const out = await r.snapRoute(w.client, ORG, { competitionId: w.competitionId, mode: 'stroke', points: line(150) }, { fetch: g.f, key: 'k', now: NOW });
    expect(out.points!.length).toBeGreaterThan(100);
    expect(g.calls.filter((c) => c.url.includes('roads.googleapis.com'))).toHaveLength(2);
    expect([...w.t.route_snap_usage!.values()][0]).toMatchObject({ roads_calls: 2, routes_calls: 0 });
  });

  it('a drawn line the Roads API gets wrong is routed instead', async () => {
    const w = await race();
    const g = google({ roadsOk: false });
    const out = await r.snapRoute(w.client, ORG, { competitionId: w.competitionId, mode: 'stroke', points: line(5) }, { fetch: g.f, key: 'k', now: NOW });
    expect(out.points).not.toBeNull();
    expect(g.calls.map((c) => (c.url.includes('roads') ? 'roads' : 'routes'))).toEqual(['roads', 'routes']);
  });

  it('stops at the daily cap per race, and starts again the next day', async () => {
    const w = await race();
    const g = google();
    const day = '2026-11-20';
    w.t.route_snap_usage!.set(`${day}:${w.competitionId}:${ORG}`, { day, race_id: w.competitionId, user_id: ORG, routes_calls: 150, roads_calls: 0 });
    const out = await r.snapRoute(w.client, ORG, { competitionId: w.competitionId, mode: 'tap', points: line(2) }, { fetch: g.f, key: 'k', now: NOW });
    expect(out).toMatchObject({ points: null, reason: 'cap' });
    expect(g.calls).toHaveLength(0);
    const tomorrow = await r.snapRoute(w.client, ORG, { competitionId: w.competitionId, mode: 'tap', points: line(2) }, { fetch: g.f, key: 'k', now: new Date('2026-11-21T08:00:00Z') });
    expect(tomorrow.points).not.toBeNull();
  });

  it('stops at the per-person cap across races', async () => {
    const w = await race();
    const day = '2026-11-20';
    w.t.route_snap_usage!.set(`${day}:other:${ORG}`, { day, race_id: 'other', user_id: ORG, routes_calls: 200, roads_calls: 100 });
    const out = await r.snapRoute(w.client, ORG, { competitionId: w.competitionId, mode: 'tap', points: line(2) }, { fetch: google().f, key: 'k', now: NOW });
    expect(out).toMatchObject({ points: null, reason: 'cap' });
  });

  it('only the organiser can use it, and no key means lines stay as drawn', async () => {
    const w = await race();
    await expect(r.snapRoute(w.client, STRANGER, { competitionId: w.competitionId, mode: 'tap', points: line(2) }, { fetch: google().f, key: 'k', now: NOW })).rejects.toThrow(/organiser/);
    const out = await r.snapRoute(w.client, ORG, { competitionId: w.competitionId, mode: 'tap', points: line(2) }, { fetch: google().f, key: '', now: NOW });
    expect(out).toMatchObject({ points: null, reason: 'unavailable' });
  });
});

describe('"I have started" and the race TV', () => {
  const START = new Date('2026-12-06T05:31:00+02:00');
  const enter = async (w: Awaited<ReturnType<typeof race>>, extra: Record<string, unknown> = {}) =>
    ((await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!, extra), { now: NOW })) as { entryId: string }).entryId;
  const board = async (w: Awaited<ReturnType<typeof race>>, now = new Date(START.getTime() + 600_000)) =>
    raceBoard(w.client, w.t.competitions!.get(w.competitionId) as never, now);

  it('only the entrant, only around the start; it can be taken back; no finish time comes of it', async () => {
    const w = await race();
    const entryId = await enter(w);
    await expect(r.selfStart(w.client, STRANGER, { entryId }, { now: START })).rejects.toThrow(/not found/);
    await expect(r.selfStart(w.client, RUNNER, { entryId }, { now: NOW })).rejects.toThrow(/an hour before/);
    await r.selfStart(w.client, RUNNER, { entryId }, { now: START });
    await r.selfStart(w.client, RUNNER, { entryId }, { now: new Date(START.getTime() + 60_000) });
    expect((await board(w)).distances[0]!.onCourse).toEqual([expect.objectContaining({ name: 'Ann Banda', startedAt: START.toISOString() })]);
    expect((await board(w)).distances[0]!.finishers).toEqual([]);
    await r.selfStart(w.client, RUNNER, { entryId, undo: true }, { now: START });
    expect((await board(w)).distances[0]!.onCourse).toEqual([]);
  });

  it('unpublished finishes show as provisional unless the organiser turns that off; young bands are shortened', async () => {
    const w = await race();
    const settings = { ...(w.t.competitions!.get(w.competitionId)!['race_settings'] as object), ageGroups: true };
    await r.updateRaceSettings(w.client, ORG, { competitionId: w.competitionId, settings });
    const entryId = await enter(w, { ageGroup: 'U20' });
    await r.startGun(w.client, ORG, { distanceId: w.distanceIds[0], at: START.toISOString() });
    await r.finishMark(w.client, ORG, { distanceId: w.distanceIds[0], bib: 1, clientId: 'a-mark-0001', deviceAt: new Date(START.getTime() + 1_500_000).toISOString() }, { now: new Date(START.getTime() + 1_500_000) });
    await expect(r.selfStart(w.client, RUNNER, { entryId }, { now: START })).rejects.toThrow(/already recorded/);
    const shown = await board(w);
    expect(shown.provisional).toBe(true);
    expect(shown.distances[0]!.finishers).toEqual([expect.objectContaining({ name: 'Ann B.', seconds: 1500 })]);
    await r.updateRaceSettings(w.client, ORG, { competitionId: w.competitionId, settings: { ...settings, tvLive: false } });
    const hidden = await board(w);
    expect(hidden.distances[0]).toMatchObject({ finished: 1, finishers: [] });
    expect(hidden.provisional).toBe(false);
  });
});

describe('the broadcast and timing points', () => {
  const START = new Date('2026-12-06T05:31:00+02:00');
  const after = (s: number) => new Date(START.getTime() + s * 1000);
  const tap = (distanceId: string, km: number, bib: number, s: number) => ({ distanceId, km, bib, clientId: `tap-${km}-${bib}-${s}`, deviceAt: after(s).toISOString() });

  const setPoints = (w: Awaited<ReturnType<typeof race>>, who: string, distanceId: string, km: number[], extra: Record<string, unknown> = {}) =>
    bc.saveBroadcast(w.client, who, { competitionId: w.competitionId, broadcast: {}, splitPoints: [{ distanceId, km }], ...extra });

  it('only the organiser sets timing points, and only the line crew records at them', async () => {
    const w = await race();
    const ten = w.distanceIds[1]!;
    await expect(setPoints(w, STRANGER, ten, [5])).rejects.toThrow(/organiser/);
    await expect(setPoints(w, ORG, ten, [10])).rejects.toThrow(/before the finish/);
    await setPoints(w, ORG, ten, [5, 2.5, 5]);
    await expect(bc.splitMark(w.client, ORG, tap(ten, 5, 500, 1400), { now: after(1400) })).rejects.toThrow(/Start the clock/);
    await r.startGun(w.client, ORG, { distanceId: ten, at: START.toISOString() });
    await expect(bc.splitMark(w.client, STRANGER, tap(ten, 5, 500, 1400), { now: after(1400) })).rejects.toThrow(/officials/);
    await expect(bc.splitMark(w.client, ORG, tap(ten, 7, 500, 1400), { now: after(1400) })).rejects.toThrow(/no longer set up/);
  });

  it('the screen ranks each point, works out the section time, and a second tap or an undo does not move the finish', async () => {
    const w = await race();
    const ten = w.distanceIds[1]!;
    await r.enterRace(w.client, RUNNER, runner(w.competitionId, ten), { now: NOW });
    await setPoints(w, ORG, ten, [2.5, 5]);
    await r.startGun(w.client, ORG, { distanceId: ten, at: START.toISOString() });
    await bc.splitMark(w.client, ORG, tap(ten, 2.5, 500, 700), { now: after(700) });
    const five = tap(ten, 5, 500, 1400);
    await bc.splitMark(w.client, ORG, five, { now: after(1400) });
    expect(await bc.splitMark(w.client, ORG, five, { now: after(1401) })).toMatchObject({ state: 'duplicate' });
    const again = await bc.splitMark(w.client, ORG, tap(ten, 5, 500, 1500), { now: after(1500) });
    expect(again).toMatchObject({ warning: expect.stringMatching(/already/) });
    const d = (await raceBoard(w.client, w.t.competitions!.get(w.competitionId) as never, after(1600))).distances[1]!;
    expect(d.checkpoints.map((c) => c.km)).toEqual([2.5, 5]);
    expect(d.checkpoints[1]!.runners).toEqual([expect.objectContaining({ bib: 500, seconds: 1400, sectionKm: 2.5, sectionSeconds: 700 })]);
    expect(d.finishers).toEqual([]);
    expect(w.t.race_results!.size).toBe(0);
  });

  it('only the organiser changes the broadcast, and junk links are refused', async () => {
    const w = await race();
    const broadcast = { message: 'Prizes at 11:00', hidden: ['map'] };
    await expect(bc.saveBroadcast(w.client, STRANGER, { competitionId: w.competitionId, broadcast })).rejects.toThrow(/organiser/);
    await expect(bc.saveBroadcast(w.client, ORG, { competitionId: w.competitionId, broadcast: { slides: [{ id: 'a', kind: 'image', url: 'javascript:alert(1)' }] } })).rejects.toThrow();
    await bc.saveBroadcast(w.client, ORG, { competitionId: w.competitionId, broadcast, tvLive: false });
    const setup = await bc.getBroadcastSetup(w.client, ORG, w.competitionId);
    expect(setup).toMatchObject({ tvLive: false, broadcast: { message: 'Prizes at 11:00', hidden: ['map'], sponsorBadge: true } });
    await expect(bc.getBroadcastSetup(w.client, STRANGER, w.competitionId)).rejects.toThrow(/organiser/);
  });
});

describe('one save, or none', () => {
  it('a refused video link or timing point leaves everything as it was', async () => {
    const w = await race();
    const before = structuredClone(w.t.competitions!.get(w.competitionId));
    const broadcast = { message: 'New message' };
    await expect(bc.saveBroadcast(w.client, ORG, { competitionId: w.competitionId, broadcast, streamUrl: 'not a link' })).rejects.toThrow(/live stream/);
    await expect(bc.saveBroadcast(w.client, ORG, { competitionId: w.competitionId, broadcast, splitPoints: [{ distanceId: w.distanceIds[1], km: [50] }] })).rejects.toThrow(/before the finish/);
    expect(w.t.competitions!.get(w.competitionId)).toEqual(before);
  });
});

describe('scorekeeper links', () => {
  const START = new Date('2026-12-06T05:31:00+02:00');
  const after = (s: number) => new Date(START.getTime() + s * 1000);
  const PHONE = 'device-aaaaaaaaaaaaaaaa';
  const OTHER = 'device-bbbbbbbbbbbbbbbb';
  const make = async (w: Awaited<ReturnType<typeof race>>) => (await sl.createScoreLink(w.client, ORG, { eventId: w.competitionId, forName: 'Joseph Phiri' }, { now: START })).token;
  const finish = (distanceId: string, clientId: string) => ({ distanceId, bib: 1, clientId, deviceAt: after(1500).toISOString() });

  it('only the organiser makes one; the first phone keeps it; it can be switched off and it runs out', async () => {
    const w = await race();
    await expect(sl.createScoreLink(w.client, STRANGER, { eventId: w.competitionId, forName: 'Me' })).rejects.toThrow(/organiser/);
    const token = await make(w);
    expect([...w.t.score_links!.values()][0]!['token_hash']).not.toBe(token);
    expect(await sl.openScoreLink(w.client, { token, device: PHONE }, { now: START })).toMatchObject({ state: 'who', forName: 'Joseph Phiri' });
    await sl.openScoreLink(w.client, { token, device: PHONE, name: 'Joe P', phone: '0977 000 111' }, { now: START });
    await expect(sl.openScoreLink(w.client, { token, device: OTHER, name: 'Someone', phone: '0977000222' }, { now: START })).rejects.toThrow(/another phone/);
    await expect(sl.openScoreLink(w.client, { token, device: PHONE }, { now: after(10 * 86400) })).rejects.toThrow(/run out/);
    const list = await sl.listScoreLinks(w.client, ORG, w.competitionId);
    expect(list.links[0]).toMatchObject({ forName: 'Joseph Phiri', openedBy: 'Joe P', openedPhone: '0977 000 111' });
    await sl.revokeScoreLink(w.client, ORG, { linkId: list.links[0]!.id });
    await expect(sl.openScoreLink(w.client, { token, device: PHONE }, { now: START })).rejects.toThrow(/switched this link off/);
  });

  it('records for its own race only, keeps a log, and cannot touch another race or kind of event', async () => {
    const w = await race();
    const token = await make(w);
    await sl.openScoreLink(w.client, { token, device: PHONE, name: 'Joe P', phone: '0977000111' }, { now: START });
    await r.enterRace(w.client, RUNNER, runner(w.competitionId, w.distanceIds[0]!), { now: NOW });
    await r.startGun(w.client, ORG, { distanceId: w.distanceIds[0], at: START.toISOString() });
    const write = (action: string, input: Record<string, unknown>, device = PHONE) => sl.scoreWrite(w.client, { token, device, action, input }, { now: after(1500) });
    await expect(write('finish', finish(w.distanceIds[0]!, 'link-0001'), OTHER)).rejects.toThrow(/another phone/);
    await write('finish', finish(w.distanceIds[0]!, 'link-0002'));
    expect(w.t.race_results!.size).toBe(1);
    w.t.race_distances!.set(id(90), { id: id(90), competition_id: id(91), name: 'Elsewhere', gun_started_at: START.toISOString() });
    w.t.race_finish_marks!.set(id(92), { id: id(92), distance_id: id(90), bib: 1, voided: false });
    await expect(write('finish', finish(id(90), 'link-0003'))).rejects.toThrow(/not part/);
    await expect(write('void_finish', { markId: id(92) })).rejects.toThrow(/not part/);
    await expect(write('golf', { scores: [] })).rejects.toThrow(/not part/);
    expect((await sl.listScoreLinks(w.client, ORG, w.competitionId)).links[0]!.entries.map((e) => e.what)).toEqual(['Finish: bib 1']);
  });
});
