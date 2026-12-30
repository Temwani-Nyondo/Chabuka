import { ageOn } from './guardians.js';
import { ActionError } from './actions.js';
import { ADULT_TEAM_FROM_AGE } from '@chabuka/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMinorProfile } from './guardians.js';
import { YOUTH_LABEL } from './orgs.js';

// Who is in a youth side at a school, club or academy is not for strangers. The database rule (can_see_roster) covers what the app reads
// directly; this is the same rule for what the API returns with the service key.

const YOUTH_KINDS = ['school', 'club', 'academy', 'college', 'university'];

export const YOUTH_NO_LINK = 'This is an under-18 team: the school or club adds its players, so it has no join link.';

/** A school's team, or a club's under-18 side. Its players come from the roster, never from a link. */
export async function isYouthSide(svc: SupabaseClient, teamId: string, now = new Date()): Promise<boolean> {
  const { data: team } = await svc.from('teams').select('org_id,category_label').eq('id', teamId).maybeSingle();
  const t = team as { org_id?: string | null; category_label?: string | null } | null;
  if (!t?.org_id) return false;
  const { data: org } = await svc.from('organisations').select('kind').eq('id', t.org_id).maybeSingle();
  const kind = (org as { kind?: string } | null)?.kind ?? '';
  if (!YOUTH_KINDS.includes(kind)) return false;
  if (kind === 'school' || YOUTH_LABEL.test(t.category_label ?? '')) return true;
  const { data: memberRows } = await svc.from('team_members').select('user_id').eq('team_id', teamId);
  const ids = ((memberRows ?? []) as { user_id: string }[]).map((m) => m.user_id);
  if (!ids.length) return false;
  const { data: people } = await svc.from('profiles').select('account_kind,birth_date,birth_year').in('id', ids);
  return ((people ?? []) as Parameters<typeof isMinorProfile>[0][]).some((p) => isMinorProfile(p, now));
}

/** True when this account must not be shown who is in the team. */
export async function rosterHidden(svc: SupabaseClient, teamId: string, userId: string, now = new Date()): Promise<boolean> {
  const { data: team } = await svc.from('teams').select('org_id').eq('id', teamId).maybeSingle();
  const orgId = (team as { org_id?: string | null } | null)?.org_id;
  if (!orgId) return false;
  const { data: org } = await svc.from('organisations').select('kind').eq('id', orgId).maybeSingle();
  if (!YOUTH_KINDS.includes((org as { kind?: string } | null)?.kind ?? '')) return false;

  const { data: memberRows } = await svc.from('team_members').select('user_id').eq('team_id', teamId);
  const ids = ((memberRows ?? []) as { user_id: string }[]).map((m) => m.user_id);
  if (!ids.length || ids.includes(userId)) return false;
  const { data: people } = await svc.from('profiles').select('account_kind,birth_date,birth_year').in('id', ids);
  if (!((people ?? []) as Parameters<typeof isMinorProfile>[0][]).some((p) => isMinorProfile(p, now))) return false;

  const [{ data: staff }, { data: child }, { data: admin }] = await Promise.all([
    svc.from('org_staff').select('user_id').eq('org_id', orgId).eq('user_id', userId).maybeSingle(),
    svc.from('guardianships').select('child_id').eq('guardian_id', userId).in('child_id', ids),
    svc.from('platform_admins').select('user_id').eq('user_id', userId).maybeSingle(),
  ]);
  return !staff && !admin && !((child ?? []) as unknown[]).length;
}

/** The teams from a search or a list that this account may be shown. */
export async function withoutHidden<T extends { id: string }>(svc: SupabaseClient, teams: T[], userId: string): Promise<T[]> {
  const hidden = await Promise.all(teams.map((t) => rosterHidden(svc, t.id, userId)));
  return teams.filter((_, i) => !hidden[i]);
}

/** First name and initial, the same shortening the public_profiles view does. */
export function shortName(name: string): string {
  const [first = '', second] = name.trim().split(/\s+/);
  return second ? `${first} ${second[0]}.` : first;
}

/**
 * The children among these people who must not be shown in full to this viewer (null is anyone at all): their short
 * name, and whether their photo is held back. A child's own account and their guardians see them as they are.
 */
export async function childMasks(svc: SupabaseClient, ids: string[], viewerId: string | null, now = new Date()): Promise<Map<string, { name: string | null; hidePhoto: boolean }>> {
  const out = new Map<string, { name: string | null; hidePhoto: boolean }>();
  if (!ids.length) return out;
  const { data } = await svc.from('profiles').select('id,name,account_kind,birth_date,birth_year,consent_public_name,consent_photos').in('id', ids);
  const minors = ((data ?? []) as ({ id: string; name: string | null; consent_public_name?: boolean; consent_photos?: boolean } & Parameters<typeof isMinorProfile>[0])[]).filter((p) => p.id !== viewerId && isMinorProfile(p, now));
  if (!minors.length) return out;
  const { data: links } = viewerId ? await svc.from('guardianships').select('child_id').eq('guardian_id', viewerId).in('child_id', minors.map((m) => m.id)) : { data: [] };
  const own = new Set(((links ?? []) as { child_id: string }[]).map((l) => l.child_id));
  for (const m of minors) {
    if (own.has(m.id)) continue;
    out.set(m.id, { name: m.consent_public_name ? null : shortName(m.name ?? '') || 'Player', hidePhoto: !m.consent_photos });
  }
  return out;
}

/** Names typed on entries (races, pool), shortened for children the viewer is not the child or guardian of. */
export async function maskedEntryNames<T extends { user_id?: string | null }>(svc: SupabaseClient, rows: T[], field: keyof T & string, viewerId: string | null): Promise<T[]> {
  const masks = await childMasks(svc, [...new Set(rows.flatMap((r) => (r.user_id ? [r.user_id] : [])))], viewerId);
  return rows.map((r) => (r.user_id && masks.get(r.user_id)?.name ? { ...r, [field]: shortName(String(r[field] ?? '')) || 'Player' } : r));
}

/**
 * Who may put an under-18 into a team. School and youth sides take players from their roster. Anywhere else, under-16s
 * may not play, and a 16 or 17 year old is added by a parent or guardian, never by themselves.
 */
export async function refuseUnlessMayJoin(svc: SupabaseClient, playerId: string, teamId: string, byGuardian: boolean, now = new Date()): Promise<void> {
  const { data } = await svc.from('profiles').select('account_kind,birth_date,birth_year').eq('id', playerId).maybeSingle();
  const p = data as Parameters<typeof isMinorProfile>[0];
  if (!isMinorProfile(p, now)) return;
  if (await isYouthSide(svc, teamId, now)) throw new ActionError(403, YOUTH_NO_LINK);
  const born = (p as { birth_date?: string | null; birth_year?: number | null } | null);
  const age = born?.birth_date ? ageOn(born.birth_date, now) : born?.birth_year ? now.getUTCFullYear() - born.birth_year : 0;
  if (age < ADULT_TEAM_FROM_AGE) throw new ActionError(403, 'Under-16s play in a youth team run by a school, club or academy that Chabuka has approved.');
  if (!byGuardian) throw new ActionError(403, 'Under 18, a parent or guardian adds you to a team. Send them the team’s invite link.');
}
