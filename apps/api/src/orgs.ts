import { CONSENT_NOTICE_VERSION } from '@chabuka/shared';
import { requireAgreement, saveChoices } from './consent.js';
import { isYouthSide } from './roster.js';
import { logPupilAccess } from './safeguarding.js';
import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError, joinCircle, notifyUsers } from './actions.js';
import { commit } from './lifecycle.js';
import { notes } from './notes.js';
import { ageOn, childProfilesAllowed, createChildAccount, isMinor } from './guardians.js';
import { checkSquadChange } from './seasons.js';
import { DEFAULT_COUNTRY } from '@chabuka/shared';
import { placeOf } from './place.js';
import { requireActiveTeam } from './fees.js';
import { leadSports, runsTeamForOrg } from './sportLeads.js';

// Organisations (youth plan, phase 2): schools, clubs, academies (and associations, used in phase 4).
// Staff: director (everything, including staff), admin (roster and details), coach (teams and squads).
// The roster holds the organisation's players. Under-18s on a roster are child accounts created by the organisation
// (it vouches for their date of birth); each gets a claim link for a parent or guardian. Teams belong to the
// organisation and carry its own category label. Nothing here limits how many teams or organisations a player is in.

type Deps = { now?: Date };
export type StaffRole = 'director' | 'coach' | 'admin' | 'lead';
export const ORG_KINDS = ['school', 'club', 'academy', 'association', 'ngo', 'corporate', 'faith', 'community', 'college', 'university'] as const;
const CLAIM_DAYS = 60;
const STAFF_INVITE_DAYS = 14;
const MAX_ROSTER_ROWS = 500;
const MAX_CLAIM_TRIES = 5;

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

/** Clubs and academies can start with adults while Chabuka checks them: adult teams, their circles and a join link. */
const PENDING_ADULT_KINDS = ['club', 'academy'];
/** A team label that says it is for under-18s ("U14 Girls", "Under 16", "Juniors"). */
export const YOUTH_LABEL = /\bu\s?-?\d{1,2}s?\b|\bunder[\s-]?\d{1,2}\b|\bjunior|\byouth|\bminis?\b|\bkids?\b/i;

/** Approved, or a club or academy still being checked (adults only). Rejected organisations get the refusal. */
export async function requireApprovedOrAdultStart(svc: SupabaseClient, orgId: string): Promise<{ pending: boolean }> {
  const org = await loadOrg(svc, orgId);
  if (org.review_status === 'approved') return { pending: false };
  if (org.review_status === 'pending' && PENDING_ADULT_KINDS.includes(org.kind)) return { pending: true };
  await requireApproved(svc, orgId);
  return { pending: false };
}

/** Children's data (rosters, parent links, under-18 teams, seasons) is only handled once Chabuka has approved the organisation. */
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
  /** Ticked after reading the safeguarding rules and the data agreement (organisations with children). */
  safeguardingAccepted: z.boolean().optional(),
});

export async function createOrg(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = createOrgSchema.parse(raw);
  if (await isMinor(svc, userId)) throw new ActionError(403, 'An adult sets up the organisation.');
  const { data, error } = await svc
    .from('organisations')
    .insert({ kind: input.kind, name: input.name, area: input.area ?? null, city: input.city ?? ((await placeOf(svc, 'profiles', userId)).countryCode === DEFAULT_COUNTRY ? 'Lusaka' : null), created_by: userId, review_status: 'pending', verified: false, ...(input.safeguardingAccepted ? { safeguarding_accepted_at: new Date().toISOString(), safeguarding_accepted_by: userId } : {}) })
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
  // And by email, so a club setting up on a Saturday isn't left waiting for someone to open the app.
  const { sendAdminAlert } = await import('./alerts.js');
  const { brandedEmail, esc } = await import('./emailLayout.js');
  const kindLabel = input.kind.charAt(0).toUpperCase() + input.kind.slice(1);
  const reviewUrl = `${appBase()}/admin/venues`;
  await sendAdminAlert(
    `New ${input.kind} to check: ${input.name}`,
    `${input.name} (${input.kind}${input.area ? `, ${input.area}` : ''}) was just set up on Chabuka and is waiting to be checked.\n\nReview it: ${reviewUrl}`,
    fetch,
    brandedEmail({
      preheader: `${input.name} is waiting to be checked.`,
      heading: `New ${input.kind} to check`,
      paragraphs: [
        (PENDING_ADULT_KINDS as readonly string[]).includes(input.kind)
          ? `A ${esc(input.kind)} was just set up on Chabuka. It can add adult teams and players now; under-18 teams, rosters and parent links open once you approve it.`
          : `A ${esc(input.kind)} was just set up on Chabuka. Its teams, rosters and events open once you approve it.`,
      ],
      details: [['Name', esc(input.name)], ['Type', esc(kindLabel)], ...(input.area ? [['Area', esc(input.area)] as [string, string]] : [])],
      button: { label: 'Review in admin', url: reviewUrl },
    }),
  );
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
  const role = await requireStaff(svc, orgId, userId, ['director', 'admin', 'coach', 'lead']);
  // A sport lead works with the teams of their own sports only.
  const mySports = role === 'lead' ? await leadSports(svc, orgId, userId) : null;
  // Birth dates and parent links are for whoever keeps the roster. Together they claim a child, so a coach gets neither.
  const keepsRoster = role === 'director' || role === 'admin';
  const now = deps.now ?? new Date();
  const org = await loadOrg(svc, orgId);
  const [{ data: staff }, { data: members }, { data: teams }, { data: circleRows }, { data: reqRows }] = await Promise.all([
    svc.from('org_staff').select('user_id,role,title').eq('org_id', orgId),
    svc.from('org_members').select('player_id,grade,external_ref,status,joined_at').eq('org_id', orgId),
    svc.from('teams').select('id,name,sport_id,category_label,patron_id').eq('org_id', orgId),
    svc.from('circles').select('id,name,sport_id,archived_at').eq('org_id', orgId),
    svc.from('org_join_requests').select('user_id,created_at').eq('org_id', orgId).order('created_at'),
  ]);
  const requests = (reqRows ?? []) as { user_id: string; created_at: string }[];
  const memberRows = (members ?? []) as { player_id: string; grade: string | null; external_ref: string | null; status: string }[];
  const teamRows = ((teams ?? []) as { id: string; name: string; sport_id: string; category_label: string | null; patron_id?: string | null }[]).filter((t) => !mySports || mySports.has(t.sport_id));
  const staffRows = (staff ?? []) as { user_id: string; role: StaffRole; title: string | null }[];
  const peopleIds = [...new Set([...memberRows.map((m) => m.player_id), ...staffRows.map((s) => s.user_id), ...requests.map((r) => r.user_id)])];
  const teamIds = teamRows.map((t) => t.id);
  const [{ data: people }, { data: claims }, { data: links }, { data: squads }, { data: sports }] = await Promise.all([
    peopleIds.length ? svc.from('profiles').select('id,name,birth_date,gender,account_kind,photo_url').in('id', peopleIds) : Promise.resolve({ data: [] }),
    memberRows.length ? svc.from('roster_claims').select('code,player_id,claimed_at,expires_at').eq('org_id', orgId) : Promise.resolve({ data: [] }),
    memberRows.length ? svc.from('guardianships').select('child_id').in('child_id', memberRows.map((m) => m.player_id)) : Promise.resolve({ data: [] }),
    teamIds.length ? svc.from('team_members').select('team_id,user_id,role').in('team_id', teamIds) : Promise.resolve({ data: [] }),
    svc.from('sports').select('id,name'),
  ]);
  // Anyone but the director sees children only once the director has confirmed they were checked. A school's list is all
  // children; a club's or academy's adults stay visible.
  const { data: declared } = await svc.from('staff_declarations').select('user_id').eq('org_id', orgId);
  const checked = new Set(((declared ?? []) as { user_id: string }[]).map((d) => d.user_id));
  const childIds = new Set(((people ?? []) as { id: string; account_kind: string }[]).filter((p) => p.account_kind === 'child').map((p) => p.id));
  const hasChildren = org.kind === 'school' || memberRows.some((m) => childIds.has(m.player_id));
  const awaitingCheck = hasChildren && role !== 'director' && !checked.has(userId);
  if (hasChildren && !awaitingCheck && memberRows.length) await logPupilAccess(svc, orgId, userId, now);
  const person = new Map(((people ?? []) as { id: string; name: string | null; birth_date: string | null; gender: string | null; account_kind: string; photo_url: string | null }[]).map((p) => [p.id, p]));
  const guardianCount = new Map<string, number>();
  for (const l of (links ?? []) as { child_id: string }[]) guardianCount.set(l.child_id, (guardianCount.get(l.child_id) ?? 0) + 1);
  const claimOf = new Map(((claims ?? []) as { code: string; player_id: string; claimed_at: string | null; expires_at: string }[]).map((c) => [c.player_id, c]));
  const squadRows = (squads ?? []) as { team_id: string; user_id: string; role: string }[];
  const sportName = new Map(((sports ?? []) as { id: string; name: string }[]).map((s) => [s.id, s.name]));
  const staffIds = new Set(staffRows.map((s) => s.user_id));
  // A student captain is one of the players; a member of staff marked captain is a coach.
  const studentCaptain = (s: { user_id: string; role: string }) => s.role === 'captain' && !staffIds.has(s.user_id);
  const { data: ledRows } = await svc.from('org_staff_sports').select('user_id,sport_id').eq('org_id', orgId);
  const led = (ledRows ?? []) as { user_id: string; sport_id: string }[];
  const { data: evs } = await svc.from('competitions').select('id,name,kind,status,starts_on,visibility,category').eq('org_id', orgId);
  const events = ((evs ?? []) as { id: string; name: string; kind: string; status: string; starts_on: string | null; visibility: string | null; category: string | null }[])
    .sort((a, b) => String(b.starts_on ?? '').localeCompare(String(a.starts_on ?? '')))
    .map((e) => ({ id: e.id, name: e.name, kind: e.kind, status: e.status, startsOn: e.starts_on, visibility: e.visibility ?? 'public', category: e.category }));
  return {
    org,
    role,
    events,
    /** The club's official circles, one per sport. */
    circles: ((circleRows ?? []) as { id: string; name: string; sport_id: string | null; archived_at: string | null }[])
      .filter((c) => !c.archived_at)
      .map((c) => ({ id: c.id, name: c.name, sportId: c.sport_id, sport: c.sport_id ? (sportName.get(c.sport_id) ?? '') : '' })),
    /** Adults asking to join (clubs and academies). */
    joinRequests: requests.map((r) => ({ userId: r.user_id, name: person.get(r.user_id)?.name ?? 'Player', photo: person.get(r.user_id)?.photo_url ?? null, at: r.created_at })),
    canTakeMembers: ADULT_JOIN_KINDS.includes(org.kind as (typeof ADULT_JOIN_KINDS)[number]),
    staff: staffRows.map((s) => ({ checked: s.role === 'director' || checked.has(s.user_id), userId: s.user_id, name: person.get(s.user_id)?.name ?? 'Staff', role: s.role, title: s.title, sportIds: led.filter((l) => l.user_id === s.user_id).map((l) => l.sport_id) })),
    awaitingCheck,
    players: (awaitingCheck ? memberRows.filter((m) => org.kind !== 'school' && !childIds.has(m.player_id)) : memberRows).map((m) => {
      // A sport lead picks squads from the whole roster, but only reads details for their own sports' players.
      const theirs = !mySports || squadRows.some((s) => s.user_id === m.player_id);
      const p = person.get(m.player_id);
      const claim = claimOf.get(m.player_id);
      const claimOpen = claim && !claim.claimed_at && new Date(claim.expires_at).getTime() > now.getTime();
      return {
        playerId: m.player_id,
        name: p?.name ?? '',
        birthDate: keepsRoster ? (p?.birth_date ?? null) : null,
        age: theirs && p?.birth_date ? ageOn(p.birth_date, now) : null,
        sex: theirs ? (p?.gender ?? null) : null,
        grade: m.grade,
        ref: m.external_ref,
        status: m.status,
        guardians: theirs ? (guardianCount.get(m.player_id) ?? 0) : null,
        claimUrl: keepsRoster && claimOpen ? `${appBase()}/r/${claim.code}` : null,
        teams: squadRows.filter((s) => s.user_id === m.player_id).map((s) => s.team_id),
      };
    }),
    teams: teamRows.map((t) => ({
      id: t.id,
      name: t.name,
      sport: sportName.get(t.sport_id) ?? '',
      sportId: t.sport_id,
      category: t.category_label,
      squad: squadRows.filter((s) => s.team_id === t.id && (s.role === 'player' || studentCaptain(s))).map((s) => s.user_id),
      coaches: squadRows.filter((s) => s.team_id === t.id && s.role !== 'player' && !studentCaptain(s)).map((s) => s.user_id),
      captainId: squadRows.find((s) => s.team_id === t.id && studentCaptain(s))?.user_id ?? null,
      patronId: t.patron_id ?? null,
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
  const replaced = await endStaffAccess(svc, input.orgId, input.staffUserId, target);
  return { removed: true, claimLinksReplaced: replaced };
}

/** Everything a member of staff held because of the job. Returns how many parent links had to be replaced. */
async function endStaffAccess(svc: SupabaseClient, orgId: string, staffId: string, role: StaffRole): Promise<number> {
  const now = new Date().toISOString();
  const [{ data: teams }, { data: circles }, { data: directors }] = await Promise.all([
    svc.from('teams').select('id').eq('org_id', orgId),
    svc.from('circles').select('id').eq('org_id', orgId),
    svc.from('org_staff').select('user_id').eq('org_id', orgId).eq('role', 'director'),
  ]);
  const teamIds = ((teams ?? []) as { id: string }[]).map((t) => t.id);
  const circleIds = ((circles ?? []) as { id: string }[]).map((c) => c.id);
  const heir = ((directors ?? []) as { user_id: string }[])[0]?.user_id;
  await svc.from('org_staff_sports').delete().eq('org_id', orgId).eq('user_id', staffId);
  await svc.from('staff_invites').delete().eq('org_id', orgId).eq('invited_by', staffId).is('used_by', null);
  await svc.from('invite_links').update({ revoked_at: now }).eq('created_by', staffId).eq('org_id', orgId).is('revoked_at', null);
  if (teamIds.length) {
    const { data: led } = await svc.from('team_members').select('team_id,role').eq('user_id', staffId).in('team_id', teamIds).in('role', ['owner', 'captain']);
    for (const m of (led ?? []) as { team_id: string; role: string }[]) {
      if (m.role === 'owner' && heir) await svc.from('team_members').upsert({ team_id: m.team_id, user_id: heir, role: 'owner' }, { onConflict: 'team_id,user_id' });
      await svc.from('team_members').delete().eq('team_id', m.team_id).eq('user_id', staffId);
    }
    await svc.from('invite_links').update({ revoked_at: now }).eq('created_by', staffId).in('team_id', teamIds).is('revoked_at', null);
    await svc.from('teams').update({ patron_id: null }).eq('patron_id', staffId).in('id', teamIds);
  }
  if (circleIds.length) await svc.from('circle_members').update({ role: 'member', removed_at: now }).eq('user_id', staffId).in('circle_id', circleIds);
  // Directors and admins see every unclaimed child's link and date of birth: those two together claim a child.
  if (role !== 'director' && role !== 'admin') return 0;
  const { data: open } = await svc.from('roster_claims').select('code').eq('org_id', orgId).is('claimed_at', null);
  const codes = ((open ?? []) as { code: string }[]).map((x) => x.code);
  for (const old of codes) await svc.from('roster_claims').update({ code: code('R') }).eq('code', old);
  return codes.length;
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
  const org = await loadOrg(svc, input.orgId);
  // Both roles change together: there is always exactly one person handing over and one taking over.
  await commit(svc, {
    event: { entity: 'organisations', entity_id: input.orgId, type: 'director', actor_id: userId, data: { ...notes(userId, [{ to: [input.toUserId], type: 'org_director', payload: { orgId: input.orgId, title: org.name } }]) } },
    writes: [
      { op: 'update', table: 'org_staff', where: { org_id: input.orgId, user_id: userId, role: 'director' }, set: { role: 'admin' }, expect: 1 },
      { op: 'update', table: 'org_staff', where: { org_id: input.orgId, user_id: input.toUserId }, set: { role: 'director' }, expect: 1 },
    ],
  });
  return { transferred: true };
}

// --- roster -------------------------------------------------------------------------------------------------------
const rosterRowSchema = z.object({
  name: z.string().trim().min(2).max(80),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sex: z.enum(['male', 'female']),
  grade: z.string().trim().max(30).optional(),
  ref: z.string().trim().max(60).optional(),
  /** The signed consent form the school holds. Nobody is entered without one. */
  formDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  formNumber: z.string().trim().min(1).max(40),
  publicName: z.boolean().default(false),
  photos: z.boolean().default(false),
  publicResults: z.boolean().default(false),
  liveStream: z.boolean().default(false),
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
  await requireAgreement(svc, input.orgId);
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
      skipped.push({ row: i + 1, name: label, reason: 'Check the name, date of birth (YYYY-MM-DD), sex (male or female) and the signed form’s date and number.' });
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
      const choices = { public_name: row.publicName, photos: row.photos, public_results: row.publicResults, live_stream: row.liveStream };
      await svc.from('child_consents').insert({ org_id: input.orgId, child_id: playerId, route: 'paper', paper_date: row.formDate, paper_number: row.formNumber, notice_version: CONSENT_NOTICE_VERSION, status: 'confirmed', recorded_by: userId, ...choices });
      await saveChoices(svc, playerId, userId, choices);
      const c = code('R');
      await svc.from('roster_claims').insert({
        code: c,
        org_id: input.orgId,
        player_id: playerId,
        expires_at: new Date(now.getTime() + CLAIM_DAYS * 24 * 3600 * 1000).toISOString(),
        failed_attempts: 0,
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
  await svc.from('roster_claims').insert({ code: c, org_id: input.orgId, player_id: input.playerId, expires_at: new Date(now.getTime() + CLAIM_DAYS * 24 * 3600 * 1000).toISOString(), failed_attempts: 0 });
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
  const { data } = await svc.from('roster_claims').select('org_id,player_id,expires_at,claimed_at,claimed_by,failed_attempts').eq('code', input.code).maybeSingle();
  const row = data as { org_id: string; player_id: string; expires_at: string; claimed_at: string | null; claimed_by: string | null; failed_attempts?: number } | null;
  if (!row) throw new ActionError(404, 'That link was not found.');
  if (row.claimed_at && row.claimed_by !== userId) throw new ActionError(409, 'This child was already claimed. Ask their parent or guardian to add you.');
  if (new Date(row.expires_at).getTime() < now.getTime()) throw new ActionError(410, 'That link expired. Ask the school or club for a new one.');
  await requireApproved(svc, row.org_id);
  if (await isMinor(svc, userId, now)) throw new ActionError(403, 'A parent or guardian claims a child.');
  const tries = row.failed_attempts ?? 0;
  if (!row.claimed_at) {
    if (tries >= MAX_CLAIM_TRIES) throw new ActionError(429, 'Too many wrong dates of birth were tried on this link. Ask the school or club for a new one.');
    // Counted before the date is looked at, so guesses sent all at once can't each get a free go.
    const { data: counted } = await svc.from('roster_claims').update({ failed_attempts: tries + 1 }).eq('code', input.code).eq('failed_attempts', tries).select('code');
    if (!((counted ?? []) as unknown[]).length) throw new ActionError(409, 'Try again.');
  }
  const { data: p } = await svc.from('profiles').select('birth_date').eq('id', row.player_id).maybeSingle();
  if ((p as { birth_date?: string | null } | null)?.birth_date !== input.birthDate) {
    throw new ActionError(400, 'That date of birth does not match what the school or club has. Check it, or ask them to correct it.');
  }
  const { data: others } = await svc.from('guardianships').select('guardian_id').eq('child_id', row.player_id);
  const first = ((others ?? []) as unknown[]).length === 0;
  await svc
    .from('guardianships')
    .upsert({ guardian_id: userId, child_id: row.player_id, is_primary: first }, { onConflict: 'guardian_id,child_id', ignoreDuplicates: true });
  await svc.from('roster_claims').update({ claimed_by: userId, claimed_at: now.toISOString(), failed_attempts: tries }).eq('code', input.code);
  return { childId: row.player_id };
}

// --- teams and squads ---------------------------------------------------------------------------------------------
export const createOrgTeamSchema = z.object({
  orgId: z.string().uuid(),
  name: z.string().trim().min(2).max(80),
  sportId: z.string().uuid(),
  categoryLabel: z.string().trim().max(60).optional(),
  /** A house or class team. */
  groupId: z.string().uuid().optional(),
});

export async function createOrgTeam(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = createOrgTeamSchema.parse(raw);
  await requireTeamStaff(svc, input.orgId, userId, input.sportId);
  const { pending } = await requireApprovedOrAdultStart(svc, input.orgId);
  if (pending && input.categoryLabel && YOUTH_LABEL.test(input.categoryLabel)) {
    throw new ActionError(403, 'Under-18 teams open once Chabuka has checked your club. You can add adult teams now.');
  }
  const org = await loadOrg(svc, input.orgId);
  if (input.groupId) {
    const { data: g } = await svc.from('org_groups').select('id').eq('id', input.groupId).eq('org_id', input.orgId).maybeSingle();
    if (!g) throw new ActionError(404, 'That group no longer exists.');
  }
  const { data, error } = await svc
    .from('teams')
    .insert({
      name: input.name,
      sport_id: input.sportId,
      // The team's link to the club is org_id; its kind is a squad kind, not 'club'.
      category: 'competitive',
      city: org.city,
      area: org.area,
      logo_url: org.logo_url,
      created_by: userId,
      org_id: input.orgId,
      category_label: input.categoryLabel ?? null,
      ...(input.groupId ? { group_id: input.groupId } : {}),
    })
    .select('id')
    .single();
  if (error || !data) throw new ActionError(500, 'Could not create the team. Try again.');
  const teamId = (data as { id: string }).id;
  await svc.from('team_members').insert({ team_id: teamId, user_id: userId, role: 'owner' });
  // The club's official circle for this sport takes the team in.
  const { data: oc } = await svc.from('circles').select('id').eq('org_id', input.orgId).eq('sport_id', input.sportId).maybeSingle();
  if (oc && !(await isYouthSide(svc, teamId))) await svc.from('circle_teams').upsert({ circle_id: (oc as { id: string }).id, team_id: teamId, added_by: userId }, { onConflict: 'circle_id,team_id', ignoreDuplicates: true });
  return { teamId };
}

async function orgOfTeam(svc: SupabaseClient, teamId: string): Promise<string> {
  const { data } = await svc.from('teams').select('org_id').eq('id', teamId).maybeSingle();
  const orgId = (data as { org_id?: string | null } | null)?.org_id;
  if (!orgId) throw new ActionError(404, 'That team is not part of an organisation.');
  return orgId;
}

async function sportOfTeam(svc: SupabaseClient, teamId: string): Promise<string> {
  const { data } = await svc.from('teams').select('sport_id').eq('id', teamId).maybeSingle();
  return (data as { sport_id?: string } | null)?.sport_id ?? '';
}

/** Directors and coaches run teams; a sport lead runs teams of their own sports. */
async function requireTeamStaff(svc: SupabaseClient, orgId: string, userId: string, sportId: string): Promise<void> {
  const role = await requireStaff(svc, orgId, userId, ['director', 'coach', 'lead']);
  if (role === 'lead' && !(await leadSports(svc, orgId, userId)).has(sportId)) throw new ActionError(403, 'That sport is not one you lead.');
}

/** The director gives a member of staff their sports, making them a sport lead; no sports makes them a coach again. */
export async function setSportLead(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: z.string().uuid(), staffUserId: z.string().uuid(), sportIds: z.array(z.string().uuid()).max(30) }).parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director']);
  const target = await staffRole(svc, input.orgId, input.staffUserId);
  if (target !== 'coach' && target !== 'lead') throw new ActionError(409, 'Only a coach can be made a sport lead.');
  const ids = [...new Set(input.sportIds)];
  await svc.from('org_staff_sports').delete().eq('org_id', input.orgId).eq('user_id', input.staffUserId);
  const { error } = await svc.from('org_staff').update({ role: ids.length ? 'lead' : 'coach' }).eq('org_id', input.orgId).eq('user_id', input.staffUserId);
  if (error) throw new ActionError(500, 'Could not save.');
  if (ids.length) {
    const saved = await svc.from('org_staff_sports').insert(ids.map((sport_id) => ({ org_id: input.orgId, user_id: input.staffUserId, sport_id })));
    if (saved.error) throw new ActionError(500, 'Could not save their sports.');
  }
  return { role: ids.length ? ('lead' as const) : ('coach' as const) };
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
  await requireTeamStaff(svc, orgId, userId, await sportOfTeam(svc, input.teamId));
  const add = input.add ?? [];
  // Entered in competitions: an organiser's squad lock, and each competition's rules for the players added.
  await checkSquadChange(svc, input.teamId, add, input.remove ?? []);
  if (add.length) await requireActiveTeam(svc, input.teamId, 'change its squad');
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
  await requireTeamStaff(svc, orgId, userId, await sportOfTeam(svc, input.teamId));
  if (!(await staffRole(svc, orgId, input.staffUserId))) throw new ActionError(400, 'Add them to the staff first.');
  await svc.from('team_members').upsert({ team_id: input.teamId, user_id: input.staffUserId, role: 'captain' }, { onConflict: 'team_id,user_id' });
  return { updated: true };
}

/** A college or university club is captained by one of its own students, beside its staff patron. */
export async function setClubCaptain(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ teamId: z.string().uuid(), playerId: z.string().uuid().nullable() }).parse(raw);
  const orgId = await orgOfTeam(svc, input.teamId);
  if (!(await runsTeamForOrg(svc, input.teamId, userId))) await requireStaff(svc, orgId, userId, ['director', 'admin']);
  const org = await loadOrg(svc, orgId);
  // Pupils never lead a team: under-18s have no say over anyone else's details.
  if (org.kind !== 'college' && org.kind !== 'university') throw new ActionError(409, 'Only college and university clubs have a student captain.');
  const { data } = await svc.from('team_members').select('user_id,role').eq('team_id', input.teamId);
  const squad = (data ?? []) as { user_id: string; role: string }[];
  const staff = new Set((((await svc.from('org_staff').select('user_id').eq('org_id', orgId)).data ?? []) as { user_id: string }[]).map((s) => s.user_id));
  if (input.playerId) {
    if (!squad.some((s) => s.user_id === input.playerId)) throw new ActionError(409, 'Pick someone in the squad.');
    if (await isMinor(svc, input.playerId)) throw new ActionError(409, 'A captain has to be 18 or older.');
  }
  for (const s of squad.filter((x) => x.role === 'captain' && !staff.has(x.user_id) && x.user_id !== input.playerId)) {
    await svc.from('team_members').update({ role: 'player' }).eq('team_id', input.teamId).eq('user_id', s.user_id);
  }
  if (input.playerId) await svc.from('team_members').update({ role: 'captain' }).eq('team_id', input.teamId).eq('user_id', input.playerId);
  return { updated: true };
}

// --- official circles ---------------------------------------------------------------------------------------------
/**
 * A club's official circle for one sport (one per sport: a school with football and netball has one for each). Its
 * staff run it, its teams in that sport are in it, and its adult members who play that sport join it. Wider community
 * circles are joined team by team, with "Join as a team".
 */
export async function createOrgCircle(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z
    .object({
      orgId: z.string().uuid(),
      sportId: z.string().uuid('Pick the sport'),
      name: z.string().trim().min(2).max(80).optional(),
      description: z.string().trim().max(500).optional(),
    })
    .parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director', 'admin']);
  await requireApprovedOrAdultStart(svc, input.orgId);
  const org = await loadOrg(svc, input.orgId);
  const { data: existing } = await svc.from('circles').select('id').eq('org_id', org.id).eq('sport_id', input.sportId).maybeSingle();
  if (existing) throw new ActionError(409, `${org.name} already has its circle for this sport.`);
  const { data: sport } = await svc.from('sports').select('name').eq('id', input.sportId).maybeSingle();
  const sportName = (sport as { name?: string } | null)?.name ?? '';
  const { data, error } = await svc
    .from('circles')
    .insert({
      name: input.name ?? `${org.name} ${sportName}`.trim().slice(0, 80),
      sport_id: input.sportId,
      area: org.area,
      description: input.description ?? null,
      photo_url: org.logo_url,
      privacy: 'private',
      org_id: org.id,
      created_by: userId,
    })
    .select('id')
    .single();
  if (error || !data) throw new ActionError(error?.code === '23505' ? 409 : 500, error?.code === '23505' ? 'This club already has its circle for this sport.' : 'Could not create the circle. Try again.');
  const circleId = (data as { id: string }).id;
  // Staff run it: owner (the one who made it) and admins (other directors and admins).
  const { data: staff } = await svc.from('org_staff').select('user_id,role').eq('org_id', org.id);
  for (const st of (staff ?? []) as { user_id: string; role: StaffRole }[]) {
    if (st.role === 'coach' && st.user_id !== userId) continue;
    await svc.from('circle_members').upsert({ circle_id: circleId, user_id: st.user_id }, { onConflict: 'circle_id,user_id', ignoreDuplicates: true });
    await svc.from('circle_admins').upsert({ circle_id: circleId, user_id: st.user_id, role: st.user_id === userId ? 'owner' : 'admin' });
  }
  // The club's teams in this sport, and their players the circle's rules allow (under-18s are skipped).
  const { data: teams } = await svc.from('teams').select('id').eq('org_id', org.id).eq('sport_id', input.sportId);
  for (const t of (teams ?? []) as { id: string }[]) {
    if (await isYouthSide(svc, t.id)) continue;
    await svc.from('circle_teams').upsert({ circle_id: circleId, team_id: t.id, added_by: userId }, { onConflict: 'circle_id,team_id', ignoreDuplicates: true });
    const { data: players } = await svc.from('team_members').select('user_id').eq('team_id', t.id);
    for (const p of (players ?? []) as { user_id: string }[]) await joinQuietly(svc, p.user_id, circleId);
  }
  // Adult members who play this sport.
  const { data: members } = await svc.from('org_members').select('player_id').eq('org_id', org.id).eq('status', 'active');
  const ids = ((members ?? []) as { player_id: string }[]).map((m) => m.player_id);
  if (ids.length) {
    const { data: players } = await svc.from('user_sports').select('user_id').eq('sport_id', input.sportId).in('user_id', ids);
    for (const p of (players ?? []) as { user_id: string }[]) await joinQuietly(svc, p.user_id, circleId);
  }
  return { circleId };
}

async function joinQuietly(svc: SupabaseClient, userId: string, circleId: string) {
  try {
    await joinCircle(svc, userId, circleId, 'team');
  } catch {
    // not allowed there (under 18, age band, removed before): skipped
  }
}

// --- adults joining a club ----------------------------------------------------------------------------------------
/** Clubs and academies take adult members who ask. Schools' rosters stay with their staff. */
export const ADULT_JOIN_KINDS = ['club', 'academy', 'college', 'university'] as const;

export async function requestToJoinOrg(svc: SupabaseClient, userId: string, raw: unknown) {
  const { orgId } = z.object({ orgId: z.string().uuid() }).parse(raw);
  const org = await loadOrg(svc, orgId);
  if (org.review_status !== 'approved') throw new ActionError(404, 'Organisation not found.');
  if (!ADULT_JOIN_KINDS.includes(org.kind as (typeof ADULT_JOIN_KINDS)[number])) throw new ActionError(409, `${org.name} adds its players itself.`);
  if (await isMinor(svc, userId)) throw new ActionError(403, 'Under-18s join a club through a parent or guardian, or the club adds them.');
  const { data: already } = await svc.from('org_members').select('status').eq('org_id', orgId).eq('player_id', userId).maybeSingle();
  if ((already as { status?: string } | null)?.status === 'active') return { state: 'member' as const };
  await svc.from('org_join_requests').upsert({ org_id: orgId, user_id: userId }, { onConflict: 'org_id,user_id', ignoreDuplicates: true });
  try {
    const { data: staff } = await svc.from('org_staff').select('user_id').eq('org_id', orgId).in('role', ['director', 'admin']);
    const { data: me } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
    await notifyUsers(((staff ?? []) as { user_id: string }[]).map((x) => x.user_id), 'org_join_request', { orgId, title: org.name, name: firstName((me as { name?: string | null } | null)?.name) });
  } catch {
    // the Players tab lists it anyway
  }
  return { state: 'requested' as const };
}

export async function decideOrgJoin(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: z.string().uuid(), userId: z.string().uuid(), approve: z.boolean() }).parse(raw);
  await requireStaff(svc, input.orgId, userId, ['director', 'admin']);
  const { data: req } = await svc.from('org_join_requests').select('user_id').eq('org_id', input.orgId).eq('user_id', input.userId).maybeSingle();
  if (!req) throw new ActionError(404, 'That request is no longer waiting.');
  await svc.from('org_join_requests').delete().eq('org_id', input.orgId).eq('user_id', input.userId);
  if (!input.approve) return { state: 'declined' as const };
  await addClubMember(svc, input.orgId, input.userId);
  const org = await loadOrg(svc, input.orgId);
  await notifyUsers([input.userId], 'org_join_approved', { orgId: input.orgId, title: org.name });
  return { state: 'approved' as const };
}

/** Where the person stands with a club, for its public page's button. */
export async function myOrgStanding(svc: SupabaseClient, userId: string, orgId: string) {
  const [{ data: m }, { data: r }, role] = await Promise.all([
    svc.from('org_members').select('status').eq('org_id', orgId).eq('player_id', userId).maybeSingle(),
    svc.from('org_join_requests').select('user_id').eq('org_id', orgId).eq('user_id', userId).maybeSingle(),
    staffRole(svc, orgId, userId),
  ]);
  return { member: (m as { status?: string } | null)?.status === 'active', requested: !!r, staff: role };
}

/**
 * Puts an adult on a club's roster, into the club's official circles for the sports they play, and (when given) into
 * one of the club's teams as a player. Used by approved join requests and by the club's join link.
 */
export async function addClubMember(svc: SupabaseClient, orgId: string, userId: string, teamId?: string | null) {
  await svc.from('org_members').upsert({ org_id: orgId, player_id: userId, status: 'active' }, { onConflict: 'org_id,player_id' });
  const { data: circles } = await svc.from('circles').select('id,sport_id').eq('org_id', orgId);
  const { data: theirs } = await svc.from('user_sports').select('sport_id').eq('user_id', userId);
  const plays = new Set(((theirs ?? []) as { sport_id: string }[]).map((x) => x.sport_id));
  if (teamId) {
    const { data: t } = await svc.from('teams').select('id,org_id,sport_id').eq('id', teamId).maybeSingle();
    const team = t as { id: string; org_id: string | null; sport_id: string } | null;
    if (team && team.org_id === orgId) {
      await svc.from('team_members').upsert({ team_id: team.id, user_id: userId, role: 'player' }, { onConflict: 'team_id,user_id', ignoreDuplicates: true });
      plays.add(team.sport_id);
      const { syncNewTeamMember } = await import('./circles.js');
      await syncNewTeamMember(svc, team.id, userId);
    }
  }
  for (const c of (circles ?? []) as { id: string; sport_id: string | null }[]) if (c.sport_id && plays.has(c.sport_id)) await joinQuietly(svc, userId, c.id);
}

/** Can this club take adults through a join link now (approved, or a club or academy still being checked)? */
export async function clubLinkTarget(svc: SupabaseClient, orgId: string) {
  const org = await loadOrg(svc, orgId);
  if (!(ADULT_JOIN_KINDS as readonly string[]).includes(org.kind)) throw new ActionError(409, `${org.name} adds its players itself.`);
  if (org.review_status === 'rejected') throw new ActionError(403, 'Chabuka did not approve this organisation.');
  return org;
}
