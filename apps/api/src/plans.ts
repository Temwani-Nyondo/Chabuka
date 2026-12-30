// What needs a plan, and which of an organisation's teams its fee covers. The rules are in packages/shared (plans.ts and
// fees.ts); nothing here applies until fees are switched on.
import { coveredTeams, dayIn, DEFAULT_ZONE, feeStanding, INCLUDED_PLACES, planKindOf } from '@chabuka/shared';
import type { FeeStanding } from '@chabuka/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ActionError } from './actions.js';
import { z } from 'zod';
import { feesFrom } from './feesFrom.js';

type Deps = { now?: Date };

export interface OrgPlan {
  orgId: string;
  name: string;
  kind: 'organisation' | 'school';
  standing: FeeStanding;
  /** The fee year the places belong to. */
  yearKey: string;
  limit: number;
  /** Its own teams the fee covers. */
  covered: Set<string>;
  /** Teams given a place this year, and whether each is fixed. */
  placed: { teamId: string; locked: boolean }[];
}

export async function orgPlans(svc: SupabaseClient, orgIds: string[], deps: Deps = {}): Promise<Map<string, OrgPlan>> {
  const ids = [...new Set(orgIds)];
  if (!ids.length) return new Map();
  const [{ data: orgs }, { data: accounts }, { data: teams }, { data: places }] = await Promise.all([
    svc.from('organisations').select('id,name,kind,created_at').in('id', ids),
    svc.from('fee_accounts').select('org_id,paid_until').in('org_id', ids),
    svc.from('teams').select('id,org_id,created_at,group_id,shared_group_id').in('org_id', ids),
    svc.from('org_places').select('org_id,team_id,year_key,locked').in('org_id', ids),
  ]);
  const paid = new Map(((accounts ?? []) as { org_id: string; paid_until: string | null }[]).map((a) => [a.org_id, a.paid_until]));
  const own = ((teams ?? []) as { id: string; org_id: string; created_at: string; group_id: string | null; shared_group_id: string | null }[]).filter((t) => !t.group_id && !t.shared_group_id);
  const rows = (places ?? []) as { org_id: string; team_id: string; year_key: string; locked: boolean }[];
  const today = dayIn(deps.now ?? new Date(), DEFAULT_ZONE);
  // A team that has paid for itself needs no place.
  const teamIdsOwn = own.map((t) => t.id);
  const { data: selfPaid } = teamIdsOwn.length ? await svc.from('fee_accounts').select('team_id,paid_until').in('team_id', teamIdsOwn) : { data: [] };
  const paysItself = new Set(((selfPaid ?? []) as { team_id: string; paid_until: string | null }[]).filter((a) => a.paid_until && a.paid_until >= today).map((a) => a.team_id));

  return new Map(
    ((orgs ?? []) as { id: string; name: string; kind: string; created_at: string }[]).map((o) => {
      const kind = planKindOf(o.kind);
      const paidUntil = paid.get(o.id) ?? null;
      const yearKey = paidUntil ?? '1970-01-01';
      const placed = rows.filter((p) => p.org_id === o.id && p.year_key === yearKey).map((p) => ({ teamId: p.team_id, locked: p.locked }));
      const limit = INCLUDED_PLACES[kind];
      // A club or academy with a single team, that has never taken the plan, pays for that team alone.
      const single = kind === 'organisation' && !paidUntil && own.filter((t) => t.org_id === o.id).length <= 1;
      const covered = single ? new Set<string>() : coveredTeams(own.filter((t) => t.org_id === o.id && !paysItself.has(t.id)).map((t) => ({ id: t.id, createdAt: t.created_at })), placed.map((p) => p.teamId), limit);
      const standing = feeStanding({ createdAt: o.created_at, claimed: true, paidUntil }, today, feesFrom());
      return [o.id, { orgId: o.id, name: o.name, kind, standing, yearKey, limit, covered, placed }];
    }),
  );
}

/** An organisation's places, for its director or admin: which of its own teams the fee covers. */
export async function orgPlaces(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { orgId } = z.object({ orgId: z.string().uuid() }).parse(raw);
  await requirePlaceStaff(svc, orgId, userId);
  const plan = (await orgPlans(svc, [orgId], deps)).get(orgId);
  if (!plan) throw new ActionError(404, 'Organisation not found.');
  const { data } = await svc.from('teams').select('id,name,group_id,shared_group_id').eq('org_id', orgId).order('name');
  const teams = ((data ?? []) as { id: string; name: string; group_id: string | null; shared_group_id: string | null }[]).filter((t) => !t.group_id && !t.shared_group_id);
  const locked = new Set(plan.placed.filter((p) => p.locked).map((p) => p.teamId));
  // A place used by a team that has since gone stays used.
  const gone = plan.placed.filter((p) => !teams.some((t) => t.id === p.teamId)).length;
  return {
    on: !!feesFrom(),
    limit: plan.limit,
    used: plan.covered.size - [...plan.covered].filter((id) => !teams.some((t) => t.id === id)).length + gone,
    teams: teams.map((t) => ({ teamId: t.id, name: t.name, covered: plan.covered.has(t.id), locked: locked.has(t.id) })),
  };
}

/** Gives a team a place. With all places in use, `replaceTeamId` names a team that has not competed to hand its place over. */
export async function setOrgPlace(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ orgId: z.string().uuid(), teamId: z.string().uuid(), replaceTeamId: z.string().uuid().optional() }).parse(raw);
  await requirePlaceStaff(svc, input.orgId, userId);
  const plan = (await orgPlans(svc, [input.orgId], deps)).get(input.orgId);
  if (!plan) throw new ActionError(404, 'Organisation not found.');
  const { data } = await svc.from('teams').select('id,org_id,group_id,shared_group_id').eq('id', input.teamId).maybeSingle();
  const team = data as { org_id: string | null; group_id: string | null; shared_group_id: string | null } | null;
  if (!team || team.org_id !== input.orgId) throw new ActionError(404, 'That team is not part of this organisation.');
  if (team.group_id || team.shared_group_id) throw new ActionError(409, 'House and class teams are free and need no place.');
  if (plan.covered.has(input.teamId)) return { state: 'placed' as const };

  const keep = [...plan.covered];
  if (keep.length >= plan.limit || plan.placed.length >= plan.limit) {
    const out = input.replaceTeamId;
    if (!out || !plan.covered.has(out)) throw new ActionError(409, `All ${plan.limit} places are taken. Choose a team to take one from.`);
    if (plan.placed.some((p) => p.teamId === out && p.locked)) throw new ActionError(409, 'That team has competed this year, so it keeps its place.');
    await svc.from('org_places').delete().eq('org_id', input.orgId).eq('year_key', plan.yearKey).eq('team_id', out);
    keep.splice(keep.indexOf(out), 1);
  }
  // Write down who holds a place now, so the change moves only the two teams named.
  for (const teamId of [...keep, input.teamId]) {
    const { data: ok, error } = await svc.rpc('take_org_place', { p_org: input.orgId, p_year: plan.yearKey, p_team: teamId, p_limit: plan.limit, p_lock: false });
    if (error || (teamId === input.teamId && ok === false)) throw new ActionError(409, `All ${plan.limit} places are taken.`);
  }
  return { state: 'placed' as const };
}

async function requirePlaceStaff(svc: SupabaseClient, orgId: string, userId: string): Promise<void> {
  const { data } = await svc.from('org_staff').select('role').eq('org_id', orgId).eq('user_id', userId).maybeSingle();
  if (!['director', 'admin'].includes((data as { role?: string } | null)?.role ?? '')) throw new ActionError(403, "Only the organisation's director or admin sets the places.");
}

/** For things that last: leagues, seasons, school activities. Only an organisation or a school in good standing runs them. */
export async function requireCanRun(svc: SupabaseClient, orgId: string | null | undefined, doing: string, deps: Deps = {}): Promise<void> {
  if (!feesFrom()) return;
  if (!orgId) throw new ActionError(402, `An organisation or a school is needed to ${doing}. Set one up under Organisations.`);
  const plan = (await orgPlans(svc, [orgId], deps)).get(orgId);
  if (plan && !plan.standing.canEnter) throw new ActionError(402, `Pay ${plan.name}'s yearly fee to ${doing}.`);
}

/** For things that belong to a person rather than one organisation: they must run one that is in good standing. */
export async function requireRunsAnOrganisation(svc: SupabaseClient, userId: string, doing: string, deps: Deps = {}): Promise<void> {
  if (!feesFrom()) return;
  const { data } = await svc.from('org_staff').select('org_id').eq('user_id', userId).in('role', ['director', 'admin']);
  const plans = await orgPlans(svc, ((data ?? []) as { org_id: string }[]).map((r) => r.org_id), deps);
  if (![...plans.values()].some((p) => p.standing.canEnter)) throw new ActionError(402, `An organisation or a school plan is needed to ${doing}.`);
}

/** A team that has entered a competition keeps its place for the rest of the fee year. */
export async function fixPlaces(svc: SupabaseClient, teamIds: string[], deps: Deps = {}): Promise<void> {
  if (!feesFrom() || !teamIds.length) return;
  const { data } = await svc.from('teams').select('id,org_id').in('id', teamIds);
  const teams = ((data ?? []) as { id: string; org_id: string | null }[]).filter((t): t is { id: string; org_id: string } => !!t.org_id);
  const plans = await orgPlans(svc, teams.map((t) => t.org_id), deps);
  for (const t of teams) {
    const plan = plans.get(t.org_id);
    if (!plan?.covered.has(t.id)) continue;
    const { error } = await svc.rpc('take_org_place', { p_org: plan.orgId, p_year: plan.yearKey, p_team: t.id, p_limit: plan.limit, p_lock: true });
    if (error) throw new ActionError(500, 'Could not save the team’s place.');
  }
}
