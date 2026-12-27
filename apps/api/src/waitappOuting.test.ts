import { beforeAll, describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { activityRules, createTicketing, encryptToken, ticketingInputSchema, waitappCalendar } from './waitapp.js';

// A ticketed run or ride: the details buyers need go to WaitApp, and a run with no limit stays without one.

const MATCH = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

beforeAll(() => {
  process.env.WAITAPP_PARTNER_SECRET = 'test-secret-of-some-length';
  process.env.WAITAPP_TOKEN_KEY = Buffer.alloc(32, 7).toString('base64');
});

function fake(sport: string, capacity: number | null = null) {
  const rows: Record<string, unknown> = {
    matches: {
      id: MATCH,
      organiser_id: USER,
      title: 'Saturday outing',
      starts_at: '2027-02-06T06:00:00+02:00',
      capacity,
      kind: 'players',
      status: 'open',
      sport_id: 's1',
      venue_id: null,
      venue_name: 'Leopards Hill gate',
      area: 'Lusaka',
      lat: null,
      lng: null,
      notes: null,
    },
    sports: { name: sport },
    waitapp_links: { token_enc: encryptToken('cbk_token') },
  };
  const service = {
    from(table: string) {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        upsert: () => Promise.resolve({ error: null }),
        maybeSingle: () => Promise.resolve({ data: rows[table] ?? null, error: null }),
      };
      return builder;
    },
  };
  return service as unknown as SupabaseClient;
}

function waitapp() {
  const sent: Record<string, unknown>[] = [];
  const fetch = (async (_url: string, init?: { body?: string }) => {
    sent.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
    return new Response(JSON.stringify({ eventId: 'ev', status: 'published', checkoutUrl: 'https://x.test', currency: 'ZMW' }), { status: 201 });
  }) as unknown as typeof globalThis.fetch;
  return { sent, fetch };
}

const tiers = [{ name: 'General', price: 50 }];
const now = new Date('2027-01-01T00:00:00Z');

describe('selling places on an outing', () => {
  it('refuses a ride that says nothing about what buyers should know', async () => {
    const w = waitapp();
    await expect(createTicketing(fake('cycling'), USER, { matchId: MATCH, tiers }, { fetch: w.fetch, now })).rejects.toMatchObject({ status: 400 });
    expect(w.sent).toHaveLength(0);
  });

  it('passes the details on, and sends no limit for a run without one', async () => {
    const w = waitapp();
    const input = ticketingInputSchema.parse({ matchId: MATCH, tiers, activity: { type: 'wellness', requirements: { waiver: false } } });
    await createTicketing(fake('running'), USER, input, { fetch: w.fetch, now });
    expect(w.sent[0]).toMatchObject({ activity: { type: 'wellness', requirements: { waiver: false } } });
    expect(w.sent[0]).not.toHaveProperty('capacity');
  });

  it('lists a public game on WaitApp unless switched off', async () => {
    const w = waitapp();
    await createTicketing(fake('football', 14), USER, { matchId: MATCH, tiers }, { fetch: w.fetch, now });
    expect(w.sent[0]).toMatchObject({ listed: false, category: 'sports' }); // no visibility on the row: not public
  });

  it('asks nothing extra of a ticketed match', async () => {
    const w = waitapp();
    await createTicketing(fake('football', 14), USER, { matchId: MATCH, tiers }, { fetch: w.fetch, now });
    expect(w.sent[0]).toMatchObject({ capacity: 14 });
    expect(w.sent[0]).not.toHaveProperty('activity');
  });

  it('keeps WaitApp\'s form rules for a while instead of asking every time', async () => {
    let calls = 0;
    const fetch = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ types: [] }), { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    await activityRules({ fetch, now });
    await activityRules({ fetch, now });
    expect(calls).toBe(1);
  });
});

describe("WaitApp's events on Chabuka", () => {
  const event = { id: 'e1', title: 'Trail run', startsAt: '2027-02-01T06:00:00Z', url: 'https://waitapp.online/checkout/event/e1/' };
  const answering = (events: unknown[], status = 200) => (async () => new Response(JSON.stringify({ events }), { status })) as unknown as typeof globalThis.fetch;

  it('keeps the answer for five minutes, drops what has started, and survives WaitApp being away', async () => {
    const t = (min: number) => new Date(Date.parse('2027-01-01T00:00:00Z') + min * 60_000);
    const first = await waitappCalendar({ fetch: answering([event, { ...event, id: 'bad', url: 'https://elsewhere.test/x' }]), now: t(0) });
    expect(first.map((e) => e.id)).toEqual(['e1']);
    expect(await waitappCalendar({ fetch: answering([]), now: t(3) })).toHaveLength(1);
    expect(await waitappCalendar({ fetch: answering([], 500), now: t(6) })).toHaveLength(1);
    // Cancelled on WaitApp: gone at the next ask.
    expect(await waitappCalendar({ fetch: answering([]), now: t(8) })).toEqual([]);
  });
});
