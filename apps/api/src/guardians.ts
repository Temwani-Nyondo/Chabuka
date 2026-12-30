import { availabilityResponseSchema } from '@chabuka/shared';
import { getAvailability, respondAvailability } from './teamAdmin.js';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { pollIsOpen } from '@chabuka/shared';
import { ActionError } from './actions.js';
import { createUserClient } from './supabase.js';

// Guardians and children (youth plan, phase 1).
//
// A child is an ordinary account nobody can sign in to: an internal address that cannot receive mail, no password, no
// phone. Teams, competitions and records therefore work for children unchanged. One or more guardians manage a child.
// When a guardian does something for the child (joins a team with an invite link, enters a race...) the action runs
// as the child, through the normal action code, so every permission check applies exactly as in the app.
// Under 16 a child can be given passes instead of a login: a view-only device pass and a calendar feed. From 16 a
// guardian can give the child their own login; the guardian link stays until 18.

export const OWN_LOGIN_MIN_AGE = 16;
const ADULT_AGE = 18;
const MAX_CHILDREN = 10;
const INVITE_DAYS = 7;
const CHILD_EMAIL_DOMAIN = 'managed.chabuka.waitapp.online';

type Deps = { now?: Date };

// --- switch-on ----------------------------------------------------------------------------------------------------
// Children's data stays off for the public until the data-protection registration and safeguarding policy are in
// place: CHILD_PROFILES_ENABLED=true opens it to everyone; until then only platform admins can add children (to test).
export async function childProfilesAllowed(svc: SupabaseClient, userId: string): Promise<boolean> {
  if (/^(1|true|yes)$/i.test(process.env['CHILD_PROFILES_ENABLED'] ?? '')) return true;
  const { data } = await svc.from('platform_admins').select('user_id').eq('user_id', userId).maybeSingle();
  return !!data;
}

async function requireAllowed(svc: SupabaseClient, userId: string): Promise<void> {
  if (!(await childProfilesAllowed(svc, userId))) {
    throw new ActionError(403, 'Family accounts are coming soon on Chabuka.');
  }
}

// --- ages ---------------------------------------------------------------------------------------------------------
export function ageOn(birthDate: string, now: Date): number {
  const [y, m, d] = birthDate.split('-').map(Number) as [number, number, number];
  let age = now.getUTCFullYear() - y;
  const beforeBirthday = now.getUTCMonth() + 1 < m || (now.getUTCMonth() + 1 === m && now.getUTCDate() < d);
  if (beforeBirthday) age -= 1;
  return age;
}

/** Under 18, from a profile row: a child account, or an adult account whose date of birth or birth year says so. */
export function isMinorProfile(
  p: { account_kind?: string | null; birth_date?: string | null; birth_year?: number | null } | null | undefined,
  now: Date,
): boolean {
  if (!p) return false;
  if (p.account_kind === 'child') return true;
  if (p.birth_date) return ageOn(p.birth_date, now) < ADULT_AGE;
  if (p.birth_year) return now.getUTCFullYear() - p.birth_year < ADULT_AGE;
  return false;
}

/**
 * Whether a player is under 18. Before the family migration is applied the columns do not exist: the lookup fails and
 * the answer is "no", so nothing changes until then.
 */
/**
 * An under-18 tried to sign up. A sign-up made in the last day with nothing saved yet is removed, so nothing is kept;
 * an older account, or a child a parent added, is left alone.
 */
export async function forgetUnderAgeSignUp(svc: SupabaseClient, userId: string, now = new Date()): Promise<{ removed: boolean }> {
  const { data } = await svc.from('profiles').select('account_kind,birth_date,birth_year,created_at').eq('id', userId).maybeSingle();
  const p = data as { account_kind?: string | null; birth_date?: string | null; birth_year?: number | null; created_at?: string } | null;
  if (p && (p.account_kind === 'child' || p.birth_date || p.birth_year || now.getTime() - Date.parse(p.created_at ?? '') > 86_400_000 || !p.created_at)) return { removed: false };
  const { error } = await svc.auth.admin.deleteUser(userId);
  if (error) throw new ActionError(500, 'Could not remove the sign-up.');
  return { removed: true };
}

export async function isMinor(svc: SupabaseClient, userId: string, now = new Date()): Promise<boolean> {
  try {
    const { data, error } = await svc.from('profiles').select('account_kind,birth_date,birth_year').eq('id', userId).maybeSingle();
    if (error) return false;
    return isMinorProfile(data as never, now);
  } catch {
    return false;
  }
}

/** The refusal for things under-18s don't do on Chabuka (open pickup games, Free tonight, being followed). */
export async function refuseIfMinor(svc: SupabaseClient, userId: string, message: string): Promise<void> {
  if (await isMinor(svc, userId)) throw new ActionError(403, message);
}

// --- guardian checks ----------------------------------------------------------------------------------------------
type Guardianship = { guardian_id: string; child_id: string; is_primary: boolean; relationship: string | null };

async function guardianship(svc: SupabaseClient, guardianId: string, childId: string): Promise<Guardianship> {
  const { data } = await svc
    .from('guardianships')
    .select('guardian_id,child_id,is_primary,relationship')
    .eq('guardian_id', guardianId)
    .eq('child_id', childId)
    .maybeSingle();
  if (!data) throw new ActionError(404, 'Child not found.');
  return data as Guardianship;
}

const crowdOf = (gender: string | null | undefined) => {
  const g = (gender ?? '').trim().toLowerCase();
  return g.startsWith('f') || g.startsWith('w') ? 'women' : g.startsWith('m') ? 'men' : null;
};

/** Of these people, who may be told about a game for this crowd. */
export async function onlyThoseWhoFit(svc: SupabaseClient, crowd: string | null | undefined, ids: string[]): Promise<string[]> {
  if (!ids.length || (crowd !== 'women' && crowd !== 'men')) return ids;
  const { data } = await svc.from('profiles').select('id,gender').in('id', ids);
  const fits = new Set(((data ?? []) as { id: string; gender: string | null }[]).filter((p) => crowdOf(p.gender) === crowd).map((p) => p.id));
  return ids.filter((id) => fits.has(id));
}

/** Said before the database says it, in words. The rule itself is the database's (20270104000005). */
export async function refuseUnlessCrowd(svc: SupabaseClient, userId: string, crowd: string | null | undefined, minorMessage: string): Promise<void> {
  await refuseIfMinor(svc, userId, minorMessage);
  if (crowd !== 'women' && crowd !== 'men') return;
  const { data } = await svc.from('profiles').select('gender').eq('id', userId).maybeSingle();
  const mine = crowdOf((data as { gender?: string | null } | null)?.gender);
  if (mine === crowd) return;
  throw new ActionError(403, mine ? `This is for ${crowd} only.` : `This is for ${crowd} only. Say which you are under You, then Settings.`);
}

/** For notifications: the guardians who should hear about each of these accounts that are children. */
export async function guardiansFor(svc: SupabaseClient, ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  try {
    const { data, error } = await svc.from('guardianships').select('guardian_id,child_id').in('child_id', ids);
    if (error) return out;
    for (const row of (data ?? []) as { guardian_id: string; child_id: string }[]) {
      out.set(row.child_id, [...(out.get(row.child_id) ?? []), row.guardian_id]);
    }
  } catch {
    // Before the migration: no guardians.
  }
  return out;
}

// --- children -----------------------------------------------------------------------------------------------------
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2014-05-21.');
const sexSchema = z.enum(['male', 'female']);

export const addChildSchema = z.object({
  name: z.string().trim().min(2, 'Add the child\'s name.').max(80),
  birthDate: dateSchema,
  sex: sexSchema,
  relationship: z.string().trim().max(40).optional(),
});

export async function addChild(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  await requireAllowed(svc, userId);
  const input = addChildSchema.parse(raw);
  const now = deps.now ?? new Date();
  const age = ageOn(input.birthDate, now);
  if (Number.isNaN(age) || age < 0) throw new ActionError(400, 'That date of birth is in the future.');
  if (age >= ADULT_AGE) throw new ActionError(400, 'At 18 or over they can make their own Chabuka account.');
  if (await isMinor(svc, userId, now)) throw new ActionError(403, 'A parent or guardian has to add a child.');
  const { data: mine } = await svc.from('guardianships').select('child_id').eq('guardian_id', userId);
  if (((mine ?? []) as unknown[]).length >= MAX_CHILDREN) throw new ActionError(409, `You can manage up to ${MAX_CHILDREN} children.`);

  const childId = await createChildAccount(svc, input);
  const { error: linkError } = await svc
    .from('guardianships')
    .insert({ guardian_id: userId, child_id: childId, is_primary: true, relationship: input.relationship ?? null });
  if (linkError) {
    await svc.auth.admin.deleteUser(childId).catch(() => undefined);
    throw new ActionError(500, 'Could not add the child. Try again.');
  }
  return { childId, name: input.name, age };
}

/**
 * The child's account: an address at our own domain that has no mailbox, confirmed so no mail is ever sent to it, and
 * no password. Nobody can sign in to it; only the server can open a session for it. Used by guardians and by school
 * rosters. Callers check the age and who may add children.
 */
export async function createChildAccount(svc: SupabaseClient, input: { name: string; birthDate: string; sex: 'male' | 'female' }): Promise<string> {
  const { data: created, error: createError } = await svc.auth.admin.createUser({
    email: `child-${randomUUID()}@${CHILD_EMAIL_DOMAIN}`,
    email_confirm: true,
    user_metadata: { managed_child: true, name: input.name },
  });
  if (createError || !created.user) throw new ActionError(500, 'Could not add the child. Try again.');
  const childId = created.user.id;
  const { error: profileError } = await svc.from('profiles').upsert({
    id: childId,
    name: input.name,
    account_kind: 'child',
    own_login: false,
    birth_date: input.birthDate,
    birth_year: Number(input.birthDate.slice(0, 4)),
    gender: input.sex,
    visibility: 'private',
  });
  if (profileError) {
    await svc.auth.admin.deleteUser(childId).catch(() => undefined);
    throw new ActionError(500, 'Could not add the child. Try again.');
  }
  return childId;
}

type ChildRow = {
  id: string;
  name: string | null;
  birth_date: string | null;
  gender: string | null;
  own_login: boolean;
  consent_public_name: boolean;
  consent_photos: boolean;
  consent_public_results: boolean;
  consent_live_stream?: boolean;
  photo_url: string | null;
};

export async function listChildren(svc: SupabaseClient, userId: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const allowed = await childProfilesAllowed(svc, userId);
  const { data: links, error } = await svc.from('guardianships').select('child_id,is_primary,relationship').eq('guardian_id', userId);
  if (error) return { allowed, children: [] };
  const rows = (links ?? []) as { child_id: string; is_primary: boolean; relationship: string | null }[];
  if (rows.length === 0) return { allowed, children: [] };
  const ids = rows.map((r) => r.child_id);
  const [{ data: profiles }, { data: members }, { data: allLinks }, { data: passes }] = await Promise.all([
    svc.from('profiles').select('id,name,birth_date,gender,own_login,consent_public_name,consent_photos,consent_public_results,consent_live_stream,photo_url').in('id', ids),
    svc.from('team_members').select('user_id,team_id,role').in('user_id', ids),
    svc.from('guardianships').select('child_id,guardian_id').in('child_id', ids),
    svc.from('child_passes').select('id,child_id,kind,label,can_set_availability,last_used_at,created_at').in('child_id', ids).is('revoked_at', null),
  ]);
  const teamIds = [...new Set(((members ?? []) as { team_id: string }[]).map((m) => m.team_id))];
  const { data: teams } = teamIds.length ? await svc.from('teams').select('id,name,sport_id').in('id', teamIds) : { data: [] };
  const teamById = new Map(((teams ?? []) as { id: string; name: string; sport_id: string }[]).map((t) => [t.id, t]));
  const otherIds = [...new Set(((allLinks ?? []) as { guardian_id: string }[]).map((l) => l.guardian_id).filter((x) => x !== userId))];
  const { data: otherPeople } = otherIds.length ? await svc.from('profiles').select('id,name').in('id', otherIds) : { data: [] };
  const nameOfGuardian = new Map(((otherPeople ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name ?? 'Guardian']));
  const byId = new Map(((profiles ?? []) as ChildRow[]).map((p) => [p.id, p]));
  return {
    allowed,
    children: rows.flatMap((r) => {
      const p = byId.get(r.child_id);
      if (!p) return [];
      const age = p.birth_date ? ageOn(p.birth_date, now) : null;
      return [
        {
          id: p.id,
          name: p.name ?? '',
          birthDate: p.birth_date,
          age,
          sex: p.gender,
          photoUrl: p.photo_url,
          relationship: r.relationship,
          isPrimary: r.is_primary,
          ownLogin: p.own_login,
          canHaveOwnLogin: age != null && age >= OWN_LOGIN_MIN_AGE,
          consents: { publicName: p.consent_public_name, photos: p.consent_photos, publicResults: p.consent_public_results, liveStream: !!p.consent_live_stream },
          guardians: ((allLinks ?? []) as { child_id: string }[]).filter((g) => g.child_id === p.id).length,
          // Only the main guardian sees who the others are, to be able to remove them.
          otherGuardians: r.is_primary
            ? ((allLinks ?? []) as { child_id: string; guardian_id: string }[])
                .filter((l) => l.child_id === p.id && l.guardian_id !== userId)
                .map((l) => ({ id: l.guardian_id, name: nameOfGuardian.get(l.guardian_id) ?? 'Guardian' }))
            : [],
          teams: ((members ?? []) as { user_id: string; team_id: string; role: string }[])
            .filter((m) => m.user_id === p.id)
            .map((m) => ({ id: m.team_id, name: teamById.get(m.team_id)?.name ?? 'Team', role: m.role })),
          passes: ((passes ?? []) as { id: string; child_id: string; kind: string; label: string | null; can_set_availability: boolean; last_used_at: string | null; created_at: string }[])
            .filter((x) => x.child_id === p.id)
            .map((x) => ({ id: x.id, kind: x.kind, label: x.label, canSetAvailability: x.can_set_availability, lastUsedAt: x.last_used_at, createdAt: x.created_at })),
        },
      ];
    }),
  };
}

export const updateChildSchema = z.object({
  childId: z.string().uuid(),
  name: z.string().trim().min(2).max(80).optional(),
  birthDate: dateSchema.optional(),
  sex: sexSchema.optional(),
  consentPublicName: z.boolean().optional(),
  consentPhotos: z.boolean().optional(),
  consentPublicResults: z.boolean().optional(),
  consentLiveStream: z.boolean().optional(),
});

export async function updateChild(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = updateChildSchema.parse(raw);
  await guardianship(svc, userId, input.childId);
  const now = deps.now ?? new Date();
  const patch: Record<string, unknown> = {};
  if (input.name) patch['name'] = input.name;
  if (input.sex) patch['gender'] = input.sex;
  if (input.birthDate) {
    const age = ageOn(input.birthDate, now);
    if (Number.isNaN(age) || age < 0 || age >= ADULT_AGE) throw new ActionError(400, 'Check the date of birth: a child is under 18.');
    patch['birth_date'] = input.birthDate;
    patch['birth_year'] = Number(input.birthDate.slice(0, 4));
  }
  const consents: [keyof typeof input, string][] = [
    ['consentPublicName', 'consent_public_name'],
    ['consentPhotos', 'consent_photos'],
    ['consentPublicResults', 'consent_public_results'],
    ['consentLiveStream', 'consent_live_stream'],
  ];
  const events: { child_id: string; given_by: string; field: string; value: boolean }[] = [];
  for (const [key, column] of consents) {
    const value = input[key];
    if (typeof value === 'boolean') {
      patch[column] = value;
      events.push({ child_id: input.childId, given_by: userId, field: column, value });
    }
  }
  if (Object.keys(patch).length === 0) return { updated: false };
  const { error } = await svc.from('profiles').update(patch).eq('id', input.childId);
  if (error) throw new ActionError(500, 'Could not save. Try again.');
  if (events.length) await svc.from('consent_events').insert(events);
  return { updated: true };
}

/**
 * The main guardian deletes the child's account and everything in it. Any other guardian only removes themself.
 * A child with their own login is never deleted by a guardian: the guardian link is removed instead.
 */
export async function removeChild(svc: SupabaseClient, userId: string, raw: unknown) {
  const { childId } = z.object({ childId: z.string().uuid() }).parse(raw);
  const link = await guardianship(svc, userId, childId);
  const { data: p } = await svc.from('profiles').select('own_login,account_kind').eq('id', childId).maybeSingle();
  const child = p as { own_login: boolean; account_kind: string } | null;
  if (!link.is_primary || child?.own_login || child?.account_kind !== 'child') {
    await endGuardianLink(svc, userId, childId);
    return { state: 'unlinked' };
  }
  const { error } = await svc.auth.admin.deleteUser(childId);
  if (error) throw new ActionError(500, 'Could not remove the child. Try again.');
  return { state: 'deleted' };
}

/** The link, and what it was used to make: passes, calendar feeds and unused invites stop with it. */
async function endGuardianLink(svc: SupabaseClient, guardianId: string, childId: string): Promise<void> {
  await svc.from('child_passes').update({ revoked_at: new Date().toISOString() }).eq('child_id', childId).eq('created_by', guardianId).is('revoked_at', null);
  await svc.from('guardian_invites').delete().eq('child_id', childId).eq('invited_by', guardianId).is('used_by', null);
  const { error } = await svc.from('guardianships').delete().eq('guardian_id', guardianId).eq('child_id', childId);
  if (error) throw new ActionError(500, 'Could not remove them. Try again.');
}

export async function removeGuardian(svc: SupabaseClient, userId: string, raw: unknown) {
  const { childId, guardianId } = z.object({ childId: z.string().uuid(), guardianId: z.string().uuid() }).parse(raw);
  const mine = await guardianship(svc, userId, childId);
  if (!mine.is_primary) throw new ActionError(403, 'Only the main guardian can remove another guardian.');
  if (guardianId === userId) throw new ActionError(400, 'Use Remove child for yourself.');
  await guardianship(svc, guardianId, childId);
  await endGuardianLink(svc, guardianId, childId);
  return { removed: true };
}

// --- a second guardian --------------------------------------------------------------------------------------------
export async function inviteGuardian(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { childId } = z.object({ childId: z.string().uuid() }).parse(raw);
  await guardianship(svc, userId, childId);
  const now = deps.now ?? new Date();
  const code = `G-${randomBytes(6).toString('hex').toUpperCase()}`;
  const expires = new Date(now.getTime() + INVITE_DAYS * 24 * 3600 * 1000);
  const { error } = await svc.from('guardian_invites').insert({ code, child_id: childId, invited_by: userId, expires_at: expires.toISOString() });
  if (error) throw new ActionError(500, 'Could not make the link. Try again.');
  const base = (process.env['APP_URL'] ?? 'https://chabuka.waitapp.online').replace(/\/$/, '');
  return { code, url: `${base}/family/join/${code}`, expiresAt: expires.toISOString() };
}

export async function guardianInvitePreview(svc: SupabaseClient, code: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const { data } = await svc.from('guardian_invites').select('child_id,invited_by,expires_at,used_by').eq('code', code).maybeSingle();
  const row = data as { child_id: string; invited_by: string; expires_at: string; used_by: string | null } | null;
  if (!row) return { state: 'not_found' as const };
  if (row.used_by) return { state: 'used' as const };
  if (new Date(row.expires_at).getTime() < now.getTime()) return { state: 'expired' as const };
  const { data: names } = await svc.from('profiles').select('id,name').in('id', [row.child_id, row.invited_by]);
  const nameOf = (id: string) => (((names ?? []) as { id: string; name: string | null }[]).find((n) => n.id === id)?.name ?? '').split(/\s+/)[0] || 'Someone';
  return { state: 'open' as const, childFirstName: nameOf(row.child_id), invitedBy: nameOf(row.invited_by) };
}

export async function claimGuardianInvite(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  await requireAllowed(svc, userId);
  const { code } = z.object({ code: z.string().trim().min(4).max(40) }).parse(raw);
  const now = deps.now ?? new Date();
  const { data } = await svc.from('guardian_invites').select('child_id,invited_by,expires_at,used_by').eq('code', code).maybeSingle();
  const row = data as { child_id: string; invited_by: string; expires_at: string; used_by: string | null } | null;
  if (!row) throw new ActionError(404, 'That link was not found.');
  if (row.used_by && row.used_by !== userId) throw new ActionError(409, 'That link was already used.');
  if (new Date(row.expires_at).getTime() < now.getTime()) throw new ActionError(410, 'That link expired. Ask for a new one.');
  if (row.child_id === userId) throw new ActionError(400, 'That link is for a guardian.');
  if (await isMinor(svc, userId, now)) throw new ActionError(403, 'A guardian has to be an adult.');
  const { error } = await svc
    .from('guardianships')
    .upsert({ guardian_id: userId, child_id: row.child_id, is_primary: false }, { onConflict: 'guardian_id,child_id', ignoreDuplicates: true });
  if (error) throw new ActionError(500, 'Could not link you. Try again.');
  await svc.from('guardian_invites').update({ used_by: userId, used_at: now.toISOString() }).eq('code', code);
  return { childId: row.child_id };
}

// --- own login from 16 --------------------------------------------------------------------------------------------
export async function enableChildLogin(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ childId: z.string().uuid(), email: z.string().trim().toLowerCase().email('Enter their email address.') }).parse(raw);
  await guardianship(svc, userId, input.childId);
  const now = deps.now ?? new Date();
  const { data } = await svc.from('profiles').select('birth_date,own_login').eq('id', input.childId).maybeSingle();
  const p = data as { birth_date: string | null; own_login: boolean } | null;
  if (!p?.birth_date || ageOn(p.birth_date, now) < OWN_LOGIN_MIN_AGE) {
    throw new ActionError(409, `Their own login is available from ${OWN_LOGIN_MIN_AGE}. Until then, use a child pass.`);
  }
  if (input.email.endsWith(`@${CHILD_EMAIL_DOMAIN}`)) throw new ActionError(400, 'Enter their own email address.');
  // Unconfirmed: the address proves itself when they first sign in with the code sent to it.
  const { error } = await svc.auth.admin.updateUserById(input.childId, { email: input.email, email_confirm: false });
  if (error) {
    throw new ActionError(409, /already|exists|registered/i.test(error.message) ? 'That email already has a Chabuka account.' : 'Could not set up their login. Try again.');
  }
  await svc.from('profiles').update({ own_login: true }).eq('id', input.childId);
  return { email: input.email, next: 'They sign in at Chabuka with this email; a code is sent to it.' };
}

// --- acting for a child -------------------------------------------------------------------------------------------
/** What a guardian may do for a child, through the normal action code. Nothing social, nothing with adults' games. */
export const GUARDIAN_ACTIONS = new Set([
  'claim_invite_link',
  'set_sports',
  'set_availability',
  'set_position',
  'answer_poll',
  'enter_race',
  'cancel_race_entry',
  'enter_golf_day',
  'register_entry',
  'withdraw_entry',
  'withdraw_match',
  'follow_competition',
]);

function anonClient(): SupabaseClient {
  return createClient(process.env['SUPABASE_URL'] ?? '', process.env['SUPABASE_ANON_KEY'] ?? '', {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** A short-lived session for a child account, opened by the server (no mail is sent; the child cannot do this). */
export async function childSession(svc: SupabaseClient, childId: string): Promise<SupabaseClient> {
  const { data: u, error } = await svc.auth.admin.getUserById(childId);
  const email = u?.user?.email;
  if (error || !email) throw new ActionError(500, 'Could not act for the child. Try again.');
  const { data: link, error: linkError } = await svc.auth.admin.generateLink({ type: 'magiclink', email });
  const hashed = link?.properties?.hashed_token;
  if (linkError || !hashed) throw new ActionError(500, 'Could not act for the child. Try again.');
  const { data: s, error: otpError } = await anonClient().auth.verifyOtp({ token_hash: hashed, type: 'magiclink' });
  const token = s?.session?.access_token;
  if (otpError || !token) throw new ActionError(500, 'Could not act for the child. Try again.');
  return createUserClient(token);
}

export async function actForChild(
  svc: SupabaseClient,
  userId: string,
  childId: string,
  name: string,
  body: unknown,
  run: (db: SupabaseClient, actingId: string, name: string, body: unknown) => Promise<unknown>,
): Promise<unknown> {
  await guardianship(svc, userId, childId);
  if (!GUARDIAN_ACTIONS.has(name)) throw new ActionError(403, 'That is not something to do for a child here.');
  // A team link a parent opens for their child is the parent adding them: the team rules need to know.
  if (name === 'claim_invite_link') return (await import('./invites.js')).claimInvite(svc, childId, body, { byGuardian: true });
  const db = await childSession(svc, childId);
  return run(db, childId, name, body);
}

// --- passes: under-16 access without a login ----------------------------------------------------------------------
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

export const createPassSchema = z.object({
  childId: z.string().uuid(),
  kind: z.enum(['device', 'calendar']),
  label: z.string().trim().max(40).optional(),
  pin: z.string().regex(/^\d{4}$/, 'A PIN is 4 digits.').optional(),
  canSetAvailability: z.boolean().optional(),
});

export async function createPass(svc: SupabaseClient, userId: string, raw: unknown) {
  await requireAllowed(svc, userId);
  const input = createPassSchema.parse(raw);
  await guardianship(svc, userId, input.childId);
  const token = randomBytes(24).toString('base64url');
  const { data, error } = await svc
    .from('child_passes')
    .insert({
      child_id: input.childId,
      created_by: userId,
      kind: input.kind,
      label: input.label ?? null,
      token_hash: hash(token),
      pin_hash: input.kind === 'device' && input.pin ? hash(`${token}:${input.pin}`) : null,
      can_set_availability: input.kind === 'device' ? input.canSetAvailability ?? false : false,
    })
    .select('id')
    .single();
  if (error || !data) throw new ActionError(500, 'Could not make the pass. Try again.');
  const base = (process.env['APP_URL'] ?? 'https://chabuka.waitapp.online').replace(/\/$/, '');
  const url = input.kind === 'device' ? `${base}/pass/${token}` : `${base}/api/pass/${token}/calendar.ics`;
  // The secret is shown once; only its hash is kept.
  return { id: (data as { id: string }).id, url, webcal: input.kind === 'calendar' ? url.replace(/^https?:/, 'webcal:') : undefined };
}

export async function revokePass(svc: SupabaseClient, userId: string, raw: unknown) {
  const { passId } = z.object({ passId: z.string().uuid() }).parse(raw);
  const { data } = await svc.from('child_passes').select('child_id').eq('id', passId).maybeSingle();
  const row = data as { child_id: string } | null;
  if (!row) throw new ActionError(404, 'Pass not found.');
  await guardianship(svc, userId, row.child_id);
  await svc.from('child_passes').update({ revoked_at: new Date().toISOString() }).eq('id', passId);
  return { revoked: true };
}

type PassRow = { id: string; child_id: string; kind: string; pin_hash: string | null; can_set_availability: boolean; revoked_at: string | null };

// PIN guessing: a pass locks for 15 minutes after 5 wrong PINs (per server instance; enough to stop casual guessing).
const pinFails = new Map<string, { count: number; until: number }>();

export async function openPass(svc: SupabaseClient, token: string, kind: 'device' | 'calendar', pin?: string): Promise<PassRow> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new ActionError(404, 'This pass is not valid.');
  const { data } = await svc
    .from('child_passes')
    .select('id,child_id,kind,pin_hash,can_set_availability,revoked_at')
    .eq('token_hash', hash(token))
    .maybeSingle();
  const row = data as PassRow | null;
  if (!row || row.kind !== kind || row.revoked_at) throw new ActionError(404, 'This pass is not valid. Ask your parent or guardian for a new one.');
  if (row.pin_hash) {
    const lock = pinFails.get(row.id);
    if (lock && lock.until > Date.now()) throw new ActionError(429, 'Too many tries. Wait 15 minutes.');
    const given = Buffer.from(hash(`${token}:${pin ?? ''}`));
    const want = Buffer.from(row.pin_hash);
    if (!pin || given.length !== want.length || !timingSafeEqual(given, want)) {
      const count = (lock && lock.until > Date.now() ? lock.count : 0) + (pin ? 1 : 0);
      pinFails.set(row.id, { count, until: count >= 5 ? Date.now() + 15 * 60_000 : 0 });
      throw new ActionError(401, pin ? 'Wrong PIN.' : 'Enter the PIN.');
    }
    pinFails.delete(row.id);
  }
  void svc.from('child_passes').update({ last_used_at: new Date().toISOString() }).eq('id', row.id);
  return row;
}

type Item = {
  kind: 'game' | 'fixture';
  id: string;
  title: string;
  startsAt: string | null;
  place: string | null;
  status: string;
  score: string | null;
};

/** A child's own week: their games and their teams' fixtures, results, open availability polls and competition news. */
export async function childDashboard(svc: SupabaseClient, childId: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const since = new Date(now.getTime() - 14 * 24 * 3600 * 1000).toISOString();
  const { data: prof } = await svc.from('profiles').select('name').eq('id', childId).maybeSingle();
  const firstName = (((prof as { name?: string | null } | null)?.name ?? '').trim().split(/\s+/)[0]) || 'You';
  const [{ data: parts }, { data: members }] = await Promise.all([
    svc.from('match_participants').select('match_id').eq('user_id', childId).eq('status', 'joined'),
    svc.from('team_members').select('team_id').eq('user_id', childId),
  ]);
  const matchIds = ((parts ?? []) as { match_id: string }[]).map((p) => p.match_id);
  const teamIds = ((members ?? []) as { team_id: string }[]).map((m) => m.team_id);
  const [games, home, away, teams, polls] = await Promise.all([
    matchIds.length
      ? svc.from('matches').select('id,title,starts_at,venue_name,area,status,home_score,away_score').in('id', matchIds).gte('starts_at', since).order('starts_at')
      : Promise.resolve({ data: [] }),
    teamIds.length ? svc.from('fixtures').select('*').in('home_team_id', teamIds).gte('starts_at', since) : Promise.resolve({ data: [] }),
    teamIds.length ? svc.from('fixtures').select('*').in('away_team_id', teamIds).gte('starts_at', since) : Promise.resolve({ data: [] }),
    teamIds.length ? svc.from('teams').select('id,name').in('id', teamIds) : Promise.resolve({ data: [] }),
    teamIds.length ? svc.from('polls').select('id,team_id,question,closes_at,status').in('team_id', teamIds).eq('status', 'open') : Promise.resolve({ data: [] }),
  ]);
  const fixtureRows = [...((home.data ?? []) as Record<string, unknown>[]), ...((away.data ?? []) as Record<string, unknown>[])];
  const otherTeamIds = [...new Set(fixtureRows.flatMap((f) => [String(f['home_team_id']), String(f['away_team_id'])]))].filter((id) => !teamIds.includes(id));
  const { data: others } = otherTeamIds.length ? await svc.from('teams').select('id,name').in('id', otherTeamIds) : { data: [] };
  const teamName = new Map([...((teams.data ?? []) as { id: string; name: string }[]), ...((others ?? []) as { id: string; name: string }[])].map((t) => [t.id, t.name]));
  const items: Item[] = [
    ...((games.data ?? []) as Record<string, unknown>[]).map((m) => ({
      kind: 'game' as const,
      id: String(m['id']),
      title: String(m['title'] ?? 'Game'),
      startsAt: (m['starts_at'] as string) ?? null,
      place: ((m['venue_name'] as string) || (m['area'] as string)) ?? null,
      status: String(m['status']),
      score: m['home_score'] != null && m['away_score'] != null ? `${m['home_score']}-${m['away_score']}` : null,
    })),
    ...fixtureRows.map((f) => ({
      kind: 'fixture' as const,
      id: String(f['id']),
      title: `${teamName.get(String(f['home_team_id'])) ?? 'Home'} v ${teamName.get(String(f['away_team_id'])) ?? 'Away'}`,
      startsAt: (f['starts_at'] as string) ?? null,
      place: (f['venue_name'] as string) ?? null,
      status: String(f['status']),
      score: f['home_score'] != null && f['away_score'] != null ? `${f['home_score']}-${f['away_score']}` : null,
    })),
  ].sort((a, b) => String(a.startsAt ?? '').localeCompare(String(b.startsAt ?? '')));
  const pollRows = ((polls.data ?? []) as { id: string; team_id: string; question: string; closes_at: string | null; status: string }[]).filter((p) => pollIsOpen(p, now.getTime()));
  const { data: answers } = pollRows.length
    ? await svc.from('poll_responses').select('poll_id,response').eq('user_id', childId).in('poll_id', pollRows.map((p) => p.id))
    : { data: [] };
  const answerOf = new Map(((answers ?? []) as { poll_id: string; response: string }[]).map((a) => [a.poll_id, a.response]));
  const competitionIds = [...new Set(fixtureRows.map((f) => String(f['competition_id'])))];
  const { data: news } = competitionIds.length
    ? await svc.from('announcements').select('id,text,created_at').in('competition_id', competitionIds).order('created_at', { ascending: false }).limit(10)
    : { data: [] };
  return {
    firstName,
    upcoming: items.filter((i) => !i.startsAt || i.startsAt >= now.toISOString()),
    recent: items.filter((i) => i.startsAt && i.startsAt < now.toISOString()).reverse(),
    teams: ((teams.data ?? []) as { id: string; name: string }[]).map((t) => ({ id: t.id, name: t.name })),
    polls: pollRows.map((p) => ({ id: p.id, team: teamName.get(p.team_id) ?? 'Team', question: p.question, closesAt: p.closes_at, answer: answerOf.get(p.id) ?? null })),
    news: ((news ?? []) as { id: string; text: string; created_at: string }[]).map((n) => ({ id: n.id, text: n.text, at: n.created_at })),
  };
}

/** A guardian's view of one child's week (the same as the child's pass shows), and what is waiting on an answer. */
export async function childDashboardFor(svc: SupabaseClient, guardianId: string, childId: string) {
  await guardianship(svc, guardianId, childId);
  return { ...(await childDashboard(svc, childId)), asks: await availabilityAsks(svc, childId) };
}

export async function passView(svc: SupabaseClient, token: string, pin?: string) {
  const pass = await openPass(svc, token, 'device', pin);
  return { ...(await childDashboard(svc, pass.child_id)), canSetAvailability: pass.can_set_availability };
}

export async function passAnswerPoll(svc: SupabaseClient, token: string, raw: unknown) {
  const input = z.object({ pin: z.string().optional(), pollId: z.string().uuid(), response: z.enum(['in', 'out', 'maybe']) }).parse(raw);
  const pass = await openPass(svc, token, 'device', input.pin);
  if (!pass.can_set_availability) throw new ActionError(403, 'Ask your parent or guardian to let you mark availability.');
  const { data: poll } = await svc.from('polls').select('team_id,status,closes_at').eq('id', input.pollId).maybeSingle();
  const p = poll as { team_id: string; status: string; closes_at: string | null } | null;
  if (!p || !pollIsOpen(p)) throw new ActionError(404, 'That question is closed.');
  const { data: member } = await svc.from('team_members').select('user_id').eq('team_id', p.team_id).eq('user_id', pass.child_id).maybeSingle();
  if (!member) throw new ActionError(403, 'That is not your team.');
  const { error } = await svc
    .from('poll_responses')
    .upsert({ poll_id: input.pollId, user_id: pass.child_id, response: input.response, responded_at: new Date().toISOString() }, { onConflict: 'poll_id,user_id' });
  if (error) throw new ActionError(500, 'Could not save. Try again.');
  return { answer: input.response };
}

/** The private calendar feed: the child's upcoming games and fixtures, refreshed whenever the phone calendar asks. */
export async function passCalendar(svc: SupabaseClient, token: string): Promise<string> {
  const pass = await openPass(svc, token, 'calendar');
  const d = await childDashboard(svc, pass.child_id);
  const dt = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  const events = [...d.upcoming, ...d.recent]
    .filter((i) => i.startsAt)
    .flatMap((i) => [
      'BEGIN:VEVENT',
      `UID:${i.kind}-${i.id}@chabuka`,
      `DTSTAMP:${dt(new Date().toISOString())}`,
      `DTSTART:${dt(i.startsAt!)}`,
      `DTEND:${dt(new Date(new Date(i.startsAt!).getTime() + 2 * 3600 * 1000).toISOString())}`,
      `SUMMARY:${esc((i.status === 'cancelled' ? 'CANCELLED: ' : i.status === 'postponed' ? 'POSTPONED: ' : '') + i.title)}`,
      i.place ? `LOCATION:${esc(i.place)}` : '',
      i.status === 'cancelled' ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED',
      'END:VEVENT',
    ])
    .filter(Boolean);
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Chabuka//Child calendar//EN', `X-WR-CALNAME:${esc(d.firstName)} - Chabuka`, ...events, 'END:VCALENDAR'].join('\r\n');
}

// --- "Are you available?" for a child (a child under 16 has no login, so their guardian answers) ----------------------

export interface ChildAsk {
  type: 'fixture' | 'match';
  id: string;
  title: string;
  startsAt: string | null;
  team: string;
  answer: 'in' | 'maybe' | 'out' | null;
}

/** The child's teams' coming games that take an answer, soonest first. */
export async function availabilityAsks(svc: SupabaseClient, childId: string, deps: Deps = {}): Promise<ChildAsk[]> {
  const now = (deps.now ?? new Date()).toISOString();
  const { data: members } = await svc.from('team_members').select('team_id').eq('user_id', childId);
  const teamIds = ((members ?? []) as { team_id: string }[]).map((m) => m.team_id);
  if (!teamIds.length) return [];
  const [home, away, posted, taken, booked] = await Promise.all([
    svc.from('fixtures').select('id,starts_at,status').in('home_team_id', teamIds).gte('starts_at', now),
    svc.from('fixtures').select('id,starts_at,status').in('away_team_id', teamIds).gte('starts_at', now),
    svc.from('challenges').select('match_id').in('team_id', teamIds).eq('status', 'accepted'),
    svc.from('challenges').select('match_id').in('opponent_team_id', teamIds).eq('status', 'accepted'),
    svc.from('matches').select('id').in('team_id', teamIds).gte('starts_at', now),
  ]);
  const rows = <T,>(r: { data: unknown }) => (r.data ?? []) as T[];
  const fixtures = [...rows<{ id: string; starts_at: string; status: string }>(home), ...rows<{ id: string; starts_at: string; status: string }>(away)].filter((f) => f.status === 'scheduled');
  const matchIds = [...new Set([...rows<{ match_id: string | null }>(posted), ...rows<{ match_id: string | null }>(taken)].map((c) => c.match_id).concat(rows<{ id: string }>(booked).map((m) => m.id)).filter((x): x is string => !!x))];
  const games = matchIds.length ? rows<{ id: string; starts_at: string; status: string }>(await svc.from('matches').select('id,starts_at,status').in('id', matchIds).gte('starts_at', now)).filter((m) => m.status !== 'cancelled') : [];
  const soonest = [...fixtures.map((f) => ({ type: 'fixture' as const, ...f })), ...games.map((m) => ({ type: 'match' as const, ...m }))]
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
    .slice(0, 5);
  const out: ChildAsk[] = [];
  for (const g of soonest) {
    // Not one that takes answers (an open game, or not their side): leave it out.
    const view = await getAvailability(svc, childId, g.type, g.id).catch(() => null);
    if (!view || view.subject.pickup || !view.me.side) continue;
    const team = view.sides.find((s) => s.side === view.me.side)?.name ?? 'Team';
    out.push({ type: g.type, id: g.id, title: view.subject.title, startsAt: view.subject.startsAt, team, answer: view.me.status });
  }
  return out;
}

export async function answerForChild(svc: SupabaseClient, guardianId: string, raw: unknown) {
  const { childId, ...answer } = z.object({ childId: z.string().uuid() }).passthrough().parse(raw);
  await guardianship(svc, guardianId, childId);
  return respondAvailability(svc, childId, availabilityResponseSchema.parse(answer));
}
