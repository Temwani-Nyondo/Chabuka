// Parent consent, asked before a school or club holds anything about a child. Two ways in: the parent opens the
// school's link, agrees and adds their child, and the school confirms it is their pupil; or the school enters a child
// from a signed paper form (orgs.ts, importRoster).
import { CONSENT_NOTICE_VERSION } from '@chabuka/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError, notifyUsers } from './actions.js';
import { ageOn, childProfilesAllowed, createChildAccount, isMinor } from './guardians.js';
import { requireApproved, requireStaff } from './orgs.js';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Give the date as year-month-day.');

/** The director, or an admin the director has confirmed as checked: they see children's names and dates of birth. */
async function requireRosterKeeper(svc: SupabaseClient, orgId: string, userId: string) {
  const role = await requireStaff(svc, orgId, userId, ['director', 'admin']);
  if (role === 'director') return;
  const { data } = await svc.from('staff_declarations').select('user_id').eq('org_id', orgId).eq('user_id', userId).maybeSingle();
  if (!data) throw new ActionError(403, 'Your director has to confirm you have been checked before you can see children.');
}

async function orgRow(svc: SupabaseClient, orgId: string) {
  const { data } = await svc.from('organisations').select('name,safeguarding_accepted_at').eq('id', orgId).maybeSingle();
  if (!data) throw new ActionError(404, 'Organisation not found.');
  return data as { name: string; safeguarding_accepted_at: string | null };
}

export async function requireAgreement(svc: SupabaseClient, orgId: string): Promise<void> {
  if (!(await orgRow(svc, orgId)).safeguarding_accepted_at) throw new ActionError(409, 'The director accepts the safeguarding rules and data agreement first, on the Players tab.');
}

export async function acceptAgreement(svc: SupabaseClient, userId: string, raw: unknown) {
  const { orgId } = z.object({ orgId: uuid }).parse(raw);
  await requireStaff(svc, orgId, userId, ['director']);
  const { error } = await svc.from('organisations').update({ safeguarding_accepted_at: new Date().toISOString(), safeguarding_accepted_by: userId }).eq('id', orgId);
  if (error) throw new ActionError(500, 'Could not save that. Try again.');
  return { accepted: true };
}

export async function createParentLink(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid, groupId: uuid.optional(), label: z.string().trim().min(1, 'Name the class or group.').max(80) }).parse(raw);
  await requireRosterKeeper(svc, input.orgId, userId);
  await requireApproved(svc, input.orgId);
  await requireAgreement(svc, input.orgId);
  if (input.groupId) {
    const { data } = await svc.from('org_groups').select('id').eq('id', input.groupId).eq('org_id', input.orgId).maybeSingle();
    if (!data) throw new ActionError(404, 'That group no longer exists.');
  }
  const code = `P-${crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
  const { error } = await svc.from('org_parent_links').insert({ code, org_id: input.orgId, group_id: input.groupId ?? null, label: input.label, created_by: userId });
  if (error) throw new ActionError(500, 'Could not make the link. Try again.');
  return { code };
}

export async function revokeParentLink(svc: SupabaseClient, userId: string, raw: unknown) {
  const { code } = z.object({ code: z.string().max(40) }).parse(raw);
  const link = await loadLink(svc, code);
  await requireRosterKeeper(svc, link.org_id, userId);
  await svc.from('org_parent_links').update({ revoked_at: new Date().toISOString() }).eq('code', code);
  return { revoked: true };
}

async function loadLink(svc: SupabaseClient, code: string) {
  const { data } = await svc.from('org_parent_links').select('code,org_id,group_id,label,revoked_at').eq('code', code).maybeSingle();
  if (!data) throw new ActionError(404, 'This link was not found.');
  return data as { code: string; org_id: string; group_id: string | null; label: string; revoked_at: string | null };
}

/** What anyone holding the link sees: the school and the class. Nothing about any child. */
export async function parentLinkPreview(svc: SupabaseClient, code: string) {
  const link = await loadLink(svc, code);
  return { state: link.revoked_at ? ('closed' as const) : ('open' as const), orgName: (await orgRow(svc, link.org_id)).name, label: link.label, version: CONSENT_NOTICE_VERSION };
}

const consentSchema = z.object({
  code: z.string().max(40),
  /** One of the parent's children already on Chabuka, or the details of a new one. */
  childId: uuid.optional(),
  child: z.object({ name: z.string().trim().min(2, 'Add your child’s name.').max(80), birthDate: date, sex: z.enum(['male', 'female']) }).optional(),
  parentBirthDate: date.optional(),
  isGuardian: z.literal(true, { message: 'Confirm you are the parent or guardian.' }),
  takePart: z.literal(true, { message: 'Taking part is needed to add your child.' }),
  publicName: z.boolean().default(false),
  photos: z.boolean().default(false),
  publicResults: z.boolean().default(false),
  liveStream: z.boolean().default(false),
});

/** The parent must be an adult with a confirmed email address. Their date of birth is asked once. */
async function requireAdultParent(svc: SupabaseClient, userId: string, birthDate: string | undefined, now: Date) {
  if (await isMinor(svc, userId, now)) throw new ActionError(403, 'A parent or guardian, 18 or over, has to do this.');
  const { data } = await svc.from('profiles').select('birth_date,birth_year').eq('id', userId).maybeSingle();
  const p = data as { birth_date?: string | null; birth_year?: number | null } | null;
  if (!p?.birth_date && !p?.birth_year) {
    if (!birthDate) throw new ActionError(400, 'Add your own date of birth.');
    if (ageOn(birthDate, now) < 18) throw new ActionError(403, 'A parent or guardian, 18 or over, has to do this.');
    await svc.from('profiles').update({ birth_date: birthDate, birth_year: Number(birthDate.slice(0, 4)) }).eq('id', userId);
  }
  const { data: u } = await svc.auth.admin.getUserById(userId);
  if (!u?.user?.email_confirmed_at) throw new ActionError(403, 'Confirm your email address first: open the link we sent you, then come back to this page.');
}

export async function giveConsent(svc: SupabaseClient, userId: string, raw: unknown, deps: { now?: Date } = {}) {
  const input = consentSchema.parse(raw);
  const now = deps.now ?? new Date();
  if (!(await childProfilesAllowed(svc, userId))) throw new ActionError(403, 'Adding children is coming soon on Chabuka.');
  const link = await loadLink(svc, input.code);
  if (link.revoked_at) throw new ActionError(409, 'This link is closed. Ask the school for a new one.');
  await requireAdultParent(svc, userId, input.parentBirthDate, now);

  const { data: mine } = await svc.from('guardianships').select('child_id').eq('guardian_id', userId);
  const mineIds = ((mine ?? []) as { child_id: string }[]).map((g) => g.child_id);
  let childId = input.childId;
  if (childId && !mineIds.includes(childId)) throw new ActionError(403, 'That child is not linked to you.');
  if (!childId) {
    if (!input.child) throw new ActionError(400, 'Add your child’s details.');
    const age = ageOn(input.child.birthDate, now);
    if (Number.isNaN(age) || age < 0 || age >= 18) throw new ActionError(400, 'Check the date of birth: a child is under 18.');
    // The same child sent twice is one child.
    const { data: existing } = mineIds.length ? await svc.from('profiles').select('id,name,birth_date').in('id', mineIds) : { data: [] };
    const same = ((existing ?? []) as { id: string; name: string | null; birth_date: string | null }[]).find((c) => (c.name ?? '').toLowerCase() === input.child!.name.toLowerCase() && c.birth_date === input.child!.birthDate);
    childId = same?.id;
    if (!childId) {
      if (mineIds.length >= 10) throw new ActionError(409, 'You can manage up to 10 children.');
      childId = await createChildAccount(svc, input.child);
      const { error } = await svc.from('guardianships').insert({ guardian_id: userId, child_id: childId, is_primary: true });
      if (error) {
        await svc.auth.admin.deleteUser(childId).catch(() => undefined);
        throw new ActionError(500, 'Could not add your child. Try again.');
      }
    }
  }

  const choices = { public_name: input.publicName, photos: input.photos, public_results: input.publicResults, live_stream: input.liveStream };
  // A parent changing their choices after the school confirmed stays confirmed.
  const { data: before } = await svc.from('child_consents').select('status').eq('org_id', link.org_id).eq('child_id', childId).maybeSingle();
  const confirmed = (before as { status?: string } | null)?.status === 'confirmed';
  if (confirmed) {
    await svc.from('child_consents').update({ guardian_id: userId, route: 'link', notice_version: CONSENT_NOTICE_VERSION, ...choices }).eq('org_id', link.org_id).eq('child_id', childId);
    await saveChoices(svc, childId, userId, choices);
    return { state: 'confirmed' as const, childId };
  }
  const { error } = await svc.from('child_consents').upsert(
    { org_id: link.org_id, child_id: childId, guardian_id: userId, group_id: link.group_id, route: 'link', notice_version: CONSENT_NOTICE_VERSION, status: 'waiting', recorded_by: userId, decided_by: null, decided_at: null, ...choices },
    { onConflict: 'org_id,child_id' },
  );
  if (error) throw new ActionError(500, 'Could not save your consent. Try again.');
  await saveChoices(svc, childId, userId, choices);
  const { data: staff } = await svc.from('org_staff').select('user_id').eq('org_id', link.org_id).in('role', ['director', 'admin']);
  await notifyUsers(((staff ?? []) as { user_id: string }[]).map((s) => s.user_id), 'pupil_waiting', { orgId: link.org_id, name: (await orgRow(svc, link.org_id)).name });
  return { state: 'waiting' as const, childId };
}

/** The choices on the child's profile are what every screen reads; each change is kept as an event. */
export async function saveChoices(svc: SupabaseClient, childId: string, givenBy: string, c: { public_name: boolean; photos: boolean; public_results: boolean; live_stream: boolean }) {
  const columns = { consent_public_name: c.public_name, consent_photos: c.photos, consent_public_results: c.public_results, consent_live_stream: c.live_stream };
  await svc.from('profiles').update(columns).eq('id', childId);
  await svc.from('consent_events').insert(Object.entries(columns).map(([field, value]) => ({ child_id: childId, given_by: givenBy, field, value })));
}

/** For the school: who is waiting, how each class is doing, and the links shared. */
export async function consentBoard(svc: SupabaseClient, userId: string, raw: unknown) {
  const { orgId } = z.object({ orgId: uuid }).parse(raw);
  await requireRosterKeeper(svc, orgId, userId);
  const [org, { data: links }, { data: consents }, { data: groups }] = await Promise.all([
    orgRow(svc, orgId),
    svc.from('org_parent_links').select('code,label,group_id,revoked_at').eq('org_id', orgId),
    svc.from('child_consents').select('id,child_id,guardian_id,group_id,route,status').eq('org_id', orgId),
    svc.from('org_groups').select('id,name,head_count').eq('org_id', orgId),
  ]);
  const rows = (consents ?? []) as { id: string; child_id: string; guardian_id: string | null; group_id: string | null; route: string; status: string }[];
  const waiting = rows.filter((r) => r.status === 'waiting');
  const ids = [...new Set(waiting.flatMap((r) => [r.child_id, ...(r.guardian_id ? [r.guardian_id] : [])]))];
  const { data: people } = ids.length ? await svc.from('profiles').select('id,name,birth_date,gender').in('id', ids) : { data: [] };
  const person = new Map(((people ?? []) as { id: string; name: string | null; birth_date: string | null; gender: string | null }[]).map((p) => [p.id, p]));
  const groupRows = (groups ?? []) as { id: string; name: string; head_count: number | null }[];
  const groupName = new Map(groupRows.map((g) => [g.id, g.name]));
  const count = (groupId: string | null, status: string) => rows.filter((r) => r.group_id === groupId && r.status === status).length;
  return {
    agreed: !!org.safeguarding_accepted_at,
    links: ((links ?? []) as { code: string; label: string; revoked_at: string | null }[]).filter((l) => !l.revoked_at).map((l) => ({ code: l.code, label: l.label })),
    waiting: waiting.map((r) => ({ id: r.id, child: person.get(r.child_id)?.name ?? '', birthDate: person.get(r.child_id)?.birth_date ?? null, sex: person.get(r.child_id)?.gender ?? null, parent: r.guardian_id ? (person.get(r.guardian_id)?.name ?? '') : '', group: r.group_id ? (groupName.get(r.group_id) ?? '') : '' })),
    progress: [...groupRows.map((g) => ({ id: g.id as string | null, name: g.name, pupils: g.head_count })), { id: null, name: 'No class', pupils: null }]
      .map((g) => ({ name: g.name, pupils: g.pupils, confirmed: count(g.id, 'confirmed'), waiting: count(g.id, 'waiting') }))
      .filter((g) => g.confirmed || g.waiting || g.pupils),
  };
}

export async function decideConsent(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ id: uuid, confirm: z.boolean() }).parse(raw);
  const { data } = await svc.from('child_consents').select('id,org_id,child_id,guardian_id,group_id,status').eq('id', input.id).maybeSingle();
  const row = data as { id: string; org_id: string; child_id: string; guardian_id: string | null; group_id: string | null; status: string } | null;
  if (!row) throw new ActionError(404, 'That request is no longer there.');
  await requireRosterKeeper(svc, row.org_id, userId);
  if (row.status !== 'waiting') throw new ActionError(409, 'This one was already answered.');
  if (input.confirm) {
    const { error } = await svc.from('org_members').upsert({ org_id: row.org_id, player_id: row.child_id, status: 'active', dob_vouched_by: userId }, { onConflict: 'org_id,player_id' });
    if (error) throw new ActionError(500, 'Could not add the pupil. Try again.');
    if (row.group_id) {
      const { data: group } = await svc.from('org_groups').select('set_id').eq('id', row.group_id).maybeSingle();
      const setId = (group as { set_id?: string } | null)?.set_id;
      const { data: already } = await svc.from('org_member_groups').select('id').eq('player_id', row.child_id).eq('group_id', row.group_id).maybeSingle();
      if (setId && !already) await svc.from('org_member_groups').insert({ org_id: row.org_id, set_id: setId, group_id: row.group_id, player_id: row.child_id });
    }
  }
  await svc.from('child_consents').update({ status: input.confirm ? 'confirmed' : 'rejected', decided_by: userId, decided_at: new Date().toISOString() }).eq('id', row.id);
  if (row.guardian_id) await notifyUsers([row.guardian_id], 'pupil_answered', { childId: row.child_id, name: (await orgRow(svc, row.org_id)).name, confirmed: input.confirm });
  return { state: input.confirm ? ('confirmed' as const) : ('rejected' as const) };
}
