import type { SupabaseClient } from '@supabase/supabase-js';
import { isMinorProfile } from './guardians.js';

// Who is in a youth side at a school, club or academy is not for strangers. The database rule (can_see_roster) covers what the app reads
// directly; this is the same rule for what the API returns with the service key.

const YOUTH_KINDS = ['school', 'club', 'academy', 'college', 'university'];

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
