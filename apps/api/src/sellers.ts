import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ActionError } from './actions.js';
import { requireStaff, staffRole } from './orgs.js';
import { circleRole, requireCircleAdmin } from './social.js';
import { isMinor } from './guardians.js';
import {
  baseUrl,
  callWithToken,
  completeLink,
  decryptToken,
  encryptToken,
  exchangeCode,
  partnerSecret,
  signState,
  verifyState,
  waitappCall,
  type WaitAppLink,
} from './waitapp.js';

// Whose WaitApp account a sale goes into, and setting one up from inside Chabuka. A team, club, school or circle has its own
// account (entity_waitapp_links); everything else uses the person's own (waitapp_links).

export type EntityKind = 'team' | 'org' | 'circle';
type Deps = { fetch?: typeof fetch };
type Call = { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown };

export interface Sale {
  /** The id WaitApp knows this sale by. */
  saleId: string;
  orgId?: string | null;
  circleId?: string | null;
  teamId?: string | null;
  /** Already opened on WaitApp: it stays with the account it was opened under. */
  alreadyOnSale?: boolean;
}

async function manages(svc: SupabaseClient, kind: EntityKind, id: string, userId: string): Promise<boolean> {
  if (kind === 'circle') return !!(await circleRole(svc, id, userId));
  if (kind === 'team') return leadsTeam(svc, id, userId);
  const role = await staffRole(svc, id, userId);
  return role === 'director' || role === 'admin';
}

/** A team's owner or captain, and an adult: the account takes money. */
async function leadsTeam(svc: SupabaseClient, teamId: string, userId: string): Promise<boolean> {
  if (await isMinor(svc, userId)) return false;
  const { data } = await svc.from('team_members').select('role').eq('team_id', teamId).eq('user_id', userId).maybeSingle();
  const role = (data as { role?: string } | null)?.role;
  return role === 'owner' || role === 'captain';
}

async function requireManages(svc: SupabaseClient, kind: EntityKind, id: string, userId: string): Promise<void> {
  if (kind === 'circle') await requireCircleAdmin(svc, id, userId);
  else if (kind === 'team') {
    if (!(await leadsTeam(svc, id, userId))) throw new ActionError(403, 'Only an adult captain or owner of the team can do that.');
  }
  else await requireStaff(svc, id, userId, ['director', 'admin']);
}

interface LinkRow {
  token_enc: string;
  organiser_name: string | null;
  currency: string | null;
  payee_name: string;
}

async function entityLink(svc: SupabaseClient, kind: string, id: string): Promise<LinkRow | null> {
  const { data, error } = await svc.from('entity_waitapp_links').select('token_enc,organiser_name,currency,payee_name').eq('entity_kind', kind).eq('entity_id', id).maybeSingle();
  if (error) throw new ActionError(500, 'Could not read the WaitApp link.');
  return (data as LinkRow | null) ?? null;
}

async function dropEntityLink(svc: SupabaseClient, kind: string, id: string): Promise<void> {
  await svc.from('entity_waitapp_links').delete().eq('entity_kind', kind).eq('entity_id', id);
}

async function entityCall(svc: SupabaseClient, kind: string, id: string, link: LinkRow, path: string, init: Call, deps: Deps) {
  const out = await callWithToken(decryptToken(link.token_enc), path, init, deps);
  if (out.status === 401) {
    await dropEntityLink(svc, kind, id);
    throw new ActionError(409, 'The WaitApp link is no longer valid. Set up ticket sales again.');
  }
  return out;
}

/**
 * A WaitApp call about one sale. A new sale goes into the club's or circle's account when it has one and the person runs
 * it; otherwise into the person's own. A sale already open stays where it was opened.
 */
export async function sellerCall(svc: SupabaseClient, userId: string, sale: Sale, path: string, init: Call, deps: Deps = {}) {
  const { data, error } = await svc.from('waitapp_sale_sellers').select('entity_kind,entity_id').eq('sale_id', sale.saleId).maybeSingle();
  if (error) throw new ActionError(500, 'Could not read the WaitApp link.');
  const fixed = data as { entity_kind: string; entity_id: string } | null;
  if (fixed) {
    const link = await entityLink(svc, fixed.entity_kind, fixed.entity_id);
    if (!link) throw new ActionError(409, 'This is on sale through an account that is no longer connected. Connect it again.');
    return entityCall(svc, fixed.entity_kind, fixed.entity_id, link, path, init, deps);
  }
  if (!sale.alreadyOnSale) {
    const owners: [EntityKind, string | null | undefined][] = [
      ['org', sale.orgId],
      ['circle', sale.circleId],
      ['team', sale.teamId],
    ];
    for (const [kind, id] of owners) {
      if (!id) continue;
      const link = await entityLink(svc, kind, id);
      if (!link || !(await manages(svc, kind, id, userId))) continue;
      const out = await entityCall(svc, kind, id, link, path, init, deps);
      if (out.status < 400) {
        const { error: saveErr } = await svc.from('waitapp_sale_sellers').upsert({ sale_id: sale.saleId, entity_kind: kind, entity_id: id }, { onConflict: 'sale_id' });
        if (saveErr) throw new ActionError(500, 'Could not save where this is on sale.');
      }
      return out;
    }
  }
  return waitappCall(svc, userId, path, init, deps);
}

// --- Setting an account up -------------------------------------------------------------------------------------------

export const organiserStartSchema = z.object({
  kind: z.enum(['person', 'team', 'org', 'circle']),
  id: z.string().uuid().optional(),
  /** The adult who is paid. */
  payeeName: z.string().trim().min(2).max(80),
});

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

function subjectParts(state: string): { userId: string; kind: 'person' | EntityKind; id: string; payeeName: string } | null {
  const [userId, kind, id, name] = (state.split('.')[0] ?? '').split(':');
  if (!userId || !id || !name || (kind !== 'person' && kind !== 'team' && kind !== 'org' && kind !== 'circle')) return null;
  return { userId, kind, id, payeeName: Buffer.from(name, 'base64url').toString('utf8') };
}

/** True for a state made by startOrganiserConnect. */
export function isOrganiserState(state: string): boolean {
  return subjectParts(state) !== null;
}

/** Its name, area and country. A circle has no country of its own: it takes the person's. */
async function describe(svc: SupabaseClient, kind: 'person' | EntityKind, id: string, userId: string): Promise<{ name: string; area: string | null; countryCode: string }> {
  const table = kind === 'org' ? 'organisations' : kind === 'circle' ? 'circles' : kind === 'team' ? 'teams' : 'profiles';
  const { data } = await svc.from(table).select(kind === 'circle' || kind === 'team' ? 'name,area' : 'name,area,country_code').eq('id', id).maybeSingle();
  const row = data as { name?: string | null; area?: string | null; country_code?: string | null } | null;
  if (!row) throw new ActionError(404, 'Not found.');
  let countryCode = row.country_code;
  if (kind === 'circle' || kind === 'team') {
    const { data: me } = await svc.from('profiles').select('country_code').eq('id', userId).maybeSingle();
    countryCode = (me as { country_code?: string | null } | null)?.country_code;
  }
  return { name: (row.name ?? '').trim() || 'Organiser', area: row.area ?? null, countryCode: countryCode ?? 'ZM' };
}

export async function startOrganiserConnect(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}): Promise<{ url: string }> {
  const input = organiserStartSchema.parse(raw);
  const id = input.kind === 'person' ? userId : input.id;
  if (!id) throw new ActionError(400, 'Say which team, club or circle this is for.');
  if (input.kind !== 'person') await requireManages(svc, input.kind, id, userId);
  const appUrl = process.env.APP_URL;
  if (!appUrl) throw new ActionError(503, 'Ticket sales are not set up yet.');
  const about = await describe(svc, input.kind, id, userId);
  const { data: profile } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
  let email: string | null = null;
  try {
    email = (await svc.auth.admin.getUserById(userId)).data?.user?.email ?? null;
  } catch {
    email = null;
  }
  const ownerName = (profile as { name?: string | null } | null)?.name ?? null;

  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(`${baseUrl()}/api/partner/chabuka/organiser-connect/prepare`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-partner-secret': partnerSecret() },
      body: JSON.stringify({
        kind: input.kind,
        chabukaId: id,
        name: (about.name.length >= 2 ? about.name : input.payeeName).slice(0, 120),
        area: about.area,
        countryCode: about.countryCode,
        payeeName: input.payeeName,
        ownerName: ownerName ? ownerName.slice(0, 80) : null,
        ownerEmail: email,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ActionError(502, 'Could not reach WaitApp. Try again.');
  }
  const body = (await res.json().catch(() => null)) as { handshakeId?: string; error?: string } | null;
  if (!res.ok || !body?.handshakeId) throw new ActionError(502, body?.error ?? 'WaitApp could not start the link. Try again.');

  const url = new URL(`${baseUrl()}/connect/chabuka-organiser`);
  url.searchParams.set('h', body.handshakeId);
  url.searchParams.set('state', signState(`${userId}:${input.kind}:${id}:${b64(input.payeeName)}`));
  url.searchParams.set('redirect', `${appUrl.replace(/\/+$/, '')}/connect/waitapp`);
  return { url: url.toString() };
}

export async function completeOrganiserConnect(svc: SupabaseClient, userId: string, code: string, state: string, deps: Deps = {}): Promise<WaitAppLink> {
  const parts = subjectParts(state);
  if (!parts || parts.userId !== userId || !verifyState(state, state.split('.')[0]!)) throw new ActionError(400, 'That link request has expired. Start again.');
  if (parts.kind === 'person') return completeLink(svc, userId, code, state, deps, { stateChecked: true });
  await requireManages(svc, parts.kind, parts.id, userId);
  const data = await exchangeCode(code, state, deps, `${parts.kind}:${parts.id}`);
  const { error } = await svc.from('entity_waitapp_links').upsert(
    {
      entity_kind: parts.kind,
      entity_id: parts.id,
      restaurant_id: data.restaurantId,
      token_enc: encryptToken(data.token),
      organiser_name: data.organiserName,
      currency: data.currency,
      payee_name: parts.payeeName,
      linked_by: userId,
      linked_at: new Date().toISOString(),
    },
    { onConflict: 'entity_kind,entity_id' },
  );
  if (error) throw new ActionError(500, 'Could not save the WaitApp link.');
  return { restaurantId: data.restaurantId, organiserName: data.organiserName, currency: data.currency };
}

export interface EntityAccount {
  organiserName: string | null;
  payeeName: string;
  /** null: WaitApp could not be asked just now. */
  approved: boolean | null;
}

export async function entityAccount(svc: SupabaseClient, userId: string, kind: EntityKind, id: string, deps: Deps = {}): Promise<EntityAccount | null> {
  await requireManages(svc, kind, id, userId);
  const link = await entityLink(svc, kind, id);
  if (!link) return null;
  let approved: boolean | null = null;
  try {
    const out = await entityCall(svc, kind, id, link, '/api/partner/chabuka/account', { method: 'GET' }, deps);
    if (out.status < 400) approved = out.data['approved'] === true;
  } catch (err) {
    // A dead link has just been removed; anything else is WaitApp being out of reach.
    if (err instanceof ActionError && err.status === 409) return null;
  }
  return { organiserName: link.organiser_name, payeeName: link.payee_name, approved };
}

export async function removeEntityAccount(svc: SupabaseClient, userId: string, kind: EntityKind, id: string): Promise<void> {
  await requireManages(svc, kind, id, userId);
  await dropEntityLink(svc, kind, id);
}
