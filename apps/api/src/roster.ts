import type { SupabaseClient } from '@supabase/supabase-js';
import { isMinorProfile } from './guardians.js';

// Who is in a school's youth side is not for strangers. The database rule (can_see_roster) covers what the app reads
// directly; this is the same rule for what the API returns with the service key.

/** True when this account must not be shown who is in the team. */
export async function rosterHidden(svc: SupabaseClient, teamId: string, userId: string, now = new Date()): Promise<boolean> {
  const { data: team } = await svc.from('teams').select('org_id').eq('id', teamId).maybeSingle();
  const orgId = (team as { org_id?: string | null } | null)?.org_id;
  if (!orgId) return false;
  const { data: org } = await svc.from('organisations').select('kind').eq('id', orgId).maybeSingle();
  if ((org as { kind?: string } | null)?.kind !== 'school') return false;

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
