import type { SupabaseClient } from '@supabase/supabase-js';

// Who runs an organisation's sport without being on the team. Its director runs every team; a sport lead runs the teams
// of their own sports. Read with the service client.

export async function leadSports(svc: SupabaseClient, orgId: string, userId: string): Promise<Set<string>> {
  const { data } = await svc.from('org_staff_sports').select('sport_id').eq('org_id', orgId).eq('user_id', userId);
  return new Set(((data ?? []) as { sport_id: string }[]).map((r) => r.sport_id));
}

/** True for the director of the team's organisation, the lead of the team's sport, and the club's staff patron. */
export async function runsTeamForOrg(svc: SupabaseClient, teamId: string, userId: string): Promise<boolean> {
  const { data: t } = await svc.from('teams').select('org_id,sport_id,patron_id').eq('id', teamId).maybeSingle();
  const team = t as { org_id: string | null; sport_id: string; patron_id?: string | null } | null;
  if (!team?.org_id) return false;
  const { data: s } = await svc.from('org_staff').select('role').eq('org_id', team.org_id).eq('user_id', userId).maybeSingle();
  const role = (s as { role?: string } | null)?.role;
  // A patron only counts while they are still staff.
  if (role === 'director' || (role && team.patron_id === userId)) return true;
  return role === 'lead' && (await leadSports(svc, team.org_id, userId)).has(team.sport_id);
}
