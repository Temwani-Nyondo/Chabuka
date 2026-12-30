import { describe, expect, it, vi } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

vi.mock('./actions.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./actions.js')>();
  return { ...real, notifyUsers: async () => undefined };
});
const b = await import('./billing.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ASSOC = id(1);
const SCHOOL = id(2);
const HEAD = id(10);
const STRANGER = id(11);
const SEASON = id(20);
const COMP = id(30);
const TEAM = id(40);
const CAPTAIN = id(12);

function world() {
  const names = ['seasons', 'season_members', 'org_staff', 'competitions', 'competition_entries', 'team_members', 'waitapp_sale_status'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const keys: Record<string, (x: Row) => string> = {
    season_members: (x) => `${String(x['season_id'])}:${String(x['org_id'])}`,
    org_staff: (x) => `${String(x['org_id'])}:${String(x['user_id'])}`,
    competition_entries: (x) => `${String(x['competition_id'])}:${String(x['team_id'])}`,
    team_members: (x) => `${String(x['team_id'])}:${String(x['user_id'])}`,
  };
  const client = { from: (table: string) => new FakeQuery(t[table]!, keys[table] ?? ((x) => String(x['id']))) };
  t['seasons']!.set(SEASON, { id: SEASON, org_id: ASSOC, name: '2027', registration_fee: 500, waitapp_event_id: 'ev-season', waitapp_checkout_url: 'https://waitapp.online/checkout/event/ev-season' });
  t['season_members']!.set(`${SEASON}:${SCHOOL}`, { season_id: SEASON, org_id: SCHOOL, status: 'approved', fee_status: 'due', ticket_ids: [] });
  t['org_staff']!.set(`${SCHOOL}:${HEAD}`, { org_id: SCHOOL, user_id: HEAD, role: 'director' });
  t['competitions']!.set(COMP, { id: COMP, name: 'East U12', kind: 'league', organiser_id: id(13), season_id: SEASON, team_entry_fee: 100, waitapp_event_id: 'ev-team', waitapp_checkout_url: 'https://waitapp.online/checkout/event/ev-team', starts_on: '2027-02-01', area: 'East' });
  t['competition_entries']!.set(`${COMP}:${TEAM}`, { competition_id: COMP, team_id: TEAM, status: 'approved', fee_status: 'due', ticket_ids: [] });
  t['team_members']!.set(`${TEAM}:${CAPTAIN}`, { team_id: TEAM, user_id: CAPTAIN, role: 'captain' });
  return { t, svc: withRpc(client) as never };
}

describe('a sale still being checked', () => {
  it('gives no pay link until WaitApp says it is live, and none once cancelled', async () => {
    const w = world();
    const ask = () => b.seasonPayLink(w.svc, HEAD, { seasonId: SEASON, orgId: SCHOOL });
    w.t['waitapp_sale_status']!.set('x', { id: 'x', waitapp_event_id: 'ev-season', status: 'pending' });
    await expect(ask()).rejects.toThrow(/still checking/);
    w.t['waitapp_sale_status']!.set('x', { id: 'x', waitapp_event_id: 'ev-season', status: 'cancelled' });
    await expect(ask()).rejects.toThrow(/cancelled/);
    w.t['waitapp_sale_status']!.set('x', { id: 'x', waitapp_event_id: 'ev-season', status: 'live' });
    expect((await ask()).checkoutUrl).toBeTruthy();
  });
});

describe('season registration fees', () => {
  it("gives the school's staff a link that names the school; strangers get none", async () => {
    const w = world();
    const link = await b.seasonPayLink(w.svc, HEAD, { seasonId: SEASON, orgId: SCHOOL });
    expect(link.checkoutUrl).toContain(encodeURIComponent(`season:${SEASON}${SCHOOL}`));
    await expect(b.seasonPayLink(w.svc, STRANGER, { seasonId: SEASON, orgId: SCHOOL })).rejects.toThrow(/not found/);
  });

  it('a payment marks the school paid once; a payment for another event is refused; a refund undoes it', async () => {
    const w = world();
    const ref = `season:${SEASON}${SCHOOL}`;
    await expect(b.confirmFeeFromTicket(w.svc, { eventId: 'ev-other', paymentId: 'p1', ticketIds: ['t1'], ref })).rejects.toThrow(/another event/);
    expect(await b.confirmFeeFromTicket(w.svc, { eventId: 'ev-season', paymentId: 'p1', ticketIds: ['t1'], ref })).toEqual({ handled: true });
    expect(w.t['season_members']!.get(`${SEASON}:${SCHOOL}`)).toMatchObject({ fee_status: 'paid', paid_ref: 'p1' });
    expect(await b.confirmFeeFromTicket(w.svc, { eventId: 'ev-season', paymentId: 'p1', ticketIds: ['t1'], ref })).toEqual({ handled: true });
    expect((await b.seasonPayLink(w.svc, HEAD, { seasonId: SEASON, orgId: SCHOOL })).state).toBe('paid');
    await b.feeTicketsRefunded(w.svc, 'ev-season', ['t1']);
    expect(w.t['season_members']!.get(`${SEASON}:${SCHOOL}`)).toMatchObject({ fee_status: 'refunded' });
  });
});

describe('payment references', () => {
  it('fit what WaitApp accepts: one colon, letters, digits and dashes, at most 80 characters', () => {
    for (const ref of [b.seasonRef(SEASON, SCHOOL), b.teamRef(COMP, TEAM)]) {
      expect(ref).toMatch(/^[a-z]+:[A-Za-z0-9-]+$/);
      expect(ref.length).toBeLessThanOrEqual(80);
    }
  });
});

describe('team entry fees', () => {
  it('only a captain or owner gets the link; payment marks the entry paid', async () => {
    const w = world();
    await expect(b.teamPayLink(w.svc, STRANGER, { competitionId: COMP, teamId: TEAM })).rejects.toThrow(/captain or owner/);
    const link = await b.teamPayLink(w.svc, CAPTAIN, { competitionId: COMP, teamId: TEAM });
    expect(link.checkoutUrl).toContain(encodeURIComponent(`team:${COMP}${TEAM}`));
    await b.confirmFeeFromTicket(w.svc, { eventId: 'ev-team', paymentId: 'p9', ticketIds: ['t9'], ref: `team:${COMP}${TEAM}` });
    expect(w.t['competition_entries']!.get(`${COMP}:${TEAM}`)).toMatchObject({ fee_status: 'paid' });
    expect(await b.isFeeEvent(w.svc, 'ev-team')).toBe(true);
    expect(await b.isFeeEvent(w.svc, 'ev-nothing')).toBe(false);
  });

  it('the fee is fixed once payments are open', async () => {
    const w = world();
    await expect(b.setTeamEntryFee(w.svc, id(13), { competitionId: COMP, fee: 150 })).rejects.toThrow(/WaitApp/);
  });
});
