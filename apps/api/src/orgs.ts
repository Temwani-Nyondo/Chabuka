import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError, notifyUsers } from './actions.js';
import { ageOn, childProfilesAllowed, createChildAccount, isMinor } from './guardians.js';
import { checkSquadChange } from './seasons.js';

// Organisations (youth plan, phase 2): schools, clubs, academies (and associations, used in phase 4).
// Staff: director (everything, including staff), admin (roster and details), coach (teams and squads).
// The roster holds the organisation's players. Under-18s on a roster are child accounts created by the organisation
// (it vouches for their date of birth); each gets a claim link for a parent or guardian. Teams belong to the
// organisation and carry its own category label. Nothing here limits how many teams or organisations a player is in.

type Deps = { now?: Date };
export type StaffRole = 'director' | 'coach' | 'admin';
export const ORG_KINDS = ['school', 'club', 'academy', 'association', 'ngo', 'corporate', 'faith', 'community'] as const;
const CLAIM_DAYS = 60;
const STAFF_INVITE_DAYS = 14;
const MAX_ROSTER_ROWS = 500;

const appBase = () => (process.env['APP_URL'] ?? 'https://chabuka.waitapp.online').replace(/\/$/, '');
const code = (prefix: string) => `${prefix}-${randomBytes(6).toString('hex').toUpperCase()}`;
const firstName = (name: string | null | undefined) => ((name ?? '').trim().split(/\s+/)[0] || 'Someone');

export async function staffRole(svc: SupabaseClient, orgId: string, userId: string): Promise<StaffRole | null> {
  const { data } = await svc.from('org_staff').select('role').eq('org_id', orgId).eq('user_id', userId).maybeSingle();
  return ((data as { role?: StaffRole } | null)?.role ?? null) as StaffRole | null;
}

export async function requireStaff(svc: SupabaseClient, orgId: string, userId: string, roles: StaffRole[]): Promise<StaffRole> {
  const role = await staffRole(svc, orgId, userId);
  if (!role) throw new ActionError(404, 'Organisation not found.');
  if (!roles.includes(role)) throw new ActionError(403, 'Your role in this organisation cannot do that.');
  return role;
}

async function loadOrg(svc: SupabaseClient, orgId: string) {
  const { data } = await svc.from('organisations').select('*').eq('id', orgId).maybeSingle();
  if (!data) throw new ActionError(404, 'Organisation not found.');
  return data as { id: string; kind: string; name: string; area: string | null; city: string | null; logo_url: string | null; verified: boolean; review_status: string; review_note: string | null };
}

/** Children's data (rosters, parent links, teams, seasons) is only handled once Chabuka has approved the organisation. */
export async function requireApproved(svc: SupabaseClient, orgId: string): Promise<void> {
  const org = await loadOrg(svc, orgId);
  if (org.review_status === 'approved') return;
  throw new ActionError(
    403,
    org.review_status === 'rejected'
      ? `Chabuka did not approve this organisation${org.review_note ? `: ${org.review_note}` : '.'}`
      : 'Chabuka is still checking this organisation. You can set it up now; rosters, parent links and teams open once it is approved.',
  );
}

// --- organisations ------------------------------------------------------------------------------------------------
export const createOrgSchema = z.object({
  kind: z.enum(ORG_KINDS),
  name: z.string().trim().min(2, 'Add the name.').max(120),
  area: z.string().trim().max(80).optional(),
  city: z.string().trim().max(80).optional(),
});

export async function createOrg(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = createOrgSchema.parse(raw);
  if (await isMinor(svc, userId)) throw new ActionError(403, 'An adult sets up the organisation.');
  const { data, error } = await svc
    .from('organisations')
    .insert({ kind: input.kind, name: input.name, area: input.area ?? null, city: input.city ?? 'Lusaka', created_by: userId, review_status: 'pending', verified: false })
    .select('id')
    .single();
  if (error || !data) throw new ActionError(500, 'Could not create it. Try again.');
  const orgId = (data as { id: string }).id;
  await svc.from('org_staff').insert({ org_id: orgId, user_id: userId, role: 'director' });
  try {
    const { data: admins } = await svc.from('platform_admins').select('user_id');
    await notifyUsers(((admins ?? []) as { user_id: string }[]).map((a) => a.user_id), 'org_pending', { orgId, title: input.name });
  } catch {
    // the admin screen lists it anyway
  }
  return { orgId, reviewStatus: 'pending' as const };
}

export async function myOrgs(svc: SupabaseClient, userId: string) {
  const { data, error } = await svc.from('org_staff').select('org_id,role').eq('user_id', userId);
  if (error) return { orgs: [] };
  const rows = (data ?? []) as { org_id: string; role: StaffRole }[];
  if (rows.length === 0) return { orgs: [] };
  const { data: orgs } = await svc.from('organisations').select('id,kind,name,area,logo_url,verified,review_status').in('id', rows.map((r) => r.org_id));
  return {
    orgs: ((orgs ?? []) as { id: string; kind: string; name: string; area: string | null; logo_url: string | null; verified: boolean; review_status: string }[]).map((o) => ({
      ...o,
      role: rows.find((r) => r.org_id === o.id)?.role ?? 'coach',
    })),
  };
}

export async function updateOrg(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z
    .object({
      orgId: z.string().uuid(),
      name: z.string().trim().min(2).max(120).optional(),
      area: z.string().trim().max(80).optional(),
      logoUrl: z.string().url().max(500).optional(),
      about: z.string().trim().max(1000).optional(),
      website: z.string().trim().url('Enter the full web address, starting with https://').max(300).or(z.literal('')).optional(),
    })
    .parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director', 'admin']);
  const patch: Record<string, unknown> = {};
  if (input.name) patch['name'] = input.name;
  if (input.area !== undefined) patch['area'] = input.area || null;
  if (input.logoUrl) patch['logo_url'] = input.logoUrl;
  if (input.about !== undefined) patch['about'] = input.about || null;
  if (input.website !== undefined) patch['website'] = input.website || null;
  if (Object.keys(patch).length) await svc.from('organisations').update(patch).eq('id', input.orgId);
  return { updated: true };
}

/** Everything staff need on one screen: staff, the roster (with claim status), and the teams with their squads. */
export async function orgView(svc: SupabaseClient, userId: string, orgId: string, deps: Deps = {}) {
  const role = await requireStaff(svc, orgId, userId, ['director', 'admin', 'coach']);
  const now = deps.now ?? new Date();
  const org = await loadOrg(svc, orgId);
  const [{ data: staff }, { data: members }, { data: teams }] = await Promise.all([
    svc.from('org_staff').select('user_id,role,title').eq('org_id', orgId),
    svc.from('org_members').select('player_id,grade,external_ref,status,joined_at').eq('org_id', orgId),
    svc.from('teams').select('id,name,sport_id,category_label').eq('org_id', orgId),
  ]);
  const memberRows = (members ?? []) as { player_id: string; grade: string | null; external_ref: string | null; status: string }[];
  const teamRows = (teams ?? []) as { id: string; name: string; sport_id: string; category_label: string | null }[];
  const staffRows = (staff ?? []) as { user_id: string; role: StaffRole; title: string | null }[];
  const peopleIds = [...new Set([...memberRows.map((m) => m.player_id), ...staffRows.map((s) => s.user_id)])];
  const teamIds = teamRows.map((t) => t.id);
  const [{ data: people }, { data: claims }, { data: links }, { data: squads }, { data: sports }] = await Promise.all([
    peopleIds.length ? svc.from('profiles').select('id,name,birth_date,gender,account_kind,photo_url').in('id', peopleIds) : Promise.resolve({ data: [] }),
    memberRows.length ? svc.from('roster_claims').select('code,player_id,claimed_at,expires_at').eq('org_id', orgId) : Promise.resolve({ data: [] }),
    memberRows.length ? svc.from('guardianships').select('child_id').in('child_id', memberRows.map((m) => m.player_id)) : Promise.resolve({ data: [] }),
    teamIds.length ? svc.from('team_members').select('team_id,user_id,role').in('team_id', teamIds) : Promise.resolve({ data: [] }),
    svc.from('sports').select('id,name'),
  ]);
  const person = new Map(((people ?? []) as { id: string; name: string | null; birth_date: string | null; gender: string | null; account_kind: string; photo_url: string | null }[]).map((p) => [p.id, p]));
  const guardianCount = new Map<string, number>();
  for (const l of (links ?? []) as { child_id: string }[]) guardianCount.set(l.child_id, (guardianCount.get(l.child_id) ?? 0) + 1);
  const claimOf = new Map(((claims ?? []) as { code: string; player_id: string; claimed_at: string | null; expires_at: string }[]).map((c) => [c.player_id, c]));
  const squadRows = (squads ?? []) as { team_id: string; user_id: string; role: string }[];
  const sportName = new Map(((sports ?? []) as { id: string; name: string }[]).map((s) => [s.id, s.name]));
  const { data: evs } = await svc.from('competitions').select('id,name,kind,status,starts_on,visibility,category').eq('org_id', orgId);
  const events = ((evs ?? []) as { id: string; name: string; kind: string; status: string; starts_on: string | null; visibility: string | null; category: string | null }[])
    .sort((a, b) => String(b.starts_on ?? '').localeCompare(String(a.starts_on ?? '')))
    .map((e) => ({ id: e.id, name: e.name, kind: e.kind, status: e.status, startsOn: e.starts_on, visibility: e.visibility ?? 'public', category: e.category }));
  return {
    org,
    role,
    events,
    staff: staffRows.map((s) => ({ userId: s.user_id, name: person.get(s.user_id)?.name ?? 'Staff', role: s.role, title: s.title })),
    players: memberRows.map((m) => {
      const p = person.get(m.player_id);
      const claim = claimOf.get(m.player_id);
      const claimOpen = claim && !claim.claimed_at && new Date(claim.expires_at).getTime() > now.getTime();
      return {
        playerId: m.player_id,
        name: p?.name ?? '',
        birthDate: p?.birth_date ?? null,
        age: p?.birth_date ? ageOn(p.birth_date, now) : null,
        sex: p?.gender ?? null,
        grade: m.grade,
        ref: m.external_ref,
        status: m.status,
        guardians: guardianCount.get(m.player_id) ?? 0,
        claimUrl: claimOpen ? `${appBase()}/r/${claim.code}` : null,
        teams: squadRows.filter((s) => s.user_id === m.player_id).map((s) => s.team_id),
      };
    }),
    teams: teamRows.map((t) => ({
      id: t.id,
      name: t.name,
      sport: sportName.get(t.sport_id) ?? '',
      sportId: t.sport_id,
      category: t.category_label,
      squad: squadRows.filter((s) => s.team_id === t.id && s.role === 'player').map((s) => s.user_id),
      coaches: squadRows.filter((s) => s.team_id === t.id && s.role !== 'player').map((s) => s.user_id),
    })),
  };
}

// --- staff --------------------------------------------------------------------------------------------------------
export async function inviteStaff(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ orgId: z.string().uuid(), role: z.enum(['director', 'coach', 'admin']) }).parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director']);
  const now = deps.now ?? new Date();
  const c = code('S');
  const expires = new Date(now.getTime() + STAFF_INVITE_DAYS * 24 * 3600 * 1000);
  const { error } = await svc.from('staff_invites').insert({ code: c, org_id: input.orgId, role: input.role, invited_by: userId, expires_at: expires.toISOString() });
  if (error) throw new ActionError(500, 'Could not make the link. Try again.');
  return { code: c, url: `${appBase()}/org/join/${c}`, expiresAt: expires.toISOString() };
}

export async function staffInvitePreview(svc: SupabaseClient, c: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const { data } = await svc.from('staff_invites').select('org_id,role,expires_at,used_by').eq('code', c).maybeSingle();
  const row = data as { org_id: string; role: string; expires_at: string; used_by: string | null } | null;
  if (!row) return { state: 'not_found' as const };
  if (row.used_by) return { state: 'used' as const };
  if (new Date(row.expires_at).getTime() < now.getTime()) return { state: 'expired' as const };
  const org = await loadOrg(svc, row.org_id);
  return { state: 'open' as const, orgName: org.name, kind: org.kind, role: row.role };
}

export async function claimStaffInvite(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { code: c } = z.object({ code: z.string().trim().min(4).max(40) }).parse(raw);
  const now = deps.now ?? new Date();
  const { data } = await svc.from('staff_invites').select('org_id,role,expires_at,used_by').eq('code', c).maybeSingle();
  const row = data as { org_id: string; role: StaffRole; expires_at: string; used_by: string | null } | null;
  if (!row) throw new ActionError(404, 'That link was not found.');
  if (row.used_by && row.used_by !== userId) throw new ActionError(409, 'That link was already used.');
  if (new Date(row.expires_at).getTime() < now.getTime()) throw new ActionError(410, 'That link expired. Ask for a new one.');
  if (await isMinor(svc, userId, now)) throw new ActionError(403, 'Staff are adults.');
  await svc.from('org_staff').upsert({ org_id: row.org_id, user_id: userId, role: row.role }, { onConflict: 'org_id,user_id' });
  await svc.from('staff_invites').update({ used_by: userId, used_at: now.toISOString() }).eq('code', c);
  return { orgId: row.org_id, role: row.role };
}

export async function removeStaff(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: z.string().uuid(), staffUserId: z.string().uuid() }).parse(raw);
  const self = input.staffUserId === userId;
  if (!self) await requireStaff(svc, input.orgId, userId, ['director']);
  const target = await staffRole(svc, input.orgId, input.staffUserId);
  if (!target) throw new ActionError(404, 'Not on the staff.');
  if (target === 'director') {
    const { data } = await svc.from('org_staff').select('user_id').eq('org_id', input.orgId).eq('role', 'director');
    if (((data ?? []) as unknown[]).length <= 1) throw new ActionError(409, 'Add another director first: an organisation always has one.');
  }
  await svc.from('org_staff').delete().eq('org_id', input.orgId).eq('user_id', input.staffUserId);
  return { removed: true };
}

// --- charity verification ------------------------------------------------------------------------------------------
/**
 * An organisation that wants to raise money for a cause sends its registration (who registered it, the number, and a
 * photo or scan of the certificate). A Chabuka admin checks it; only a verified organisation can take donations.
 */
export async function submitCharityProof(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z
    .object({
      orgId: z.string().uuid(),
      registrar: z.string().trim().min(2, 'Say who registered it, for example the Registrar of Societies.').max(120),
      registrationNumber: z.string().trim().min(2, 'Add the registration number.').max(80),
      documentUrl: z.string().url('Add a photo or scan of the certificate.').max(500),
    })
    .parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director']);
  await requireApproved(svc, input.orgId);
  const { data } = await svc.from('organisations').select('charity_status').eq('id', input.orgId).maybeSingle();
  if ((data as { charity_status?: string } | null)?.charity_status === 'verified') throw new ActionError(409, 'Already verified.');
  await svc
    .from('organisations')
    .update({ charity_status: 'submitted', charity_registrar: input.registrar, charity_reg_number: input.registrationNumber, charity_doc_url: input.documentUrl, charity_note: null })
    .eq('id', input.orgId);
  try {
    const { data: admins } = await svc.from('platform_admins').select('user_id');
    const org = await loadOrg(svc, input.orgId);
    await notifyUsers(((admins ?? []) as { user_id: string }[]).map((a) => a.user_id), 'charity_submitted', { orgId: input.orgId, title: org.name });
  } catch {
    // the admin screen lists it anyway
  }
  return { charityStatus: 'submitted' as const };
}

/**
 * Hands the organisation to another member of staff. Only the current director can; the person must already be on the
 * staff. They become director and the person handing over becomes an admin, so nobody is left without a role.
 */
export async function transferDirector(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: z.string().uuid(), toUserId: z.string().uuid() }).parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director']);
  if (input.toUserId === userId) throw new ActionError(400, 'Pick someone else on the staff.');
  if (!(await staffRole(svc, input.orgId, input.toUserId))) throw new ActionError(404, 'They are not on the staff yet. Invite them first.');
  if (await isMinor(svc, input.toUserId)) throw new ActionError(403, 'A director must be an adult.');
  await svc.from('org_staff').update({ role: 'director' }).eq('org_id', input.orgId).eq('user_id', input.toUserId);
  await svc.from('org_staff').update({ role: 'admin' }).eq('org_id', input.orgId).eq('user_id', userId);
  const org = await loadOrg(svc, input.orgId);
  try {
    await notifyUsers([input.toUserId], 'org_director', { orgId: input.orgId, title: org.name });
  } catch {
    // best effort
  }
  return { transferred: true };
}

// --- roster -------------------------------------------------------------------------------------------------------
const rosterRowSchema = z.object({
  name: z.string().trim().min(2).max(80),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sex: z.enum(['male', 'female']),
  grade: z.string().trim().max(30).optional(),
  ref: z.string().trim().max(60).optional(),
});

/**
 * Adds players to the roster from an uploaded list. Each under-18 becomes a child account with a claim link for their
 * parent or guardian. A row matching someone already on the roster (same name and date of birth) is skipped, so the
 * same file can be uploaded again after corrections. Adults are not added here: they join with a team invite link.
 */
export async function importRoster(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ orgId: z.string().uuid(), rows: z.array(z.unknown()).min(1).max(MAX_ROSTER_ROWS) }).parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director', 'admin']);
  await requireApproved(svc, input.orgId);
  if (!(await childProfilesAllowed(svc, userId))) throw new ActionError(403, 'Rosters for under-18s are coming soon on Chabuka.');
  const now = deps.now ?? new Date();
  const { data: existing } = await svc.from('org_members').select('player_id').eq('org_id', input.orgId);
  const existingIds = ((existing ?? []) as { player_id: string }[]).map((e) => e.player_id);
  const { data: existingPeople } = existingIds.length ? await svc.from('profiles').select('id,name,birth_date').in('id', existingIds) : { data: [] };
  const seen = new Set(((existingPeople ?? []) as { name: string | null; birth_date: string | null }[]).map((p) => `${(p.name ?? '').toLowerCase()}|${p.birth_date ?? ''}`));
  const added: { playerId: string; name: string; claimUrl: string }[] = [];
  const skipped: { row: number; name: string; reason: string }[] = [];
  for (const [i, r] of input.rows.entries()) {
    const parsed = rosterRowSchema.safeParse(r);
    const label = typeof (r as { name?: unknown })?.name === 'string' ? String((r as { name: string }).name) : `Row ${i + 1}`;
    if (!parsed.success) {
      skipped.push({ row: i + 1, name: label, reason: 'Check the name, date of birth (YYYY-MM-DD) and sex (male or female).' });
      continue;
    }
    const row = parsed.data;
    const age = ageOn(row.birthDate, now);
    if (Number.isNaN(age) || age < 0) {
      skipped.push({ row: i + 1, name: row.name, reason: 'The date of birth is in the future.' });
      continue;
    }
    if (age >= 18) {
      skipped.push({ row: i + 1, name: row.name, reason: '18 or over: they join with their own account (send them a team invite link).' });
      continue;
    }
    const key = `${row.name.toLowerCase()}|${row.birthDate}`;
    if (seen.has(key)) {
      skipped.push({ row: i + 1, name: row.name, reason: 'Already on the roster.' });
      continue;
    }
    try {
      const playerId = await createChildAccount(svc, row);
      await svc.from('org_members').insert({
        org_id: input.orgId,
        player_id: playerId,
        grade: row.grade ?? null,
        external_ref: row.ref ?? null,
        status: 'active',
        dob_vouched_by: userId,
      });
      const c = code('R');
      await svc.from('roster_claims').insert({
        code: c,
        org_id: input.orgId,
        player_id: playerId,
        expires_at: new Date(now.getTime() + CLAIM_DAYS * 24 * 3600 * 1000).toISOString(),
      });
      seen.add(key);
      added.push({ playerId, name: row.name, claimUrl: `${appBase()}/r/${c}` });
    } catch {
      skipped.push({ row: i + 1, name: row.name, reason: 'Could not add. Try again.' });
    }
  }
  return { added, skipped };
}

export async function updateMember(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z
    .object({ orgId: z.string().uuid(), playerId: z.string().uuid(), grade: z.string().trim().max(30).optional(), status: z.enum(['active', 'left']).optional() })
    .parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director', 'admin']);
  const patch: Record<string, unknown> = {};
  if (input.grade !== undefined) patch['grade'] = input.grade || null;
  if (input.status) patch['status'] = input.status;
  await svc.from('org_members').update(patch).eq('org_id', input.orgId).eq('player_id', input.playerId);
  return { updated: true };
}

/** A new claim link for a pupil (the old one expired, or the parent lost it). */
export async function renewClaim(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ orgId: z.string().uuid(), playerId: z.string().uuid() }).parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director', 'admin']);
  await requireApproved(svc, input.orgId);
  const now = deps.now ?? new Date();
  const { data: m } = await svc.from('org_members').select('player_id').eq('org_id', input.orgId).eq('player_id', input.playerId).maybeSingle();
  if (!m) throw new ActionError(404, 'Not on the roster.');
  await svc.from('roster_claims').delete().eq('org_id', input.orgId).eq('player_id', input.playerId).is('claimed_at', null);
  const c = code('R');
  await svc.from('roster_claims').insert({ code: c, org_id: input.orgId, player_id: input.playerId, expires_at: new Date(now.getTime() + CLAIM_DAYS * 24 * 3600 * 1000).toISOString() });
  return { claimUrl: `${appBase()}/r/${c}` };
}

export async function rosterClaimPreview(svc: SupabaseClient, c: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const { data } = await svc.from('roster_claims').select('org_id,player_id,expires_at,claimed_at').eq('code', c).maybeSingle();
  const row = data as { org_id: string; player_id: string; expires_at: string; claimed_at: string | null } | null;
  if (!row) return { state: 'not_found' as const };
  if (row.claimed_at) return { state: 'used' as const };
  if (new Date(row.expires_at).getTime() < now.getTime()) return { state: 'expired' as const };
  const org = await loadOrg(svc, row.org_id);
  const { data: p } = await svc.from('profiles').select('name').eq('id', row.player_id).maybeSingle();
  return { state: 'open' as const, orgName: org.name, kind: org.kind, childFirstName: firstName((p as { name?: string } | null)?.name) };
}

/**
 * A parent or guardian claims their child from the school's link. They confirm the date of birth the school holds,
 * so a forwarded link alone is not enough. The first to claim becomes the main guardian; others join with a guardian
 * invite from them.
 */
export async function claimRoster(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ code: z.string().trim().min(4).max(40), birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter their date of birth.') }).parse(raw);
  const now = deps.now ?? new Date();
  const { data } = await svc.from('roster_claims').select('org_id,player_id,expires_at,claimed_at,claimed_by').eq('code', input.code).maybeSingle();
  const row = data as { org_id: string; player_id: string; expires_at: string; claimed_at: string | null; claimed_by: string | null } | null;
  if (!row) throw new ActionError(404, 'That link was not found.');
  if (row.claimed_at && row.claimed_by !== userId) throw new ActionError(409, 'This child was already claimed. Ask their parent or guardian to add you.');
  if (new Date(row.expires_at).getTime() < now.getTime()) throw new ActionError(410, 'That link expired. Ask the school or club for a new one.');
  await requireApproved(svc, row.org_id);
  if (await isMinor(svc, userId, now)) throw new ActionError(403, 'A parent or guardian claims a child.');
  const { data: p } = await svc.from('profiles').select('birth_date').eq('id', row.player_id).maybeSingle();
  if ((p as { birth_date?: string | null } | null)?.birth_date !== input.birthDate) {
    throw new ActionError(400, 'That date of birth does not match what the school or club has. Check it, or ask them to correct it.');
  }
  const { data: others } = await svc.from('guardianships').select('guardian_id').eq('child_id', row.player_id);
  const first = ((others ?? []) as unknown[]).length === 0;
  await svc
    .from('guardianships')
    .upsert({ guardian_id: userId, child_id: row.player_id, is_primary: first }, { onConflict: 'guardian_id,child_id', ignoreDuplicates: true });
  await svc.from('roster_claims').update({ claimed_by: userId, claimed_at: now.toISOString() }).eq('code', input.code);
  return { childId: row.player_id };
}

// --- teams and squads ---------------------------------------------------------------------------------------------
export const createOrgTeamSchema = z.object({
  orgId: z.string().uuid(),
  name: z.string().trim().min(2).max(80),
  sportId: z.string().uuid(),
  categoryLabel: z.string().trim().max(60).optional(),
});

export async function createOrgTeam(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = createOrgTeamSchema.parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director', 'coach']);
  await requireApproved(svc, input.orgId);
  const org = await loadOrg(svc, input.orgId);
  const { data, error } = await svc
    .from('teams')
    .insert({
      name: input.name,
      sport_id: input.sportId,
      category: 'club',
      city: org.city,
      area: org.area,
      logo_url: org.logo_url,
      created_by: userId,
      org_id: input.orgId,
      category_label: input.categoryLabel ?? null,
    })
    .select('id')
    .single();
  if (error || !data) throw new ActionError(500, 'Could not create the team. Try again.');
  const teamId = (data as { id: string }).id;
  await svc.from('team_members').insert({ team_id: teamId, user_id: userId, role: 'owner' });
  return { teamId };
}

async function orgOfTeam(svc: SupabaseClient, teamId: string): Promise<string> {
  const { data } = await svc.from('teams').select('org_id').eq('id', teamId).maybeSingle();
  const orgId = (data as { org_id?: string | null } | null)?.org_id;
  if (!orgId) throw new ActionError(404, 'That team is not part of an organisation.');
  return orgId;
}

/**
 * Picks the squad from the roster. Players must be active on this organisation's roster. In an organisation's team
 * only staff lead (owner or captain); players are always players.
 */
export async function setSquad(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z
    .object({ teamId: z.string().uuid(), add: z.array(z.string().uuid()).max(100).optional(), remove: z.array(z.string().uuid()).max(100).optional() })
    .parse(raw);
  const orgId = await orgOfTeam(svc, input.teamId);
  await requireStaff(svc, orgId, userId, ['director', 'coach']);
  const add = input.add ?? [];
  // Entered in competitions: an organiser's squad lock, and each competition's rules for the players added.
  await checkSquadChange(svc, input.teamId, add, input.remove ?? []);
  if (add.length) {
    const { data } = await svc.from('org_members').select('player_id').eq('org_id', orgId).eq('status', 'active').in('player_id', add);
    const onRoster = new Set(((data ?? []) as { player_id: string }[]).map((m) => m.player_id));
    const missing = add.filter((id) => !onRoster.has(id));
    if (missing.length) throw new ActionError(400, 'Only players on your roster can be picked.');
    await svc
      .from('team_members')
      .upsert(add.map((id) => ({ team_id: input.teamId, user_id: id, role: 'player' })), { onConflict: 'team_id,user_id', ignoreDuplicates: true });
  }
  for (const id of input.remove ?? []) {
    await svc.from('team_members').delete().eq('team_id', input.teamId).eq('user_id', id).eq('role', 'player');
  }
  return { updated: true };
}

/** Adds a staff member as a coach of the team (team captain rights: lineups, polls, entries). */
export async function addTeamCoach(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ teamId: z.string().uuid(), staffUserId: z.string().uuid() }).parse(raw);
  const orgId = await orgOfTeam(svc, input.teamId);
  await requireStaff(svc, orgId, userId, ['director', 'coach']);
  if (!(await staffRole(svc, orgId, input.staffUserId))) throw new ActionError(400, 'Add them to the staff first.');
  await svc.from('team_members').upsert({ team_id: input.teamId, user_id: input.staffUserId, role: 'captain' }, { onConflict: 'team_id,user_id' });
  return { updated: true };
}
