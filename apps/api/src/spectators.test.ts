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
      return { eventId: 'ev-spect', checkoutUrl: 'https://waitapp.online/checkout/event/ev-spect/', currency: 'ZMW', status: 'pending_review' };
    },
  };
});
const sp = await import('./spectators.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const COMP = id(1);
const RACE = id(2);
const ORGANISER = id(10);
const STRANGER = id(11);

function world() {
  const names = ['competitions', 'competition_tickets', 'org_staff', 'seasons'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const keys: Record<string, (x: Row) => string> = { competition_tickets: (x) => String(x['ticket_id']), org_staff: (x) => `${String(x['org_id'])}:${String(x['user_id'])}` };
  const client = { from: (table: string) => new FakeQuery(t[table]!, keys[table] ?? ((x) => String(x['id']))) };
  t['competitions']!.set(COMP, { id: COMP, name: 'Testing Day Cup', kind: 'tournament', status: 'registration', organiser_id: ORGANISER, season_id: null, org_id: null, starts_on: '2027-03-14', area: 'Bauleni', location: 'Bauleni grounds', category: 'charity', visibility: 'public', banner_url: null, spectator_sale_id: null });
  t['competitions']!.set(RACE, { id: RACE, name: 'Fun run', kind: 'race', status: 'registration', organiser_id: ORGANISER, season_id: null });
  return { t, svc: withRpc(client) as never };
}

const tiers = [{ name: 'Day pass', price: 20 }, { name: 'Community (free)', price: 0, capacity: 200 }];

describe('spectator tickets', () => {
  it('the organiser opens them: a separate WaitApp event, listed under Charity & Community for a public charity event', async () => {
    const w = world();
    sales.length = 0;
    const r = await sp.openSpectatorTickets(w.svc, ORGANISER, { competitionId: COMP, tiers }, { now: new Date('2027-01-01T08:00:00Z') });
    expect(r).toMatchObject({ eventId: 'ev-spect', currency: 'ZMW' });
    const sale = sales[0] as Record<string, unknown>;
    expect(sale).toMatchObject({ kind: 'spectator', listed: true, category: 'charity_community', subcategory: 'fundraiser', tiers });
    expect(sale['id']).not.toBe(COMP);
    const row = w.t['competitions']!.get(COMP)!;
    expect(row).toMatchObject({ spectator_event_id: 'ev-spect', spectator_currency: 'ZMW' });
    // Opening again keeps the same WaitApp event (same id sent).
    await sp.openSpectatorTickets(w.svc, ORGANISER, { competitionId: COMP, tiers }, { now: new Date('2027-01-01T08:00:00Z') });
    expect((sales[1] as Record<string, unknown>)['id']).toBe(sale['id']);
  });

  it('strangers cannot, races cannot, and a private event is not listed', async () => {
    const w = world();
    sales.length = 0;
    await expect(sp.openSpectatorTickets(w.svc, STRANGER, { competitionId: COMP, tiers })).rejects.toThrow(/organiser/);
    await expect(sp.openSpectatorTickets(w.svc, ORGANISER, { competitionId: RACE, tiers })).rejects.toThrow(/tournaments and leagues/);
    w.t['competitions']!.get(COMP)!['visibility'] = 'private';
    w.t['competitions']!.get(COMP)!['category'] = 'community';
    await sp.openSpectatorTickets(w.svc, ORGANISER, { competitionId: COMP, tiers });
    expect(sales[0]).toMatchObject({ listed: false, category: 'sports' });
  });

  it('records sales, counts the crowd at the gate and refunds, without buyer details in the summary', async () => {
    const w = world();
    w.t['competitions']!.get(COMP)!['spectator_event_id'] = 'ev-spect';
    expect(await sp.spectatorEventFor(w.svc, 'ev-spect')).toBe(COMP);
    expect(await sp.spectatorEventFor(w.svc, 'ev-other')).toBeNull();
    await sp.recordSpectatorTickets(w.svc, COMP, { paymentId: 'p1', ticketIds: ['t1', 't2', 't3'], tierName: 'Day pass', buyerEmail: 'Fan@Example.com' });
    await sp.recordSpectatorTickets(w.svc, COMP, { paymentId: 'p1', ticketIds: ['t1'], tierName: 'Day pass', buyerEmail: 'fan@example.com' });
    expect(w.t['competition_tickets']!.size).toBe(3);
    expect(w.t['competition_tickets']!.get('t1')).toMatchObject({ buyer_email: 'fan@example.com' });
    await sp.spectatorTicketsStatus(w.svc, COMP, ['t1', 't2'], 'used');
    await sp.spectatorTicketsStatus(w.svc, COMP, ['t3'], 'refunded');
    const s = await sp.spectatorSummary(w.svc, COMP);
    expect(s).toMatchObject({ sold: 2, checkedIn: 2, refunded: 1, byTier: [{ name: 'Day pass', count: 2 }] });
    expect(JSON.stringify(s)).not.toContain('example.com');
  });
});
