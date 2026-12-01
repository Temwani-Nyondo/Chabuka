import type { SupabaseClient } from '@supabase/supabase-js';
import { leagueTable, roundName } from '@chabuka/shared';
import { ActionError } from './actions.js';

// Public event pages (Chabuka for Organisations, phase 0). Anyone with the link can follow a public tournament or league
// without signing in: the event, its cause and sponsors, fixtures, results, tables and the bracket. Only team names are
// shown, never players, contacts, entry answers or anything about children. Private events, and kinds that have their own
// pages (races, golf days, pool), are not served here.

type Row = Record<string, unknown>;
const PUBLIC_KINDS = new Set(['tournament', 'league']);
const s = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const n = (v: unknown): number | null => (typeof v === 'number' ? v : v == null ? null : Number(v));

async function loadPublic(svc: SupabaseClient, id: string): Promise<Row> {
  const { data } = await svc.from('competitions').select('*').eq('id', id).maybeSingle();
  const c = data as Row | null;
  if (!c || c['visibility'] === 'private' || !PUBLIC_KINDS.has(String(c['kind']))) throw new ActionError(404, 'This event is not public.');
  return c;
}

export async function getPublicEvent(svc: SupabaseClient, id: string) {
  const c = await loadPublic(svc, id);
  const [entryRes, fixtureRes, sponsorRes, annRes, sportRes, orgRes, venueRes] = await Promise.all([
    svc.from('competition_entries').select('team_id,status,group_label').eq('competition_id', id),
    svc.from('fixtures').select('*').eq('competition_id', id),
    svc.from('competition_sponsors').select('name,logo_url,url,tier,sort').eq('competition_id', id).order('sort'),
    svc.from('announcements').select('type,text,created_at').eq('competition_id', id).order('created_at', { ascending: false }).limit(20),
    svc.from('sports').select('name').eq('id', String(c['sport_id'])).maybeSingle(),
    svc.from('public_profiles').select('name').eq('id', String(c['organiser_id'])).maybeSingle(),
    c['venue_id'] ? svc.from('venues').select('name,area').eq('id', String(c['venue_id'])).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const entries = ((entryRes.data ?? []) as { team_id: string; status: string; group_label: string | null }[]).filter((e) => e.status === 'approved' || e.status === 'registered');
  const fixtures = (fixtureRes.data ?? []) as Row[];
  const teamIds = [...new Set([...entries.map((e) => e.team_id), ...fixtures.flatMap((f) => [f['home_team_id'], f['away_team_id']]).filter((x): x is string => typeof x === 'string')])];
  const { data: teamRows } = teamIds.length ? await svc.from('teams').select('id,name,logo_url,kit_colour').in('id', teamIds) : { data: [] };
  const teams = ((teamRows ?? []) as { id: string; name: string; logo_url: string | null; kit_colour: string | null }[]).map((t) => ({ id: t.id, name: t.name, logoUrl: t.logo_url, colour: t.kit_colour }));

  const scored = fixtures.map((f) => ({
    id: String(f['id']),
    stage: String(f['stage'] ?? 'league'),
    round: n(f['round']),
    group: s(f['group_label']),
    slot: n(f['bracket_slot']),
    homeTeamId: s(f['home_team_id']),
    awayTeamId: s(f['away_team_id']),
    homeScore: n(f['home_score']),
    awayScore: n(f['away_score']),
    winnerTeamId: s(f['winner_team_id']),
    status: String(f['status'] ?? 'scheduled'),
    startsAt: s(f['starts_at']),
    venue: s(f['venue_name']),
  }));
  const points = { win: n(c['points_win']) ?? 3, draw: n(c['points_draw']) ?? 1, loss: n(c['points_loss']) ?? 0 };
  const forTable = (list: typeof scored) =>
    list.map((f) => ({ home_team_id: f.homeTeamId ?? '', away_team_id: f.awayTeamId ?? '', home_score: f.homeScore, away_score: f.awayScore, status: f.status }));
  const tables: { label: string | null; rows: ReturnType<typeof leagueTable> }[] = [];
  if (c['format'] === 'groups_knockout') {
    const labels = [...new Set(entries.map((e) => e.group_label).filter((x): x is string => !!x))].sort();
    for (const label of labels) {
      tables.push({ label, rows: leagueTable(entries.filter((e) => e.group_label === label).map((e) => e.team_id), forTable(scored.filter((f) => f.stage === 'group' && f.group === label)) as never, points) });
    }
  } else if (c['format'] !== 'knockout') {
    tables.push({ label: null, rows: leagueTable(entries.map((e) => e.team_id), forTable(scored.filter((f) => f.stage === 'league')) as never, points) });
  }
  const ko = scored.filter((f) => f.stage === 'knockout');
  const rounds = ko.length ? Math.max(...ko.map((f) => f.round ?? 1)) : 0;
  const knockout = ko.length
    ? Array.from({ length: rounds }, (_, i) => ({
        name: roundName(i + 1, rounds),
        fixtures: ko.filter((f) => (f.round ?? 1) === i + 1).sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0)),
      }))
    : null;
  const venue = venueRes.data as { name: string; area: string | null } | null;

  return {
    event: {
      id,
      name: String(c['name']),
      kind: String(c['kind']),
      format: String(c['format']),
      category: String(c['category'] ?? 'community'),
      status: String(c['status']),
      sport: (sportRes.data as { name?: string } | null)?.name ?? null,
      startsOn: s(c['starts_on']),
      endsOn: s(c['ends_on']),
      area: s(c['area']),
      location: s(c['location']),
      venue: venue?.name ?? null,
      description: s(c['description']),
      bannerUrl: s(c['banner_url']),
      entryFeeNote: s(c['entry_fee_note']),
      maxEntries: n(c['max_entries']),
      registrationClosesAt: s(c['registration_closes_at']),
    },
    host: {
      name: s(c['host_name']) ?? (orgRes.data as { name?: string | null } | null)?.name ?? null,
      logoUrl: s(c['host_logo_url']),
      website: s(c['host_website']),
    },
    cause: s(c['cause_name']) || s(c['cause_description'])
      ? { name: s(c['cause_name']), description: s(c['cause_description']), url: s(c['cause_url']), fundraisingNote: s(c['fundraising_note']) }
      : null,
    sponsors: ((sponsorRes.data ?? []) as { name: string; logo_url: string | null; url: string | null; tier: string }[]).map((x) => ({ name: x.name, logoUrl: x.logo_url ?? null, url: x.url ?? null, tier: x.tier })),
    updates: ((annRes.data ?? []) as { type: string; text: string; created_at: string }[]).map((a) => ({ type: a.type, text: a.text, at: a.created_at })),
    teams,
    fixtures: scored.filter((f) => f.stage !== 'knockout'),
    tables,
    knockout,
  };
}

// --- link previews ----------------------------------------------------------------------------------------------------
// WhatsApp, Facebook and others read the page's meta tags without running JavaScript, so /e/:id is served by the API:
// the web app's own index.html with this event's title, description and image put into the head.

const APP_URL = () => (process.env['APP_URL'] ?? 'https://chabuka.waitapp.online').replace(/\/$/, '');
let indexCache: { html: string; at: number } | null = null;

async function appIndexHtml(fetcher: typeof fetch = fetch): Promise<string> {
  if (indexCache && Date.now() - indexCache.at < 5 * 60_000) return indexCache.html;
  const res = await fetcher(`${APP_URL()}/index.html`, { headers: { 'cache-control': 'no-cache' } });
  if (!res.ok) throw new Error(`index.html ${res.status}`);
  const html = await res.text();
  indexCache = { html, at: Date.now() };
  return html;
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function withEventMeta(html: string, meta: { title: string; description: string; image: string | null; url: string }): string {
  const tags = [
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Chabuka" />`,
    `<meta property="og:title" content="${esc(meta.title)}" />`,
    `<meta property="og:description" content="${esc(meta.description)}" />`,
    `<meta property="og:url" content="${esc(meta.url)}" />`,
    meta.image ? `<meta property="og:image" content="${esc(meta.image)}" />` : '',
    `<meta name="twitter:card" content="${meta.image ? 'summary_large_image' : 'summary'}" />`,
    `<meta name="description" content="${esc(meta.description)}" />`,
  ].filter(Boolean).join('\n    ');
  const titled = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(meta.title)}</title>`).replace(/<meta name="description"[^>]*>/i, '');
  return titled.replace(/<\/head>/i, `    ${tags}\n  </head>`);
}

export async function eventPageHtml(svc: SupabaseClient, id: string, fetcher: typeof fetch = fetch): Promise<string> {
  const html = await appIndexHtml(fetcher);
  try {
    const c = await loadPublic(svc, id);
    const when = s(c['starts_on']) ? new Date(`${String(c['starts_on'])}T12:00:00+02:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    const where = s(c['location']) ?? s(c['area']) ?? '';
    const cause = s(c['cause_name']);
    const lead = [when, where].filter(Boolean).join(' · ');
    const description = [cause ? `Playing for ${cause}.` : null, lead ? `${lead}.` : null, 'Fixtures, live results and standings on Chabuka.'].filter(Boolean).join(' ');
    return withEventMeta(html, { title: `${String(c['name'])} | Chabuka`, description, image: s(c['banner_url']), url: `${APP_URL()}/e/${id}` });
  } catch {
    return html;
  }
}
