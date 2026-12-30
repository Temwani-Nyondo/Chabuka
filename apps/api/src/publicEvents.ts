import type { SupabaseClient } from '@supabase/supabase-js';
import { leagueTable, pointsRuleOf, roundName } from '@chabuka/shared';
import { ActionError } from './actions.js';
import { adjustmentsOf } from './competitions.js';
import { fundraisingSummary } from './donations.js';
import { publicPackages } from './sponsorship.js';

// Public event pages (Chabuka for Organisations, phase 0). Anyone with the link can follow a public tournament or league
// without signing in: the event, its cause and sponsors, fixtures, results, tables and the bracket. Only team names are
// shown, never players, contacts, entry answers or anything about children. A published race has a page too (its
// distances and sponsor packages, never its runners). Private events, golf days and pool are not served here.

type Row = Record<string, unknown>;
const PUBLIC_KINDS = new Set(['tournament', 'league', 'race']);
const s = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const n = (v: unknown): number | null => (typeof v === 'number' ? v : v == null ? null : Number(v));

async function loadPublic(svc: SupabaseClient, id: string): Promise<Row> {
  const { data } = await svc.from('competitions').select('*').eq('id', id).maybeSingle();
  const c = data as Row | null;
  // A race is private until its organiser publishes it.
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
    resultKind: s(f['result_kind']),
  }));
  const points = pointsRuleOf(c);
  const tiebreak = Array.isArray(c['tiebreak_order']) ? (c['tiebreak_order'] as string[]) : null;
  const forTable = (list: typeof scored) =>
    list.map((f) => ({ home_team_id: f.homeTeamId ?? '', away_team_id: f.awayTeamId ?? '', home_score: f.homeScore, away_score: f.awayScore, status: f.status, result_kind: f.resultKind }));
  const adjustments = await adjustmentsOf(svc, id);
  const tables: { label: string | null; rows: ReturnType<typeof leagueTable> }[] = [];
  if (c['format'] === 'groups_knockout') {
    const labels = [...new Set(entries.map((e) => e.group_label).filter((x): x is string => !!x))].sort();
    for (const label of labels) {
      tables.push({ label, rows: leagueTable(entries.filter((e) => e.group_label === label).map((e) => e.team_id), forTable(scored.filter((f) => f.stage === 'group' && f.group === label)) as never, points, tiebreak, adjustments) });
    }
  } else if (c['format'] !== 'knockout') {
    tables.push({ label: null, rows: leagueTable(entries.map((e) => e.team_id), forTable(scored.filter((f) => f.stage === 'league')) as never, points, tiebreak, adjustments) });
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
  const isRace = c['kind'] === 'race';
  const distanceRows = isRace ? ((await svc.from('race_distances').select('name,distance_km,starts_at,price,currency,sort').eq('competition_id', id).order('sort')).data ?? []) : [];
  const distances = (distanceRows as Row[]).map((d) => ({ name: String(d['name']), km: Number(d['distance_km']), startsAt: s(d['starts_at']), price: Number(d['price'] ?? 0), currency: String(d['currency'] ?? 'ZMW') }));
  // Hosted by an approved organisation: link to its public page.
  let hostOrgId: string | null = null;
  if (typeof c['org_id'] === 'string') {
    const { data: o } = await svc.from('organisations').select('id,review_status').eq('id', c['org_id']).maybeSingle();
    if ((o as { review_status?: string } | null)?.review_status === 'approved') hostOrgId = String(c['org_id']);
  }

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
      lat: (c['location_lat'] as number | null) ?? null,
      lng: (c['location_lng'] as number | null) ?? null,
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
      orgId: hostOrgId,
    },
    cause: s(c['cause_name']) || s(c['cause_description'])
      ? { name: s(c['cause_name']), description: s(c['cause_description']), url: s(c['cause_url']), fundraisingNote: s(c['fundraising_note']) }
      : null,
    fundraising: await fundraisingSummary(svc, id),
    sponsorship: await publicPackages(svc, id, c),
    tickets: s(c['spectator_checkout_url']) && (c['status'] === 'registration' || c['status'] === 'live')
      ? { checkoutUrl: String(c['spectator_checkout_url']), currency: s(c['spectator_currency']), tiers: (Array.isArray(c['spectator_tiers']) ? c['spectator_tiers'] : []) as { name: string; price: number }[] }
      : null,
    sponsors: ((sponsorRes.data ?? []) as { name: string; logo_url: string | null; url: string | null; tier: string }[]).map((x) => ({ name: x.name, logoUrl: x.logo_url ?? null, url: x.url ?? null, tier: x.tier })),
    updates: ((annRes.data ?? []) as { type: string; text: string; created_at: string }[]).map((a) => ({ type: a.type, text: a.text, at: a.created_at })),
    teams,
    fixtures: scored.filter((f) => f.stage !== 'knockout'),
    tables: isRace ? [] : tables,
    knockout,
    distances,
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
    const when = s(c['starts_on']) ? new Date(`${String(c['starts_on'])}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
    const where = s(c['location']) ?? s(c['area']) ?? '';
    const cause = s(c['cause_name']);
    const lead = [when, where].filter(Boolean).join(' · ');
    const description = [cause ? `Playing for ${cause}.` : null, lead ? `${lead}.` : null, c['kind'] === 'race' ? 'Distances and entry on Chabuka.' : 'Fixtures, live results and standings on Chabuka.'].filter(Boolean).join(' ');
    return withEventMeta(html, { title: `${String(c['name'])} | Chabuka`, description, image: s(c['banner_url']), url: `${APP_URL()}/e/${id}` });
  } catch {
    return html;
  }
}

/** A shared league link: its name, sport and badge in the WhatsApp card. A private league shows nothing. */
export async function leaguePageHtml(svc: SupabaseClient, id: string, fetcher: typeof fetch = fetch): Promise<string> {
  const html = await appIndexHtml(fetcher);
  const { data } = await svc.from('leagues').select('id,name,area,logo_url,visibility').eq('id', id).maybeSingle();
  const l = data as Row | null;
  if (!l || l['visibility'] !== 'public') return html;
  return withEventMeta(html, { title: `${String(l['name'])} | Chabuka`, description: `Table, fixtures and results${s(l['area']) ? ` from ${String(l['area'])}` : ''}. Follow it on Chabuka.`, image: s(l['logo_url']), url: `${APP_URL()}/l/${id}` });
}

/** A shared pool tournament: its name, game, date and where, or who won. A private one shows nothing. */
export async function poolPageHtml(svc: SupabaseClient, id: string, fetcher: typeof fetch = fetch): Promise<string> {
  const html = await appIndexHtml(fetcher);
  const { data } = await svc.from('competitions').select('*').eq('id', id).eq('kind', 'pool').maybeSingle();
  const c = data as Row | null;
  if (!c || c['visibility'] === 'private') return html;
  const day = s(c['starts_on']) ? new Date(`${String(c['starts_on'])}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : null;
  const state = c['status'] === 'registration' ? 'Enter on Chabuka.' : c['status'] === 'finished' ? 'Draw, results and players.' : c['status'] === 'cancelled' ? 'Cancelled.' : 'Draw and live results.';
  const lead = [day, s(c['location']) ?? s(c['area'])].filter(Boolean).join(' · ');
  return withEventMeta(html, { title: `${String(c['name'])} | Chabuka`, description: [lead ? `${lead}.` : null, state].filter(Boolean).join(' '), image: s(c['banner_url']), url: `${APP_URL()}/p/${id}` });
}

// --- public organisation page (/o/:id) --------------------------------------------------------------------------------
// An approved organisation's public face: who it is, its public events, and simple totals. Never its roster, staff or
// anything about children.

async function loadPublicOrg(svc: SupabaseClient, id: string): Promise<Row> {
  const { data } = await svc.from('organisations').select('id,kind,name,area,city,about,website,logo_url,review_status,charity_status').eq('id', id).maybeSingle();
  const o = data as Row | null;
  if (!o || o['review_status'] !== 'approved') throw new ActionError(404, 'This organisation is not on Chabuka.');
  return o;
}

export async function getPublicOrg(svc: SupabaseClient, id: string) {
  const o = await loadPublicOrg(svc, id);
  const { data } = await svc.from('competitions').select('id,name,kind,status,starts_on,ends_on,area,category,cause_name,banner_url,visibility').eq('org_id', id);
  const events = ((data ?? []) as Row[]).filter((e) => e['visibility'] !== 'private' && PUBLIC_KINDS.has(String(e['kind'])) && e['status'] !== 'cancelled');
  const ids = events.map((e) => String(e['id']));
  const [{ data: entries }, { data: played }] = ids.length
    ? await Promise.all([
        svc.from('competition_entries').select('competition_id,team_id,status').in('competition_id', ids),
        svc.from('fixtures').select('id,competition_id,status').in('competition_id', ids),
      ])
    : [{ data: [] }, { data: [] }];
  const teams = new Set(((entries ?? []) as { team_id: string; status: string }[]).filter((e) => e.status === 'approved' || e.status === 'registered').map((e) => e.team_id));
  const matches = ((played ?? []) as { status: string }[]).filter((f) => f.status === 'finished').length;
  const card = (e: Row) => ({
    id: String(e['id']),
    name: String(e['name']),
    status: String(e['status']),
    startsOn: s(e['starts_on']),
    endsOn: s(e['ends_on']),
    area: s(e['area']),
    category: s(e['category']),
    causeName: s(e['cause_name']),
    bannerUrl: s(e['banner_url']),
  });
  const sorted = events.map(card).sort((a, b) => String(a.startsOn ?? '').localeCompare(String(b.startsOn ?? '')));
  // Its official circles (one per sport): names only, joining happens on the circle under its own rules.
  const { data: circleRows } = await svc.from('circles').select('id,name,sport_id,archived_at').eq('org_id', id);
  const liveCircles = ((circleRows ?? []) as { id: string; name: string; sport_id: string | null; archived_at: string | null }[]).filter((c) => !c.archived_at);
  const { data: sportRows } = liveCircles.length ? await svc.from('sports').select('id,name').in('id', liveCircles.map((c) => c.sport_id).filter((x): x is string => !!x)) : { data: [] };
  const sportOf = new Map(((sportRows ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name]));
  return {
    circles: liveCircles.map((c) => ({ id: c.id, name: c.name, sport: c.sport_id ? (sportOf.get(c.sport_id) ?? '') : '' })),
    /** Clubs and academies take adult members who ask; schools add their own players. */
    takesMembers: o['kind'] === 'club' || o['kind'] === 'academy',
    org: {
      id,
      kind: String(o['kind']),
      name: String(o['name']),
      area: s(o['area']),
      city: s(o['city']),
      about: s(o['about']),
      website: s(o['website']),
      logoUrl: s(o['logo_url']),
      charityVerified: o['charity_status'] === 'verified',
    },
    upcoming: sorted.filter((e) => e.status !== 'finished'),
    past: sorted.filter((e) => e.status === 'finished').reverse(),
    totals: { events: events.length, teams: teams.size, matchesPlayed: matches },
  };
}

export async function orgPageHtml(svc: SupabaseClient, id: string, fetcher: typeof fetch = fetch): Promise<string> {
  const html = await appIndexHtml(fetcher);
  try {
    const o = await loadPublicOrg(svc, id);
    const about = s(o['about']);
    const description = about ? (about.length > 180 ? `${about.slice(0, 177)}...` : about) : `${String(o['name'])}: events, fixtures and results on Chabuka.`;
    return withEventMeta(html, { title: `${String(o['name'])} | Chabuka`, description, image: s(o['logo_url']), url: `${APP_URL()}/o/${id}` });
  } catch {
    return html;
  }
}

// --- invite link previews (/i/:code) ----------------------------------------------------------------------------------
/** A shared invite (a circle or a game) shows its name in the WhatsApp card. Nothing beyond what the invite page shows. */
/** A match link shared in WhatsApp: the preview says who plays whom, and the score once it is in. */
export async function matchPageHtml(svc: SupabaseClient, kind: string, id: string, fetcher: typeof fetch = fetch): Promise<string> {
  const html = await appIndexHtml(fetcher);
  try {
    const { matchCentre } = await import('./matchCentre.js');
    const m = await matchCentre(svc, kind, id);
    const score = m.scoreA != null && m.scoreB != null ? `${m.a.name} ${m.scoreA}-${m.scoreB} ${m.b.name}` : `${m.a.name} vs ${m.b.name}`;
    const where = [m.competition, m.roundLabel, m.court].filter(Boolean).join(' · ');
    const state = m.status === 'finished' ? 'Final.' : m.live ? 'Live now.' : 'Follow it on Chabuka.';
    return withEventMeta(html, { title: score, description: `${where}. ${state}`, image: m.a.logoUrl ?? m.b.logoUrl ?? null, url: `${APP_URL()}/match/${kind}/${id}` });
  } catch {
    return html;
  }
}

export async function invitePageHtml(svc: SupabaseClient, code: string, fetcher: typeof fetch = fetch): Promise<string> {
  const html = await appIndexHtml(fetcher);
  try {
    const { invitePreview } = await import('./invites.js');
    const p = await invitePreview(svc, code);
    if (!p.valid) return html;
    const who = p.inviter?.firstName ? `${p.inviter.firstName} invited you` : 'You are invited';
    if (p.kind === 'circle' && p.circle) {
      const about = p.circle.description ? (p.circle.description.length > 140 ? `${p.circle.description.slice(0, 137)}...` : p.circle.description) : null;
      return withEventMeta(html, { title: `Join ${p.circle.name} on Chabuka`, description: [`${who} to ${p.circle.name}.`, about].filter(Boolean).join(' '), image: p.circle.photoUrl, url: `${APP_URL()}/i/${code}` });
    }
    if (p.kind === 'match' && p.game) {
      return withEventMeta(html, { title: `${p.game.title} | Chabuka`, description: `${who} to a game${p.game.area ? ` in ${p.game.area}` : ''}. Tap to join.`, image: null, url: `${APP_URL()}/i/${code}` });
    }
    if (p.kind === 'team' && p.team) {
      if (p.team.captainClaim) {
        const comp = p.team.competition?.name;
        return withEventMeta(html, { title: `Take over ${p.team.name} on Chabuka`, description: `${p.inviter?.firstName ?? 'The organiser'} added ${p.team.name}${comp ? ` to ${comp}` : ''}. Tap to take over as captain.`, image: p.team.logoUrl ?? null, url: `${APP_URL()}/i/${code}` });
      }
      const size = p.team.members ? ` ${p.team.members} ${p.team.members === 1 ? 'player' : 'players'}.` : '';
      return withEventMeta(html, { title: `Join ${p.team.name} on Chabuka`, description: `${who} to ${p.team.name}${p.team.sport ? `, a ${p.team.sport.toLowerCase()} team` : ''}.${size}`, image: p.team.logoUrl ?? null, url: `${APP_URL()}/i/${code}` });
    }
    if (p.kind === 'club' && p.club) {
      const into = p.club.team ? `${p.club.team.name} at ${p.club.name}` : p.club.name;
      return withEventMeta(html, { title: `Join ${into} on Chabuka`, description: `${who} to ${into}${p.club.area ? ` in ${p.club.area}` : ''}.`, image: p.club.logoUrl, url: `${APP_URL()}/i/${code}` });
    }
    if (p.kind === 'competition' && p.competition) {
      const c = p.competition;
      return withEventMeta(html, { title: `Enter your team: ${c.name}`, description: `${who} to enter a team in ${c.name}${c.area ? ` in ${c.area}` : ''}. ${c.spotsLeft} of ${c.maxEntries} places left.`, image: null, url: `${APP_URL()}/i/${code}` });
    }
    return withEventMeta(html, { title: 'Join me on Chabuka', description: `${who} to Chabuka: find games, teams and places to play near you.`, image: null, url: `${APP_URL()}/i/${code}` });
  } catch {
    return html;
  }
}
