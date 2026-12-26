import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError } from './actions.js';
import { isEventAdmin } from './competitions.js';
import { fundraisingSummary } from './donations.js';
import { chatOnce } from './model.js';
import { spectatorSummary } from './spectators.js';

// Reach and impact (Chabuka for Organisations, phase 5): what an event achieved, in one shareable report for funders,
// donors and sponsors. Built only from counts: teams, matches, goals, the crowd, money raised for the cause, page
// visitors, and the organiser's own impact numbers. Never people's names or contacts.

type Deps = { now?: Date };

// --- page visitors ---------------------------------------------------------------------------------------------------
/** One visitor per day per event, kept as a salted one-way hash of address and browser: a count, never an identity. */
export async function recordView(svc: SupabaseClient, competitionId: string, who: { ip: string; agent: string }, deps: Deps = {}) {
  const day = (deps.now ?? new Date()).toISOString().slice(0, 10);
  const salt = process.env['VIEW_HASH_SALT'] ?? process.env['SUPABASE_URL'] ?? 'chabuka';
  const visitor = crypto.createHash('sha256').update(`${salt}|${day}|${who.ip}|${who.agent}`).digest('hex').slice(0, 24);
  await svc.from('competition_page_views').upsert({ competition_id: competitionId, day, visitor }, { onConflict: 'competition_id,day,visitor', ignoreDuplicates: true });
}

async function visitors(svc: SupabaseClient, competitionIds: string[]): Promise<number> {
  if (!competitionIds.length) return 0;
  const { data } = await svc.from('competition_page_views').select('competition_id').in('competition_id', competitionIds);
  return ((data ?? []) as unknown[]).length;
}

// --- the organiser's own impact numbers ------------------------------------------------------------------------------
const metricSchema = z.object({ label: z.string().trim().min(1, 'Name what you counted.').max(60), value: z.number().min(0).max(1e9) });

export async function setImpactMetrics(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ competitionId: z.string().uuid(), metrics: z.array(metricSchema).max(8, 'Up to eight numbers.') }).parse(raw);
  const { data } = await svc.from('competitions').select('organiser_id,org_id,league_id').eq('id', input.competitionId).maybeSingle();
  if (!data) throw new ActionError(404, 'Competition not found.');
  if (!(await isEventAdmin(svc, data as { organiser_id: string; org_id: string | null }, userId))) throw new ActionError(403, 'Only the organiser can do that.');
  await svc.from('competitions').update({ impact_metrics: input.metrics }).eq('id', input.competitionId);
  return { saved: input.metrics.length };
}

// --- the report --------------------------------------------------------------------------------------------------------
type Fx = { home_team_id: string | null; away_team_id: string | null; home_score: number | null; away_score: number | null; status: string; stage: string | null; round: number | null; winner_team_id: string | null };

async function eventNumbers(svc: SupabaseClient, c: Record<string, unknown>) {
  const id = String(c['id']);
  const [{ data: entries }, { data: fixtures }, { data: sponsors }] = await Promise.all([
    svc.from('competition_entries').select('team_id,status').eq('competition_id', id),
    svc.from('fixtures').select('home_team_id,away_team_id,home_score,away_score,status,stage,round,winner_team_id').eq('competition_id', id),
    svc.from('competition_sponsors').select('name,tier,logo_url,sort').eq('competition_id', id).order('sort'),
  ]);
  const teamIds = ((entries ?? []) as { team_id: string; status: string }[]).filter((e) => e.status === 'approved' || e.status === 'registered').map((e) => e.team_id);
  const played = ((fixtures ?? []) as Fx[]).filter((f) => f.status === 'finished');
  const goals = played.reduce((n, f) => n + (f.home_score ?? 0) + (f.away_score ?? 0), 0);
  // The winner: the final's winner in a knockout, the top of the table once a league is finished.
  let championId: string | null = null;
  const ko = played.filter((f) => f.stage === 'knockout');
  if (ko.length) {
    const last = Math.max(...ko.map((f) => f.round ?? 1));
    const final = ko.filter((f) => (f.round ?? 1) === last);
    if (final.length === 1) championId = final[0]!.winner_team_id ?? (final[0]!.home_score! > final[0]!.away_score! ? final[0]!.home_team_id : final[0]!.away_score! > final[0]!.home_score! ? final[0]!.away_team_id : null);
  } else if (c['status'] === 'finished' && played.length) {
    const pts = new Map<string, number>();
    for (const f of played) {
      if (!f.home_team_id || !f.away_team_id) continue;
      const h = f.home_score ?? 0;
      const a = f.away_score ?? 0;
      pts.set(f.home_team_id, (pts.get(f.home_team_id) ?? 0) + (h > a ? 3 : h === a ? 1 : 0));
      pts.set(f.away_team_id, (pts.get(f.away_team_id) ?? 0) + (a > h ? 3 : h === a ? 1 : 0));
    }
    championId = [...pts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
  }
  const { data: champ } = championId ? await svc.from('teams').select('name').eq('id', championId).maybeSingle() : { data: null };
  const [crowd, money, views] = await Promise.all([spectatorSummary(svc, id), fundraisingSummary(svc, id), visitors(svc, [id])]);
  return {
    teams: teamIds.length,
    matchesPlayed: played.length,
    goals,
    champion: (champ as { name?: string } | null)?.name ?? null,
    spectators: crowd.open ? { sold: crowd.sold, atTheGate: crowd.checkedIn } : null,
    raised: money ? { amount: money.raised, currency: money.currency, gifts: money.gifts, goal: money.goal } : null,
    sponsors: ((sponsors ?? []) as { name: string; tier: string; logo_url: string | null }[]).map((x) => ({ name: x.name, tier: x.tier, logoUrl: x.logo_url ?? null })),
    pageVisitors: views,
    metrics: (Array.isArray(c['impact_metrics']) ? c['impact_metrics'] : []) as { label: string; value: number }[],
  };
}

/** One event's impact report. Public for a public event; for a private one, only its organisers. */
export async function eventImpact(svc: SupabaseClient, competitionId: string, userId: string | null) {
  const { data } = await svc.from('competitions').select('*').eq('id', competitionId).maybeSingle();
  const c = data as Record<string, unknown> | null;
  if (!c) throw new ActionError(404, 'Event not found.');
  if (c['visibility'] === 'private' && !(userId && (await isEventAdmin(svc, c as { organiser_id: string; org_id: string | null }, userId)))) {
    throw new ActionError(404, 'This event is not public.');
  }
  return {
    event: {
      id: competitionId,
      name: String(c['name']),
      status: String(c['status']),
      startsOn: (c['starts_on'] as string | null) ?? null,
      endsOn: (c['ends_on'] as string | null) ?? null,
      area: (c['area'] as string | null) ?? null,
      hostName: (c['host_name'] as string | null) ?? null,
      hostLogoUrl: (c['host_logo_url'] as string | null) ?? null,
      causeName: (c['cause_name'] as string | null) ?? null,
      causeDescription: (c['cause_description'] as string | null) ?? null,
      bannerUrl: (c['banner_url'] as string | null) ?? null,
    },
    numbers: await eventNumbers(svc, c),
  };
}

/** An organisation's totals across its public events. Money is summed per currency. */
export async function orgImpact(svc: SupabaseClient, orgId: string) {
  const { data: o } = await svc.from('organisations').select('id,name,review_status').eq('id', orgId).maybeSingle();
  if ((o as { review_status?: string } | null)?.review_status !== 'approved') throw new ActionError(404, 'This organisation is not on Chabuka.');
  const { data } = await svc.from('competitions').select('*').eq('org_id', orgId);
  const events = ((data ?? []) as Record<string, unknown>[]).filter((c) => c['visibility'] !== 'private' && c['status'] !== 'cancelled' && (c['kind'] === 'tournament' || c['kind'] === 'league'));
  const all = await Promise.all(events.map((c) => eventNumbers(svc, c)));
  const raised = new Map<string, number>();
  const metrics = new Map<string, number>();
  for (const n of all) {
    if (n.raised) raised.set(n.raised.currency ?? '', (raised.get(n.raised.currency ?? '') ?? 0) + n.raised.amount);
    for (const m of n.metrics) metrics.set(m.label, (metrics.get(m.label) ?? 0) + m.value);
  }
  return {
    org: { id: orgId, name: String((o as { name: string }).name) },
    events: events.length,
    teams: all.reduce((s, n) => s + n.teams, 0),
    matchesPlayed: all.reduce((s, n) => s + n.matchesPlayed, 0),
    spectators: all.reduce((s, n) => s + (n.spectators?.atTheGate ?? 0), 0),
    raised: [...raised.entries()].map(([currency, amount]) => ({ currency: currency || null, amount: Math.round(amount * 100) / 100 })),
    pageVisitors: all.reduce((s, n) => s + n.pageVisitors, 0),
    metrics: [...metrics.entries()].map(([label, value]) => ({ label, value })),
  };
}

// --- match write-ups -----------------------------------------------------------------------------------------------
/** Gaffer drafts a short report of a finished match; the organiser edits it and posts it as an update. */
export async function draftMatchReport(svc: SupabaseClient, userId: string, raw: unknown, deps: { chat?: typeof chatOnce } = {}) {
  const { fixtureId } = z.object({ fixtureId: z.string().uuid() }).parse(raw);
  const { data: f } = await svc.from('fixtures').select('*').eq('id', fixtureId).maybeSingle();
  const fx = f as (Fx & { competition_id: string; venue_name: string | null }) | null;
  if (!fx) throw new ActionError(404, 'Match not found.');
  if (fx.status !== 'finished' || fx.home_score == null || fx.away_score == null) throw new ActionError(409, 'Enter the result first.');
  const { data: comp } = await svc.from('competitions').select('id,name,organiser_id,org_id,league_id,cause_name,host_name').eq('id', fx.competition_id).maybeSingle();
  const c = comp as { id: string; name: string; organiser_id: string; org_id: string | null; cause_name: string | null; host_name: string | null } | null;
  if (!c || !(await isEventAdmin(svc, c, userId))) throw new ActionError(403, 'Only the organiser can do that.');
  const { data: teams } = await svc.from('teams').select('id,name').in('id', [fx.home_team_id, fx.away_team_id].filter((x): x is string => !!x));
  const name = new Map(((teams ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
  const home = name.get(fx.home_team_id ?? '') ?? 'Home';
  const away = name.get(fx.away_team_id ?? '') ?? 'Away';
  const facts = [
    `Event: ${c.name}${c.host_name ? `, hosted by ${c.host_name}` : ''}.`,
    c.cause_name ? `The event raises awareness or money for: ${c.cause_name}.` : null,
    `Result: ${home} ${fx.home_score}, ${away} ${fx.away_score}.`,
    fx.stage === 'knockout' ? 'This was a knockout match.' : null,
    fx.venue_name ? `Venue: ${fx.venue_name}.` : null,
  ].filter(Boolean).join(' ');
  const res = await (deps.chat ?? chatOnce)({
    messages: [
      {
        role: 'system',
        content:
          'You write short, warm match reports for community sport in Zambia. 60 to 90 words, plain British English, no emojis, no hashtags, no headline. Use only the facts given: never invent scorers, minutes, crowd size or quotes. If there is a cause, end with one sentence that links the day to it.',
      },
      { role: 'user', content: facts },
    ],
  });
  const text = (res.content ?? '').trim();
  if (!text) throw new ActionError(502, 'Gaffer could not write it just now. Try again.');
  return { draft: text.slice(0, 1200) };
}
