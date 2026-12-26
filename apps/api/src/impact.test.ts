import { describe, expect, it } from 'vitest';
import { FakeQuery, withRpc } from './testing.js';
import type { Row } from './testing.js';
import { draftMatchReport, eventImpact, orgImpact, recordView, setImpactMetrics } from './impact.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const COMP = id(1);
const PRIV = id(2);
const ORG = id(3);
const ORGANISER = id(10);
const STRANGER = id(11);
const A = id(31);
const B = id(32);
const FX = id(51);

function world() {
  const names = ['competitions', 'competition_entries', 'fixtures', 'competition_sponsors', 'competition_tickets', 'competition_donations', 'competition_page_views', 'teams', 'organisations', 'org_staff'];
  const t: Record<string, Map<string, Row>> = Object.fromEntries(names.map((n) => [n, new Map<string, Row>()]));
  const keys: Record<string, (x: Row) => string> = {
    competition_page_views: (x) => `${String(x['competition_id'])}:${String(x['day'])}:${String(x['visitor'])}`,
    competition_tickets: (x) => String(x['ticket_id']),
    competition_donations: (x) => String(x['payment_id']),
    competition_entries: (x) => `${String(x['competition_id'])}:${String(x['team_id'])}`,
  };
  const client = { from: (table: string) => new FakeQuery(t[table]!, keys[table] ?? ((x) => String(x['id']))) };
  const base = { organiser_id: ORGANISER, org_id: ORG, kind: 'tournament', format: 'knockout', starts_on: '2027-03-14', host_name: 'Grassroot Soccer Zambia', cause_name: 'Free HIV testing' };
  t['competitions']!.set(COMP, { ...base, id: COMP, name: 'Testing Day Cup', status: 'finished', visibility: 'public', impact_metrics: [{ label: 'People tested', value: 180 }], spectator_checkout_url: 'https://w.test/s', donation_checkout_url: 'https://w.test/d', donation_currency: 'ZMW', fundraising_goal: 1000 });
  t['competitions']!.set(PRIV, { ...base, id: PRIV, name: 'Staff cup', status: 'live', visibility: 'private', impact_metrics: [] });
  t['organisations']!.set(ORG, { id: ORG, name: 'Grassroot Soccer Zambia', review_status: 'approved' });
  t['teams']!.set(A, { id: A, name: 'Kalingalinga Stars' });
  t['teams']!.set(B, { id: B, name: 'Bauleni United' });
  for (const tm of [A, B]) t['competition_entries']!.set(`${COMP}:${tm}`, { competition_id: COMP, team_id: tm, status: 'approved' });
  t['fixtures']!.set(FX, { id: FX, competition_id: COMP, home_team_id: A, away_team_id: B, home_score: 3, away_score: 1, status: 'finished', stage: 'knockout', round: 1, winner_team_id: A, venue_name: 'Bauleni grounds' });
  t['competition_tickets']!.set('t1', { ticket_id: 't1', competition_id: COMP, status: 'used', tier_name: 'Day pass', buyer_email: 'fan@x.test' });
  t['competition_tickets']!.set('t2', { ticket_id: 't2', competition_id: COMP, status: 'issued', tier_name: 'Day pass', buyer_email: 'fan2@x.test' });
  t['competition_donations']!.set('p1', { payment_id: 'p1', competition_id: COMP, amount: 400, currency: 'ZMW', refunded: false, team_id: null });
  t['competition_sponsors']!.set(id(61), { id: id(61), competition_id: COMP, name: 'Zanaco', tier: 'title', sort: 0 });
  return { t, svc: withRpc(client) as never };
}

describe('impact report', () => {
  it('adds up what the event achieved, from counts only', async () => {
    const w = world();
    await recordView(w.svc, COMP, { ip: '1.1.1.1', agent: 'phone' }, { now: new Date('2027-03-14T10:00:00Z') });
    await recordView(w.svc, COMP, { ip: '1.1.1.1', agent: 'phone' }, { now: new Date('2027-03-14T18:00:00Z') });
    await recordView(w.svc, COMP, { ip: '2.2.2.2', agent: 'phone' }, { now: new Date('2027-03-14T10:00:00Z') });
    const r = await eventImpact(w.svc, COMP, null);
    expect(r.numbers).toMatchObject({
      teams: 2,
      matchesPlayed: 1,
      goals: 4,
      champion: 'Kalingalinga Stars',
      spectators: { sold: 2, atTheGate: 1 },
      raised: { amount: 400, currency: 'ZMW', gifts: 1, goal: 1000 },
      pageVisitors: 2,
      metrics: [{ label: 'People tested', value: 180 }],
    });
    expect(r.numbers.sponsors).toEqual([{ name: 'Zanaco', tier: 'title', logoUrl: null }]);
    const text = JSON.stringify(r);
    expect(text).not.toContain('fan@x.test');
    expect(text).not.toContain('1.1.1.1');
  });

  it('a private event has no public report, but its organiser can see it', async () => {
    const w = world();
    await expect(eventImpact(w.svc, PRIV, null)).rejects.toThrow(/not public/);
    await expect(eventImpact(w.svc, PRIV, STRANGER)).rejects.toThrow(/not public/);
    await expect(eventImpact(w.svc, PRIV, ORGANISER)).resolves.toBeTruthy();
  });

  it("totals an organisation's public events", async () => {
    const w = world();
    const r = await orgImpact(w.svc, ORG);
    expect(r).toMatchObject({ events: 1, teams: 2, matchesPlayed: 1, spectators: 1, raised: [{ currency: 'ZMW', amount: 400 }], metrics: [{ label: 'People tested', value: 180 }] });
  });

  it('only the organiser records impact numbers', async () => {
    const w = world();
    await expect(setImpactMetrics(w.svc, STRANGER, { competitionId: COMP, metrics: [] })).rejects.toThrow(/organiser/);
    await setImpactMetrics(w.svc, ORGANISER, { competitionId: COMP, metrics: [{ label: 'Condoms handed out', value: 900 }] });
    expect(w.t['competitions']!.get(COMP)!['impact_metrics']).toEqual([{ label: 'Condoms handed out', value: 900 }]);
  });
});

describe('match write-ups', () => {
  it('Gaffer drafts from the result alone; strangers cannot ask', async () => {
    const w = world();
    let prompt = '';
    const chat = (async (p: { messages: { content: unknown }[] }) => {
      prompt = String(p.messages[1]!.content);
      return { provider: 'test', content: ' Kalingalinga Stars beat Bauleni United 3-1. ', toolCalls: [] };
    }) as never;
    const r = await draftMatchReport(w.svc, ORGANISER, { fixtureId: FX }, { chat });
    expect(r.draft).toBe('Kalingalinga Stars beat Bauleni United 3-1.');
    expect(prompt).toContain('Kalingalinga Stars 3, Bauleni United 1');
    expect(prompt).toContain('Free HIV testing');
    await expect(draftMatchReport(w.svc, STRANGER, { fixtureId: FX }, { chat })).rejects.toThrow(/organiser/);
  });
});
