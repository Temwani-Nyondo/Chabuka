// A team that already exists joining an organisation, and a team leaving one. Both sides agree to a join. A team that
// joins has paid for itself, so it uses none of the organisation's places; one that leaves has 30 days before its fee.
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError, notifyUsers } from './actions.js';
import { teamFees } from './fees.js';
import { feesFrom } from './feesFrom.js';
import { requireApprovedOrAdultStart, requireStaff, staffRole } from './orgs.js';
import { isYouthSide } from './roster.js';

const uuid = z.string().uuid();
const pairSchema = z.object({ orgId: uuid, teamId: uuid });

type Team = { id: string; name: string; sport_id: string; org_id: string | null; group_id: string | null; shared_group_id: string | null };

async function loadTeam(svc: SupabaseClient, teamId: string): Promise<Team> {
  const { data } = await svc.from('teams').select('id,name,sport_id,org_id,group_id,shared_group_id').eq('id', teamId).maybeSingle();
  if (!data) throw new ActionError(404, 'Team not found.');
  return data as Team;
}

async function loadOrgName(svc: SupabaseClient, orgId: string): Promise<string> {
  const { data } = await svc.from('organisations').select('name').eq('id', orgId).maybeSingle();
  if (!data) throw new ActionError(404, 'Organisation not found.');
  return (data as { name: string }).name;
}

const runsTeam = async (svc: SupabaseClient, teamId: string, userId: string) => {
  const { data } = await svc.from('team_members').select('role').eq('team_id', teamId).eq('user_id', userId).maybeSingle();
  return (data as { role?: string } | null)?.role === 'owner';
};
const runsOrg = async (svc: SupabaseClient, orgId: string, userId: string) => ['director', 'admin'].includes((await staffRole(svc, orgId, userId)) ?? '');

const teamOwners = async (svc: SupabaseClient, teamId: string) => {
  const { data } = await svc.from('team_members').select('user_id').eq('team_id', teamId).eq('role', 'owner');
  return ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
};
const orgBosses = async (svc: SupabaseClient, orgId: string) => {
  const { data } = await svc.from('org_staff').select('user_id').eq('org_id', orgId).in('role', ['director', 'admin']);
  return ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
};

async function refuseUnlessItCanJoin(svc: SupabaseClient, team: Team, orgId: string): Promise<void> {
  if (team.org_id === orgId) throw new ActionError(409, 'This team is already part of that organisation.');
  if (team.org_id) throw new ActionError(409, 'This team belongs to another organisation. It has to leave that one first.');
  await requireApprovedOrAdultStart(svc, orgId);
  if (!feesFrom()) return;
  const fee = (await teamFees(svc, [team.id])).get(team.id);
  if (fee && fee.state !== 'paid' && fee.state !== 'grace') {
    throw new ActionError(402, `${team.name} joins once its yearly fee is paid. To have the organisation's fee cover a side, make the team inside the organisation.`);
  }
}

async function join(svc: SupabaseClient, team: Team, orgId: string, userId: string) {
  const { error } = await svc.from('teams').update({ org_id: orgId, left_org_at: null }).eq('id', team.id).is('org_id', null);
  if (error) throw new ActionError(500, 'Could not add the team. Try again.');
  await svc.from('org_team_requests').delete().eq('team_id', team.id);
  const { data: circle } = await svc.from('circles').select('id').eq('org_id', orgId).eq('sport_id', team.sport_id).maybeSingle();
  if (circle && !(await isYouthSide(svc, team.id))) {
    await svc.from('circle_teams').upsert({ circle_id: (circle as { id: string }).id, team_id: team.id, added_by: userId }, { onConflict: 'circle_id,team_id', ignoreDuplicates: true });
  }
  const name = await loadOrgName(svc, orgId);
  const to = [...(await teamOwners(svc, team.id)), ...(await orgBosses(svc, orgId))].filter((id) => id !== userId);
  if (to.length) await notifyUsers(to, 'org_team_joined', { teamId: team.id, teamName: team.name, orgId, name });
  return { state: 'joined' as const };
}

/** Either side asks: the team's owner, or the organisation's director or admin. Asking back is saying yes. */
export async function askOrgTeam(svc: SupabaseClient, userId: string, raw: unknown) {
  const { orgId, teamId } = pairSchema.parse(raw);
  const [team, asTeam, asOrg] = await Promise.all([loadTeam(svc, teamId), runsTeam(svc, teamId, userId), runsOrg(svc, orgId, userId)]);
  if (!asTeam && !asOrg) throw new ActionError(403, "Only the team's owner or the organisation's director or admin can do this.");
  await refuseUnlessItCanJoin(svc, team, orgId);
  if (asTeam && asOrg) return join(svc, team, orgId, userId);
  const side = asTeam ? 'team' : 'organisation';
  const { data } = await svc.from('org_team_requests').select('asked_by').eq('org_id', orgId).eq('team_id', teamId).maybeSingle();
  const waiting = data as { asked_by: string } | null;
  if (waiting && waiting.asked_by !== side) return join(svc, team, orgId, userId);
  if (waiting) return { state: 'asked' as const };
  const { error } = await svc.from('org_team_requests').insert({ org_id: orgId, team_id: teamId, asked_by: side, created_by: userId });
  if (error) throw new ActionError(500, 'Could not send the request. Try again.');
  const name = await loadOrgName(svc, orgId);
  await notifyUsers(side === 'team' ? await orgBosses(svc, orgId) : await teamOwners(svc, teamId), 'org_team_asked', { teamId, teamName: team.name, orgId, name, side });
  return { state: 'asked' as const };
}

/** Turns a request down, or takes back your own. */
export async function dropOrgTeamRequest(svc: SupabaseClient, userId: string, raw: unknown) {
  const { orgId, teamId } = pairSchema.parse(raw);
  if (!(await runsTeam(svc, teamId, userId)) && !(await runsOrg(svc, orgId, userId))) throw new ActionError(403, 'This request is not yours to answer.');
  await svc.from('org_team_requests').delete().eq('org_id', orgId).eq('team_id', teamId);
  return { state: 'dropped' as const };
}

/** Requests waiting for an organisation (its director or admin) or for a team (its owner). */
export async function orgTeamRequests(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ orgId: uuid.optional(), teamId: uuid.optional() }).refine((v) => !!v.orgId !== !!v.teamId, 'Choose a team or an organisation.').parse(raw);
  if (input.orgId) await requireStaff(svc, input.orgId, userId, ['director', 'admin']);
  else if (!(await runsTeam(svc, input.teamId!, userId))) throw new ActionError(403, "Only the team's owner sees these.");
  const base = svc.from('org_team_requests').select('org_id,team_id,asked_by,created_at');
  const { data } = await (input.orgId ? base.eq('org_id', input.orgId) : base.eq('team_id', input.teamId!));
  const rows = (data ?? []) as { org_id: string; team_id: string; asked_by: string; created_at: string }[];
  if (!rows.length) return { requests: [] };
  const [{ data: teams }, { data: orgs }] = await Promise.all([
    svc.from('teams').select('id,name').in('id', rows.map((r) => r.team_id)),
    svc.from('organisations').select('id,name').in('id', rows.map((r) => r.org_id)),
  ]);
  const names = new Map([...((teams ?? []) as { id: string; name: string }[]), ...((orgs ?? []) as { id: string; name: string }[])].map((r) => [r.id, r.name]));
  return { requests: rows.map((r) => ({ orgId: r.org_id, orgName: names.get(r.org_id) ?? '', teamId: r.team_id, teamName: names.get(r.team_id) ?? '', askedBy: r.asked_by, at: r.created_at })) };
}

/** The team's owner or the organisation ends it. House, class and under-18 sides stay with their school or club. */
export async function leaveOrganisation(svc: SupabaseClient, userId: string, raw: unknown) {
  const { teamId } = z.object({ teamId: uuid }).parse(raw);
  const team = await loadTeam(svc, teamId);
  if (!team.org_id) throw new ActionError(409, 'This team is not part of an organisation.');
  if (!(await runsTeam(svc, teamId, userId)) && !(await runsOrg(svc, team.org_id, userId))) throw new ActionError(403, "Only the team's owner or the organisation's director or admin can do this.");
  if (team.group_id || team.shared_group_id || (await isYouthSide(svc, teamId))) throw new ActionError(409, 'House, class and under-18 teams stay with their school or club.');
  const orgId = team.org_id;
  const name = await loadOrgName(svc, orgId);
  const { error } = await svc.from('teams').update({ org_id: null, patron_id: null, left_org_at: new Date().toISOString() }).eq('id', teamId).eq('org_id', orgId);
  if (error) throw new ActionError(500, 'Could not remove the team. Try again.');
  const { data: circles } = await svc.from('circles').select('id').eq('org_id', orgId);
  for (const c of (circles ?? []) as { id: string }[]) await svc.from('circle_teams').delete().eq('circle_id', c.id).eq('team_id', teamId);
  const to = [...(await teamOwners(svc, teamId)), ...(await orgBosses(svc, orgId))].filter((id) => id !== userId);
  if (to.length) await notifyUsers(to, 'org_team_left', { teamId, teamName: team.name, orgId, name });
  return { state: 'left' as const };
}
