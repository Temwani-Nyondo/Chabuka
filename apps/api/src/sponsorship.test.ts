import { describe, expect, it, vi } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';

vi.mock('./actions.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./actions.js')>();
  return { ...real, notifyUsers: async () => undefined };
});
const sales: unknown[] = [];
vi.mock('./billing.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./billing.js')>();
  return {
    ...real,
    putOnSale: async (_svc: unknown, _user: string, body: { tiers: { name: string }[] }) => {
      sales.push(body);
      return { eventId: 'ev-spons', checkoutUrl: 'https://waitapp.online/checkout/event/ev-spons/', currency: 'ZMW', status: 'pending_review', tiers: body.tiers.map((t, i) => ({ id: `tier${i}`, name: t.name })) };
    },
  };
});
const sp = await import('./sponsorship.js');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const COMP = id(1);
const ORGANISER = id(10);
const STRANGER = id(11);

function world() {
  const names = ['competitions', 'competition_sponsor_packages', 'competition_sponsor_orders', 'competition_sponsors', 'org_staff', 'seasons', 'waitapp_sale_status'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const client = { from: (table: string) => new FakeQuery(t[table]!, (x) => String(x['id'])) };
  t['competitions']!.set(COMP, { id: COMP, name: 'Testing Day Cup', kind: 'tournament', status: 'registration', organiser_id: ORGANISER, season_id: null, org_id: null, starts_on: '2027-03-14', visibility: 'public', sponsor_sale_id: null, sponsor_checkout_url: null, sponsor_event_id: null });
  return { t, svc: withRpc(client) as never };
}

const company = { company: 'Zanaco', logoUrl: 'https://x.test/z.png', website: 'https://zanaco.test', contactName: 'Mwila Phiri', contactEmail: 'Mwila@Zanaco.test' };

async function onSale() {
  const w = world();
  const { packageId: title } = await sp.savePackage(w.svc, ORGANISER, { competitionId: COMP, tier: 'title', name: 'Title sponsor', price: 15000, benefits: 'Name in the title', slots: 1 });
  const { packageId: gold } = await sp.savePackage(w.svc, ORGANISER, { competitionId: COMP, tier: 'gold', name: 'Gold', price: 5000, slots: 3 });
  await sp.openSponsorSales(w.svc, ORGANISER, { competitionId: COMP });
  return { ...w, title, gold };
}

describe('sponsorship', () => {
  it('only the organiser sets packages and puts them on sale, one WaitApp ticket type per package', async () => {
    const w = world();
    await expect(sp.savePackage(w.svc, STRANGER, { competitionId: COMP, tier: 'gold', name: 'Gold', price: 5000 })).rejects.toThrow(/organiser/);
    sales.length = 0;
    const s = await onSale();
    expect(sales[0]).toMatchObject({ kind: 'sponsor', listed: false, tiers: [{ name: 'Title sponsor', price: 15000, capacity: 1 }, { name: 'Gold', price: 5000, capacity: 3 }] });
    expect(s.t['competition_sponsor_packages']!.get(s.title)).toMatchObject({ waitapp_tier_id: 'tier0' });
    const pub = await sp.publicPackages(s.svc, COMP, s.t['competitions']!.get(COMP));
    expect(pub?.packages.map((p) => [p.name, p.left])).toEqual([['Title sponsor', 1], ['Gold', 3]]);
  });

  it('a company orders without signing in, pays on WaitApp, and its logo goes up in the tier it bought', async () => {
    const s = await onSale();
    const { orderId, payUrl } = await sp.requestSponsorship(s.svc, { competitionId: COMP, packageId: s.title, ...company });
    expect(payUrl).toContain(encodeURIComponent(sp.sponsorRef(orderId)));
    expect(payUrl).toContain('tier=tier0');
    await expect(sp.confirmSponsorFromTicket(s.svc, { eventId: 'ev-other', paymentId: 'p1', ref: sp.sponsorRef(orderId) })).rejects.toThrow(/another event/);
    await sp.confirmSponsorFromTicket(s.svc, { eventId: 'ev-spons', paymentId: 'p1', ref: sp.sponsorRef(orderId), amount: 15000, currency: 'ZMW' });
    await sp.confirmSponsorFromTicket(s.svc, { eventId: 'ev-spons', paymentId: 'p1', ref: sp.sponsorRef(orderId) });
    const logos = [...s.t['competition_sponsors']!.values()];
    expect(logos).toHaveLength(1);
    expect(logos[0]).toMatchObject({ name: 'Zanaco', tier: 'title', logo_url: 'https://x.test/z.png' });
    // The title slot is now taken.
    await expect(sp.requestSponsorship(s.svc, { competitionId: COMP, packageId: s.title, ...company, company: 'Airtel' })).rejects.toThrow(/taken/);
    // A refund takes the logo down.
    await sp.sponsorTicketsRefunded(s.svc, COMP, ['p1']);
    expect(s.t['competition_sponsors']!.size).toBe(0);
  });

  it('the organiser confirms a bank transfer; the summary shows contacts to the organiser only', async () => {
    const s = await onSale();
    const { orderId } = await sp.requestSponsorship(s.svc, { competitionId: COMP, packageId: s.gold, ...company });
    await expect(sp.decideOrder(s.svc, STRANGER, { competitionId: COMP, orderId, decision: 'paid' })).rejects.toThrow(/organiser/);
    await sp.decideOrder(s.svc, ORGANISER, { competitionId: COMP, orderId, decision: 'paid', amount: 5000 });
    const v = await sp.sponsorshipView(s.svc, ORGANISER, COMP);
    expect(v.orders[0]).toMatchObject({ company: 'Zanaco', contactEmail: 'mwila@zanaco.test', status: 'paid', paidVia: 'offline' });
    expect(v.raised).toBe(5000);
    expect(v.packages.find((p) => p.id === s.gold)).toMatchObject({ sold: 1 });
    await expect(sp.sponsorshipView(s.svc, STRANGER, COMP)).rejects.toThrow(/organiser/);
    const pub = await sp.publicPackages(s.svc, COMP, s.t['competitions']!.get(COMP));
    expect(JSON.stringify(pub)).not.toContain('zanaco.test');
  });

  it('private or finished events take no sponsors', async () => {
    const s = await onSale();
    s.t['competitions']!.get(COMP)!['visibility'] = 'private';
    await expect(sp.requestSponsorship(s.svc, { competitionId: COMP, packageId: s.gold, ...company })).rejects.toThrow(/not taking sponsors/);
  });
});
