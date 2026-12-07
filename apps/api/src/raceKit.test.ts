import { describe, expect, it, vi } from 'vitest';
import { packLine, parseKml, parseRouteFile, raceSettingsSchema } from '@chabuka/shared';
import { FakeQuery } from './testing.js';
import type { Row } from './testing.js';

const sent: { ids: string[]; payload: Record<string, unknown> }[] = [];
vi.mock('./actions.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./actions.js')>();
  return { ...real, notifyUsers: async (ids: string[], _t: string, payload: Record<string, unknown>) => { sent.push({ ids, payload }); } };
});
const rr = await import('./raceReminders.js');

describe('race settings', () => {
  it('keeps old free-text pack notes and takes the new race-day details', () => {
    const old = raceSettingsSchema.parse({ packCollection: 'Friday at the mall' });
    expect(packLine(old)).toBe('Friday at the mall');
    const s = raceSettingsSchema.parse({ gatesOpenAt: '03:50', lateStartMinutes: 10, pack: { date: '2026-12-04', from: '08:00', to: '19:00', place: 'ZNS Chamba Valley' }, brand: { primary: '#0E8F45', accent: '#F28C1B' } });
    expect(packLine(s)).toBe('Friday 4 December, 08:00 to 19:00, ZNS Chamba Valley');
    expect(() => raceSettingsSchema.parse({ gatesOpenAt: '3am' })).toThrow();
  });
});

describe('KML routes', () => {
  const kml = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Eagles 6K</name>
    <Placemark><Point><coordinates>28.3,-15.4,0</coordinates></Point></Placemark>
    <Placemark><LineString><coordinates>28.30,-15.40,1200 28.31,-15.41,1201 28.32,-15.42,1203</coordinates></LineString></Placemark></Document></kml>`;
  it('reads the longest line, with latitude and longitude the right way round', () => {
    const r = parseKml(kml);
    expect(r.name).toBe('Eagles 6K');
    expect(r.points).toEqual([[-15.4, 28.3, 1200], [-15.41, 28.31, 1201], [-15.42, 28.32, 1203]]);
    expect(parseRouteFile(kml).points).toHaveLength(3);
  });
  it('refuses files without a route', () => {
    expect(() => parseKml('<kml><Document></Document></kml>')).toThrow(/No route/);
    expect(() => parseKml('<gpx></gpx>')).toThrow(/not a KML/);
  });
});

describe('race reminders', () => {
  const settings = raceSettingsSchema.parse({ gatesOpenAt: '03:50', lateStartMinutes: 10, pack: { date: '2026-12-04', from: '08:00', to: '19:00', place: 'ZNS Chamba Valley' } });
  const race = { starts_on: '2026-12-05', settings };
  const first = new Date('2026-12-05T04:30:00+02:00');

  it('are due at the right times, Lusaka time', () => {
    expect(rr.dueReminders(race, first, new Date('2026-12-03T17:00:00+02:00'))).toEqual([]);
    expect(rr.dueReminders(race, first, new Date('2026-12-03T19:00:00+02:00'))).toEqual(['pack_eve']);
    expect(rr.dueReminders(race, first, new Date('2026-12-04T19:00:00+02:00'))).toEqual(['race_eve']);
    expect(rr.dueReminders(race, first, new Date('2026-12-05T03:10:00+02:00'))).toEqual(['gates_soon']);
    expect(rr.dueReminders(race, first, new Date('2026-12-05T04:00:00+02:00'))).toEqual([]);
  });

  it('go once each, to confirmed runners with an account only', async () => {
    const t: Record<string, Map<string, Row>> = { competitions: new Map(), race_distances: new Map(), race_entries: new Map(), race_reminders_sent: new Map() };
    const keys: Record<string, (x: Row) => string> = { race_reminders_sent: (x) => `${String(x['entry_id'])}:${String(x['kind'])}` };
    const svc = { from: (n: string) => new FakeQuery(t[n]!, keys[n] ?? ((x) => String(x['id']))) } as never;
    t['competitions']!.set('r1', { id: 'r1', name: 'Eagles Marathon 2026', kind: 'race', status: 'registration', starts_on: '2026-12-05', race_settings: settings });
    t['race_distances']!.set('d6', { id: 'd6', competition_id: 'r1', name: '6 km', starts_at: '2026-12-05T05:30:00+02:00' });
    t['race_entries']!.set('e1', { id: 'e1', competition_id: 'r1', user_id: 'u1', distance_id: 'd6', status: 'confirmed', runner_name: 'Chanda' });
    t['race_entries']!.set('e2', { id: 'e2', competition_id: 'r1', user_id: 'u2', distance_id: 'd6', status: 'pending_payment', runner_name: 'Mwila' });
    t['race_entries']!.set('e3', { id: 'e3', competition_id: 'r1', user_id: null, distance_id: 'd6', status: 'confirmed', runner_name: 'Guest' });
    sent.length = 0;
    const now = new Date('2026-12-04T19:00:00+02:00');
    expect(await rr.runRaceReminders(svc, { now })).toEqual({ sent: 1 });
    expect(sent[0]!.ids).toEqual(['u1']);
    expect(String(sent[0]!.payload['body'])).toContain('Gates open at 03:50. Chanda, the 6 km starts at 05:30. No joining after 10 minutes.');
    expect(await rr.runRaceReminders(svc, { now })).toEqual({ sent: 0 });
  });
});
