import { describe, expect, it } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';
import { eventPageHtml, getPublicEvent, withEventMeta } from './publicEvents.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PUBLIC = id(1);
const PRIVATE = id(2);
const RACE = id(3);
const ORGANISER = id(10);
const SPORT = id(20);
const A = id(31);
const B = id(32);

function world() {
  const names = ['competitions', 'competition_entries', 'fixtures', 'competition_sponsors', 'announcements', 'sports', 'public_profiles', 'venues', 'teams'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  let n = 100;
  const client = {
    from(table: string) {
      const map = t[table];
      if (!map) throw new Error(`unexpected table ${table}`);
      return new FakeQuery(map, (x) => {
        if (!x['id']) x['id'] = id(n++);
        return String(x['id']);
      });
    },
  };
  const base = { organiser_id: ORGANISER, sport_id: SPORT, format: 'round_robin', status: 'live', starts_on: '2027-03-14', points_win: 3, points_draw: 1, points_loss: 0 };
  t['competitions']!.set(PUBLIC, { ...base, id: PUBLIC, name: 'Testing Day Cup', kind: 'tournament', visibility: 'public', category: 'charity', cause_name: 'Free HIV testing', area: 'Bauleni', banner_url: 'https://x.test/b.png' });
  t['competitions']!.set(PRIVATE, { ...base, id: PRIVATE, name: 'Schools U12', kind: 'league', visibility: 'private' });
  t['competitions']!.set(RACE, { ...base, id: RACE, name: 'Fun run', kind: 'race', visibility: 'public' });
  t['sports']!.set(SPORT, { id: SPORT, name: 'football' });
  t['public_profiles']!.set(ORGANISER, { id: ORGANISER, name: 'Temwani' });
  t['teams']!.set(A, { id: A, name: 'Kalingalinga Stars', logo_url: null, kit_colour: null, description: 'private notes', join_policy: 'invite' });
  t['teams']!.set(B, { id: B, name: 'Bauleni United', logo_url: null, kit_colour: null });
  t['competition_entries']!.set(id(41), { id: id(41), competition_id: PUBLIC, team_id: A, status: 'approved' });
  t['competition_entries']!.set(id(42), { id: id(42), competition_id: PUBLIC, team_id: B, status: 'approved' });
  t['fixtures']!.set(id(51), { id: id(51), competition_id: PUBLIC, home_team_id: A, away_team_id: B, home_score: 2, away_score: 1, status: 'finished', stage: 'league', round: 1, reported_by: ORGANISER });
  t['competition_sponsors']!.set(id(61), { id: id(61), competition_id: PUBLIC, name: 'Zanaco', tier: 'title', sort: 0 });
  return { t, svc: withRpc(client) as never };
}

describe('public event page', () => {
  it('shows a public tournament: cause, sponsors, results and the table, with team names only', async () => {
    const w = world();
    const r = await getPublicEvent(w.svc, PUBLIC);
    expect(r.event).toMatchObject({ name: 'Testing Day Cup', category: 'charity', sport: 'football', status: 'live' });
    expect(r.cause?.name).toBe('Free HIV testing');
    expect(r.host.name).toBe('Temwani');
    expect(r.sponsors).toEqual([{ name: 'Zanaco', logoUrl: null, url: null, tier: 'title' }]);
    expect(r.fixtures[0]).toMatchObject({ homeTeamId: A, homeScore: 2, awayScore: 1, status: 'finished' });
    expect(r.tables[0]!.rows[0]).toMatchObject({ teamId: A, points: 3 });
    // Nothing beyond what a spectator needs.
    expect(Object.keys(r.teams[0]!).sort()).toEqual(['colour', 'id', 'logoUrl', 'name']);
    expect(JSON.stringify(r)).not.toContain('private notes');
    expect(r.fixtures[0]).not.toHaveProperty('reportedBy');
  });

  it('shows a published race with its distances and no runners, and hides an unpublished one', async () => {
    const w = world();
    w.t['race_distances'] = new Map([[id(71), { id: id(71), competition_id: RACE, name: '10K', distance_km: '10.000', starts_at: '2027-03-14T06:00:00Z', price: '150.00', currency: 'ZMW', sort: 0 }]]);
    const r = await getPublicEvent(w.svc, RACE);
    expect(r.distances).toEqual([{ name: '10K', km: 10, startsAt: '2027-03-14T06:00:00Z', price: 150, currency: 'ZMW' }]);
    expect(r.tables).toEqual([]);
    w.t['competitions']!.get(RACE)!['visibility'] = 'private';
    await expect(getPublicEvent(w.svc, RACE)).rejects.toThrow(/not public/);
  });

  it('refuses private events and kinds that have their own pages', async () => {
    const w = world();
    await expect(getPublicEvent(w.svc, PRIVATE)).rejects.toThrow(/not public/);
    await expect(getPublicEvent(w.svc, id(99))).rejects.toThrow(/not public/);
  });
});

describe('link previews', () => {
  const index = '<!doctype html><html><head><title>Chabuka</title><meta name="description" content="old" /></head><body></body></html>';
  const fetcher = (async () => new Response(index, { status: 200 })) as unknown as typeof fetch;

  it('puts the event title, cause and banner into the page head, escaped', () => {
    const html = withEventMeta(index, { title: 'Cup <script>', description: 'A "quoted" cause', image: 'https://x.test/b.png', url: 'https://c.test/e/1' });
    expect(html).toContain('<title>Cup &lt;script&gt;</title>');
    expect(html).toContain('og:description" content="A &quot;quoted&quot; cause"');
    expect(html).toContain('og:image" content="https://x.test/b.png"');
    expect(html).not.toContain('content="old"');
  });

  it('serves the plain app page for a private event, so nothing about it leaks', async () => {
    const w = world();
    const pub = await eventPageHtml(w.svc, PUBLIC, fetcher);
    expect(pub).toContain('Testing Day Cup | Chabuka');
    expect(pub).toContain('Playing for Free HIV testing.');
    const priv = await eventPageHtml(w.svc, PRIVATE, fetcher);
    expect(priv).not.toContain('Schools U12');
  });
});
