import { describe, expect, it, vi } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

const sales: unknown[] = [];
vi.mock('./billing.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./billing.js')>();
  return {
    ...real,
    putOnSale: async (_svc: unknown, _user: string, body: unknown) => {
      sales.push(body);
      return { eventId: 'ev-give', checkoutUrl: 'https://waitapp.online/checkout/event/ev-give/', currency: 'ZMW', status: 'published' };
    },
  };
});
const d = await import('./donations.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const COMP = id(1);
const ORG = id(2);
const ORGANISER = id(10);
const STRANGER = id(11);
const TEAM_A = id(31);
const TEAM_B = id(32);
const OUTSIDER = id(33);

function world(charity = 'verified') {
  const names = ['competitions', 'competition_donations', 'competition_entries', 'organisations', 'org_staff', 'teams', 'seasons', 'waitapp_sale_status'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const keys: Record<string, (x: Row) => string> = {
    competition_donations: (x) => String(x['payment_id']),
    competition_entries: (x) => `${String(x['competition_id'])}:${String(x['team_id'])}`,
    org_staff: (x) => `${String(x['org_id'])}:${String(x['user_id'])}`,
  };
  const client = { from: (table: string) => new FakeQuery(t[table]!, keys[table] ?? ((x) => String(x['id']))) };
  t['competitions']!.set(COMP, { id: COMP, name: 'Testing Day Cup', kind: 'tournament', status: 'registration', organiser_id: ORGANISER, season_id: null, org_id: ORG, starts_on: '2027-03-14', visibility: 'public', cause_name: 'Free HIV testing', donation_sale_id: null });
  t['organisations']!.set(ORG, { id: ORG, charity_status: charity });
  t['competition_entries']!.set(`${COMP}:${TEAM_A}`, { competition_id: COMP, team_id: TEAM_A, status: 'approved' });
  t['competition_entries']!.set(`${COMP}:${TEAM_B}`, { competition_id: COMP, team_id: TEAM_B, status: 'approved' });
  t['teams']!.set(TEAM_A, { id: TEAM_A, name: 'Kalingalinga Stars' });
  t['teams']!.set(TEAM_B, { id: TEAM_B, name: 'Bauleni United' });
  return { t, svc: withRpc(client) as never };
}

describe('donations', () => {
  it('a verified charity opens them: a giver-sets-the-amount WaitApp event, listed as a fundraiser', async () => {
    const w = world();
    sales.length = 0;
    await d.openDonations(w.svc, ORGANISER, { competitionId: COMP, goal: 50000, min: 10, suggested: [100, 5, 50, 100] });
    expect(sales[0]).toMatchObject({
      kind: 'donation',
      title: 'Free HIV testing: Testing Day Cup',
      category: 'charity_community',
      subcategory: 'fundraiser',
      tiers: [{ name: 'Donation', price: 10, donation: { min: 10, suggested: [50, 100] } }],
    });
    expect(w.t['competitions']!.get(COMP)).toMatchObject({ donation_event_id: 'ev-give', fundraising_goal: 50000, donation_currency: 'ZMW' });
  });

  it('not for unverified charities, events without an organisation, or strangers', async () => {
    await expect(d.openDonations(world('submitted').svc, ORGANISER, { competitionId: COMP })).rejects.toThrow(/verified your charity/);
    const w = world();
    w.t['competitions']!.get(COMP)!['org_id'] = null;
    await expect(d.openDonations(w.svc, ORGANISER, { competitionId: COMP })).rejects.toThrow(/registered charity/);
    await expect(d.openDonations(world().svc, STRANGER, { competitionId: COMP })).rejects.toThrow(/organiser/);
  });

  it('adds gifts up toward the goal, credits teams from their links, ignores repeats and takes refunds off', async () => {
    const w = world();
    w.t['competitions']!.get(COMP)!['donation_event_id'] = 'ev-give';
    w.t['competitions']!.get(COMP)!['donation_checkout_url'] = 'https://waitapp.online/checkout/event/ev-give/';
    w.t['competitions']!.get(COMP)!['donation_currency'] = 'ZMW';
    w.t['competitions']!.get(COMP)!['fundraising_goal'] = 1000;
    expect(await d.donationEventFor(w.svc, 'ev-give')).toBe(COMP);
    await d.recordDonation(w.svc, COMP, { paymentId: 'p1', ticketIds: ['t1'], amount: 100, currency: 'ZMW', ref: d.giveRef(TEAM_A) });
    await d.recordDonation(w.svc, COMP, { paymentId: 'p1', ticketIds: ['t1'], amount: 100, currency: 'ZMW', ref: d.giveRef(TEAM_A) });
    await d.recordDonation(w.svc, COMP, { paymentId: 'p2', ticketIds: ['t2'], amount: 250, currency: 'ZMW', ref: d.giveRef(TEAM_B) });
    await d.recordDonation(w.svc, COMP, { paymentId: 'p3', ticketIds: ['t3'], amount: 40, currency: 'ZMW', ref: null });
    // A team that is not in this event gets no credit; the gift still counts.
    await d.recordDonation(w.svc, COMP, { paymentId: 'p4', ticketIds: ['t4'], amount: 10, currency: 'ZMW', ref: d.giveRef(OUTSIDER) });
    let s = await d.fundraisingSummary(w.svc, COMP);
    expect(s).toMatchObject({ raised: 400, gifts: 4, goal: 1000, currency: 'ZMW' });
    expect(s!.teams).toEqual([{ teamId: TEAM_B, name: 'Bauleni United', amount: 250 }, { teamId: TEAM_A, name: 'Kalingalinga Stars', amount: 100 }]);
    await d.donationsRefunded(w.svc, COMP, ['t2']);
    s = await d.fundraisingSummary(w.svc, COMP);
    expect(s).toMatchObject({ raised: 150, gifts: 3 });
  });

  it('team giving links carry a reference WaitApp accepts', () => {
    const link = d.teamGiveLink('https://waitapp.online/checkout/event/ev-give/', TEAM_A);
    const ref = decodeURIComponent(link.split('cref=')[1]!);
    expect(ref).toMatch(/^[a-z]+:[A-Za-z0-9-]+$/);
    expect(ref.length).toBeLessThanOrEqual(80);
  });
});
