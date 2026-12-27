import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ActionError } from './actions.js';
import { isMinor } from './guardians.js';
import { circleRole, requireCircleAdmin } from './social.js';
import { baseUrl, partnerSecret, signState, verifyState } from './waitapp.js';

// One page, one following. A business connected on both sides has one public face: WaitApp's page shows the Chabuka
// circle (and its WhatsApp group, if an admin chose to), Chabuka shows WaitApp's coming dates, and both show one number
// of followers in which a person who has connected their two accounts is counted once.

type Deps = { fetch?: typeof fetch; now?: Date };

const appUrl = (): string => {
  const url = process.env.APP_URL;
  if (!url) throw new ActionError(503, 'Connecting accounts is not set up yet.');
  return url.replace(/\/+$/, '');
};

// --- A person connecting their two accounts --------------------------------------------------------------------------

const subject = (userId: string) => `me:${userId}`;

export interface PersonAccount {
  hint: string | null;
}

export async function personAccount(svc: SupabaseClient, userId: string): Promise<PersonAccount | null> {
  const { data, error } = await svc.from('person_waitapp_links').select('hint').eq('user_id', userId).maybeSingle();
  if (error) throw new ActionError(500, 'Could not read the connection.');
  return data ? { hint: (data as PersonAccount).hint ?? null } : null;
}

export async function startPersonConnect(svc: SupabaseClient, userId: string): Promise<{ url: string }> {
  if (await isMinor(svc, userId)) throw new ActionError(403, 'Connecting accounts is for adults.');
  const url = new URL(`${baseUrl()}/connect/chabuka-person`);
  url.searchParams.set('state', signState(subject(userId)));
  url.searchParams.set('redirect', `${appUrl()}/connect/waitapp-person`);
  return { url: url.toString() };
}

export const personCompleteSchema = z.object({ code: z.string().min(10).max(200), state: z.string().min(10).max(400) });

export async function completePersonConnect(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}): Promise<PersonAccount> {
  const { code, state } = personCompleteSchema.parse(raw);
  if (!verifyState(state, subject(userId))) throw new ActionError(400, 'That request has expired. Start again.');
  if (await isMinor(svc, userId)) throw new ActionError(403, 'Connecting accounts is for adults.');
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(`${baseUrl()}/api/partner/chabuka/person/exchange`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-partner-secret': partnerSecret() },
      body: JSON.stringify({ code, state }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ActionError(502, 'Could not reach WaitApp. Try again.');
  }
  const body = (await res.json().catch(() => null)) as { uid?: string; hint?: string; error?: string } | null;
  if (!res.ok || !body?.uid) throw new ActionError(400, body?.error ?? 'WaitApp did not accept that. Start again.');
  // One WaitApp account belongs to one Chabuka person: the latest to prove it takes it.
  await svc.from('person_waitapp_links').delete().eq('waitapp_uid', body.uid);
  const { error } = await svc.from('person_waitapp_links').upsert({ user_id: userId, waitapp_uid: body.uid, hint: body.hint ?? null }, { onConflict: 'user_id' });
  if (error) throw new ActionError(500, 'Could not save the connection.');
  return { hint: body.hint ?? null };
}

export async function removePersonConnect(svc: SupabaseClient, userId: string): Promise<void> {
  const { error } = await svc.from('person_waitapp_links').delete().eq('user_id', userId);
  if (error) throw new ActionError(500, 'Could not disconnect.');
}

// --- What a connected business shows ---------------------------------------------------------------------------------

interface CircleRow {
  id: string;
  name: string;
  privacy: string;
  archived_at: string | null;
  age_bands: string[] | null;
  whatsapp_url: string | null;
  whatsapp_public: boolean;
}

const CIRCLE_COLUMNS = 'id,name,privacy,archived_at,age_bands,whatsapp_url,whatsapp_public';

/** Public, open, and not a circle for children only. */
const showable = (c: CircleRow) => c.privacy === 'public' && !c.archived_at && !(c.age_bands?.length && c.age_bands.every((b) => b === 'Under 18'));

async function rows<T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new ActionError(500, 'Could not read the page.');
  return (data ?? []) as T[];
}

export interface BusinessPage {
  circle: { name: string; url: string; whatsappUrl: string | null } | null;
  venueUrl: string | null;
  /** Members of its public circles and followers of its venue, each counted once. */
  followers: number;
  /** The WaitApp accounts of those who connected theirs, so WaitApp can count them once too. */
  connected: string[];
}

/** What Chabuka has for a WaitApp business, or null when it has nothing public. */
export async function businessPage(svc: SupabaseClient, restaurantId: string): Promise<BusinessPage | null> {
  const [links, venues] = await Promise.all([
    rows<{ entity_kind: string; entity_id: string }>(svc.from('entity_waitapp_links').select('entity_kind,entity_id').eq('restaurant_id', restaurantId)),
    rows<{ id: string }>(svc.from('venues').select('id').eq('waitapp_restaurant_id', restaurantId).eq('status', 'approved')),
  ]);
  const circleIds = links.filter((l) => l.entity_kind === 'circle').map((l) => l.entity_id);
  const orgIds = links.filter((l) => l.entity_kind === 'org').map((l) => l.entity_id);
  const circles = [
    ...(circleIds.length ? await rows<CircleRow>(svc.from('circles').select(CIRCLE_COLUMNS).in('id', circleIds)) : []),
    ...(orgIds.length ? await rows<CircleRow>(svc.from('circles').select(CIRCLE_COLUMNS).in('org_id', orgIds)) : []),
  ].filter(showable);
  if (!circles.length && !venues.length) return null;

  const people = new Set<string>();
  if (circles.length) {
    for (const m of await rows<{ user_id: string }>(svc.from('circle_members').select('user_id').in('circle_id', circles.map((c) => c.id)))) people.add(m.user_id);
  }
  if (venues.length) {
    const followers = await rows<{ user_id: string }>(svc.from('user_follows').select('user_id').eq('subject_type', 'venue').in('subject_id', venues.map((v) => v.id)));
    for (const f of followers) people.add(f.user_id);
  }
  const connected = people.size
    ? (await rows<{ waitapp_uid: string }>(svc.from('person_waitapp_links').select('waitapp_uid').in('user_id', [...people]))).map((r) => r.waitapp_uid)
    : [];

  const circle = circles[0];
  return {
    circle: circle ? { name: circle.name, url: `${appUrl()}/circles/${circle.id}`, whatsappUrl: circle.whatsapp_public ? circle.whatsapp_url : null } : null,
    venueUrl: venues[0] ? `${appUrl()}/venues/${venues[0].id}` : null,
    followers: people.size,
    connected,
  };
}

export interface WaitAppSide {
  /** Followers across both, each person once. */
  followers: number;
  url: string;
  events: { id: string; title: string; organiser: string; startsAt: string; place: string | null; city: string | null; fromPrice: number; currency: string; placesLeft: number | null; url: string }[];
}

const sideCache = new Map<string, { at: number; value: WaitAppSide | null }>();

/** The WaitApp side of a circle or a club: its coming sport dates and the one follower number. Kept for five minutes. */
export async function waitappSide(svc: SupabaseClient, kind: 'org' | 'circle', id: string, deps: Deps = {}): Promise<WaitAppSide | null> {
  const now = (deps.now ?? new Date()).getTime();
  const key = `${kind}:${id}`;
  const cached = sideCache.get(key);
  if (cached && now - cached.at < 5 * 60_000) return cached.value;
  const value = await readSide(svc, kind, id, deps).catch(() => null);
  if (sideCache.size > 500) sideCache.clear();
  sideCache.set(key, { at: now, value });
  return value;
}

async function readSide(svc: SupabaseClient, kind: 'org' | 'circle', id: string, deps: Deps): Promise<WaitAppSide | null> {
  const linked = async (k: string, entity: string) =>
    ((await rows<{ restaurant_id: string }>(svc.from('entity_waitapp_links').select('restaurant_id').eq('entity_kind', k).eq('entity_id', entity)))[0]?.restaurant_id ?? null);
  let restaurantId: string | null = null;
  if (kind === 'circle') {
    const circle = (await rows<CircleRow & { org_id: string | null }>(svc.from('circles').select(`${CIRCLE_COLUMNS},org_id`).eq('id', id)))[0];
    if (!circle || !showable(circle)) return null;
    restaurantId = (await linked('circle', id)) ?? (circle.org_id ? await linked('org', circle.org_id) : null);
  } else {
    restaurantId = await linked('org', id);
  }
  if (!restaurantId) return null;
  const page = await businessPage(svc, restaurantId);
  const res = await (deps.fetch ?? fetch)(`${baseUrl()}/api/partner/chabuka/page`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-partner-secret': partnerSecret() },
    body: JSON.stringify({ restaurantId, connectedUids: (page?.connected ?? []).slice(0, 2000) }),
    signal: AbortSignal.timeout(8_000),
  });
  const body = (await res.json().catch(() => null)) as { url?: string; waitappOnly?: number; events?: WaitAppSide['events'] } | null;
  const ours = (u: unknown): u is string => typeof u === 'string' && u.startsWith(`${baseUrl()}/`);
  if (!res.ok || !body || !ours(body.url)) return null;
  return {
    followers: (page?.followers ?? 0) + Math.max(0, Number(body.waitappOnly) || 0),
    url: body.url,
    events: (body.events ?? []).filter((e) => ours(e.url)),
  };
}

// --- The WhatsApp group on the public page ----------------------------------------------------------------------------

export const whatsappPublicSchema = z.object({ show: z.boolean() });

export async function circleSharing(svc: SupabaseClient, circleId: string, userId: string): Promise<{ whatsappPublic: boolean; hasWhatsapp: boolean }> {
  if (!(await circleRole(svc, circleId, userId))) throw new ActionError(403, 'Only the circle admins can see this.');
  const c = (await rows<CircleRow>(svc.from('circles').select(CIRCLE_COLUMNS).eq('id', circleId)))[0];
  if (!c) throw new ActionError(404, 'Not found.');
  return { whatsappPublic: c.whatsapp_public, hasWhatsapp: !!c.whatsapp_url };
}

export async function setCircleSharing(svc: SupabaseClient, circleId: string, userId: string, raw: unknown): Promise<{ whatsappPublic: boolean }> {
  const { show } = whatsappPublicSchema.parse(raw);
  await requireCircleAdmin(svc, circleId, userId);
  const { error } = await svc.from('circles').update({ whatsapp_public: show }).eq('id', circleId);
  if (error) throw new ActionError(500, 'Could not save.');
  sideCache.delete(`circle:${circleId}`);
  return { whatsappPublic: show };
}
