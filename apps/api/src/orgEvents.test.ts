import { describe, expect, it } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';
import { createCompetitionV2, isEventAdmin } from './competitions.js';
import { submitCharityProof } from './orgs.js';
import { reviewCharity } from './adminTools.js';
import { getPublicEvent, getPublicOrg } from './publicEvents.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1);
const PENDING_ORG = id(2);
const DIRECTOR = id(10);
const COACH = id(11);
const STRANGER = id(12);
const ADMIN = id(13);
const SPORT = id(20);

function world() {
  const names = ['competitions', 'org_staff', 'organisations', 'platform_admins', 'admin_audit', 'competition_entries', 'fixtures', 'competition_sponsors', 'announcements', 'sports', 'public_profiles', 'venues', 'teams', 'circles'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const keys: Record<string, (x: Row) => string> = {
    org_staff: (x) => `${String(x['org_id'])}:${String(x['user_id'])}`,
    platform_admins: (x) => String(x['user_id']),
  };
  let n = 100;
  const client = {
    from(table: string) {
      const map = t[table];
      if (!map) throw new Error(`unexpected table ${table}`);
      return new FakeQuery(map, keys[table] ?? ((x) => {
        if (!x['id']) x['id'] = id(n++);
        return String(x['id']);
      }));
    },
  };
  t['organisations']!.set(ORG, { id: ORG, kind: 'ngo', name: 'Grassroot Soccer Zambia', logo_url: 'https://x.test/l.png', website: 'https://g.test', review_status: 'approved', charity_status: 'none', about: 'Health through football.' });
  t['organisations']!.set(PENDING_ORG, { id: PENDING_ORG, kind: 'ngo', name: 'Not yet checked', review_status: 'pending', charity_status: 'none' });
  t['org_staff']!.set(`${ORG}:${DIRECTOR}`, { org_id: ORG, user_id: DIRECTOR, role: 'director' });
  t['org_staff']!.set(`${ORG}:${COACH}`, { org_id: ORG, user_id: COACH, role: 'coach' });
  t['org_staff']!.set(`${PENDING_ORG}:${DIRECTOR}`, { org_id: PENDING_ORG, user_id: DIRECTOR, role: 'director' });
  t['platform_admins']!.set(ADMIN, { user_id: ADMIN, level: 'admin' });
  t['sports']!.set(SPORT, { id: SPORT, name: 'football' });
  return { t, svc: withRpc(client) as never };
}

const event = { name: 'Testing Day Cup', sportId: SPORT, kind: 'tournament' as const, format: 'round_robin' as const, category: 'charity' as const, area: 'Bauleni', startsOn: '2027-03-14', maxEntries: 8 };

describe('events hosted by an organisation', () => {
  it('a director creates one; the organisation becomes the host', async () => {
    const w = world();
    const { competitionId } = await createCompetitionV2(w.svc, DIRECTOR, { ...event, orgId: ORG });
    expect(w.t['competitions']!.get(competitionId)).toMatchObject({ org_id: ORG, organiser_id: DIRECTOR, host_name: 'Grassroot Soccer Zambia', host_logo_url: 'https://x.test/l.png' });
  });

  it('coaches, strangers and organisations not yet approved cannot', async () => {
    const w = world();
    await expect(createCompetitionV2(w.svc, COACH, { ...event, orgId: ORG })).rejects.toThrow(/directors and admins/);
    await expect(createCompetitionV2(w.svc, STRANGER, { ...event, orgId: ORG })).rejects.toThrow(/directors and admins/);
    await expect(createCompetitionV2(w.svc, DIRECTOR, { ...event, orgId: PENDING_ORG })).rejects.toThrow(/still checking/);
  });

  it("the organisation's directors and admins run it alongside its creator; coaches do not", async () => {
    const w = world();
    const c = { organiser_id: STRANGER, org_id: ORG };
    expect(await isEventAdmin(w.svc, c, STRANGER)).toBe(true);
    expect(await isEventAdmin(w.svc, c, DIRECTOR)).toBe(true);
    expect(await isEventAdmin(w.svc, c, COACH)).toBe(false);
    expect(await isEventAdmin(w.svc, { organiser_id: STRANGER, org_id: null }, DIRECTOR)).toBe(false);
  });
});

describe('charity verification', () => {
  const proof = { orgId: ORG, registrar: 'Registrar of Societies', registrationNumber: 'ORS/102/35/1234', documentUrl: 'https://x.test/cert.jpg' };

  it('the director sends the registration, an admin verifies it, and it is on the record', async () => {
    const w = world();
    await expect(submitCharityProof(w.svc, COACH, proof)).rejects.toThrow(/cannot do that/);
    await submitCharityProof(w.svc, DIRECTOR, proof);
    expect(w.t['organisations']!.get(ORG)).toMatchObject({ charity_status: 'submitted', charity_reg_number: 'ORS/102/35/1234' });
    await expect(reviewCharity(w.svc, STRANGER, { orgId: ORG, decision: 'verify' })).rejects.toThrow(/Admins only/);
    await reviewCharity(w.svc, ADMIN, { orgId: ORG, decision: 'verify' });
    expect(w.t['organisations']!.get(ORG)).toMatchObject({ charity_status: 'verified', charity_reviewed_by: ADMIN });
    expect([...w.t['admin_audit']!.values()][0]).toMatchObject({ action: 'charity_verified' });
  });

  it('a rejection needs a reason; an organisation not yet approved cannot apply', async () => {
    const w = world();
    await submitCharityProof(w.svc, DIRECTOR, proof);
    await expect(reviewCharity(w.svc, ADMIN, { orgId: ORG, decision: 'reject' })).rejects.toThrow(/Say why/);
    await expect(submitCharityProof(w.svc, DIRECTOR, { ...proof, orgId: PENDING_ORG })).rejects.toThrow(/still checking/);
  });
});

describe('public organisation page', () => {
  it('shows an approved organisation with its public events and totals, never private ones', async () => {
    const w = world();
    const base = { organiser_id: DIRECTOR, sport_id: SPORT, kind: 'tournament', format: 'round_robin', org_id: ORG };
    w.t['competitions']!.set(id(51), { ...base, id: id(51), name: 'Testing Day Cup', status: 'registration', starts_on: '2027-03-14', visibility: 'public', cause_name: 'Free HIV testing' });
    w.t['competitions']!.set(id(52), { ...base, id: id(52), name: 'Staff league', status: 'live', starts_on: '2027-01-10', visibility: 'private' });
    w.t['competitions']!.set(id(53), { ...base, id: id(53), name: 'World AIDS Day Cup', status: 'finished', starts_on: '2026-12-01', visibility: 'public' });
    w.t['competition_entries']!.set(id(61), { id: id(61), competition_id: id(53), team_id: id(71), status: 'approved' });
    w.t['competition_entries']!.set(id(62), { id: id(62), competition_id: id(53), team_id: id(72), status: 'approved' });
    w.t['fixtures']!.set(id(81), { id: id(81), competition_id: id(53), status: 'finished' });
    const r = await getPublicOrg(w.svc, ORG);
    expect(r.org).toMatchObject({ name: 'Grassroot Soccer Zambia', kind: 'ngo', about: 'Health through football.', charityVerified: false });
    expect(r.upcoming.map((e) => e.name)).toEqual(['Testing Day Cup']);
    expect(r.past.map((e) => e.name)).toEqual(['World AIDS Day Cup']);
    expect(r.totals).toEqual({ events: 2, teams: 2, matchesPlayed: 1 });
    expect(JSON.stringify(r)).not.toContain('Staff league');
  });

  it('is not served for an organisation Chabuka has not approved', async () => {
    const w = world();
    await expect(getPublicOrg(w.svc, PENDING_ORG)).rejects.toThrow(/not on Chabuka/);
  });

  it("an organisation's public event links to the organisation", async () => {
    const w = world();
    w.t['competitions']!.set(id(51), { id: id(51), organiser_id: DIRECTOR, sport_id: SPORT, kind: 'tournament', format: 'knockout', org_id: ORG, name: 'Cup', status: 'registration', visibility: 'public', host_name: 'Grassroot Soccer Zambia' });
    const r = await getPublicEvent(w.svc, id(51));
    expect(r.host).toMatchObject({ name: 'Grassroot Soccer Zambia', orgId: ORG });
  });
});
