import type { SupabaseClient } from '@supabase/supabase-js';
import {
  claimTeamSchema,
  decideClaimSchema,
  decideMergeSchema,
  isYouthLabel,
  madeOfGames,
  mergeTeamsSchema,
  registerPlayersSchema,
  releasePlayerSchema,
  squadsOpen,
} from '@chabuka/shared';
import { z } from 'zod';
import { ActionError, notifyUsers } from './actions.js';
import { entriesOf, isEventAdmin, leadersOf, loadCompetitionV2, organisersOf } from './competitions.js';
import { isMinor } from './guardians.js';
import { applyChange, change, commit, follows, versionOf } from './lifecycle.js';
import { rateSquadPlaces } from './poolRatings.js';
import type { Write } from './lifecycle.js';
import { notes } from './notes.js';
import type { Told } from './notes.js';
import { ruleProblems, type CompetitionRules } from './seasons.js';
import { isPlatformAdmin, requireAdmin } from './venues.js';
import { requireActiveTeam } from './fees.js';
import { withoutHidden } from './roster.js';

// Teams an organiser listed before their captain came: claiming one, taking a wrong claim back, joining two records of
// the same team, and who is registered to play for a team in a competition. Every function takes the service client
// and checks who is asking first.

type Deps = { now?: Date };
const uuid = z.string().uuid();
/** How long an organiser can undo a wrong claim. After that a Chabuka admin decides. */
export const CLAIM_UNDO_DAYS = 14;

interface TeamRow {
  id: string;
  name: string;
  sport_id: string;
  created_by: string | null;
  listed_at?: string | null;
  claimed_at?: string | null;
}

async function loadTeam(svc: SupabaseClient, id: string): Promise<TeamRow> {
  const { data } = await svc.from('teams').select('*').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Team not found.');
  return data as TeamRow;
}

interface CompLite {
  id: string;
  name: string;
  organiser_id: string;
  org_id?: string | null;
  league_id?: string | null;
  status: string;
}

/** The competitions a team is or was in. */
async function competitionsOfTeam(svc: SupabaseClient, teamId: string): Promise<CompLite[]> {
  const { data: e } = await svc.from('competition_entries').select('competition_id,status').eq('team_id', teamId);
  const ids = ((e ?? []) as { competition_id: string; status: string }[]).filter((x) => x.status !== 'rejected').map((x) => x.competition_id);
  if (!ids.length) return [];
  const { data } = await svc.from('competitions').select('id,name,organiser_id,org_id,league_id,status').in('id', ids);
  return (data ?? []) as CompLite[];
}

/** Whether this person runs a competition the team is in (organisers, not scorers). */
async function runsACompetitionOf(svc: SupabaseClient, teamId: string, userId: string): Promise<boolean> {
  for (const c of await competitionsOfTeam(svc, teamId)) if (await isEventAdmin(svc, c, userId)) return true;
  return false;
}

async function platformAdmins(svc: SupabaseClient): Promise<string[]> {
  const { data } = await svc.from('platform_admins').select('user_id');
  return ((data ?? []) as { user_id: string }[]).map((x) => x.user_id);
}

async function nameOf(svc: SupabaseClient, userId: string): Promise<string> {
  const { data } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
  return ((data as { name?: string | null } | null)?.name ?? '').trim();
}

// --- Claiming ---------------------------------------------------------------------------------------------------------

/**
 * The team gets its captain: they become its owner, their own request is approved, everyone else's is answered, and any
 * other hand-over link stops working. All in one step, so a team can't end up with two people who both think it's theirs.
 */
export async function handOver(svc: SupabaseClient, teamId: string, ownerId: string, now: Date, by: { actorId: string; requestId?: string; told?: (team: TeamRow) => Told[] }): Promise<TeamRow> {
  return change(async () => {
    const version = await versionOf(svc, 'teams', teamId);
    const team = await loadTeam(svc, teamId);
    const leaders = await leadersOf(svc, [teamId]);
    if (leaders.some((u) => u !== ownerId)) throw new ActionError(409, 'This team already has a captain.');
    const { data } = await svc.from('team_claim_requests').select('id,user_id').eq('team_id', teamId).eq('status', 'pending');
    const waiting = (data ?? []) as { id: string; user_id: string }[];
    if (by.requestId && !waiting.some((r) => r.id === by.requestId)) throw new ActionError(409, 'This request was already answered.');
    const { data: member } = await svc.from('team_members').select('role').eq('team_id', teamId).eq('user_id', ownerId).maybeSingle();
    const at = now.toISOString();
    const others = waiting.filter((r) => r.user_id !== ownerId);
    await commit(svc, {
      checks: [{ table: 'teams', id: teamId, version, touch: true }],
      event: {
        entity: 'teams',
        entity_id: teamId,
        type: 'claimed',
        actor_id: by.actorId,
        data: {
          teamId,
          userId: ownerId,
          ...notes(null, [{ to: others.map((r) => r.user_id), type: 'team_claim_answered', payload: { teamId, teamName: team.name, approved: false } }, ...(by.told?.(team) ?? [])]),
        },
      },
      writes: [
        member
          ? { op: 'update', table: 'team_members', where: { team_id: teamId, user_id: ownerId }, set: { role: 'owner' }, expect: 1 }
          : { op: 'insert', table: 'team_members', row: { team_id: teamId, user_id: ownerId, role: 'owner' } },
        { op: 'update', table: 'teams', where: { id: teamId }, set: { created_by: ownerId, claimed_at: at } },
        ...waiting.map((r) => ({
          op: 'update' as const,
          table: 'team_claim_requests',
          where: { id: r.id, status: 'pending' },
          set: { status: r.user_id === ownerId ? 'approved' : 'declined', decided_at: at, ...(by.actorId === ownerId ? {} : { decided_by: by.actorId }) },
          expect: 1,
        })),
        { op: 'update', table: 'invite_links', where: { team_id: teamId, captain_claim: true, claimed_by: null }, set: { revoked_at: at } },
      ],
    });
    return team;
  });
}

// Whoever takes the team over joins its circles, and their own typed name in its squads becomes theirs.
follows('teams:claimed', [
  { name: 'circles', run: async (svc, e) => (await import('./circles.js')).syncNewTeamMember(svc, String(e.data['teamId']), String(e.data['userId'])) },
  { name: 'squad name', run: (svc, e) => linkSquadName(svc, String(e.data['teamId']), String(e.data['userId'])) },
]);

/** A player who joins takes over their own name in the team's typed squads, when exactly one entry matches it. */
export async function linkSquadName(svc: SupabaseClient, teamId: string, userId: string): Promise<void> {
  const { data } = await svc.from('competition_squads').select('id,competition_id,player_name').eq('team_id', teamId).is('user_id', null).is('released_at', null);
  const typed = (data ?? []) as { id: string; competition_id: string; player_name: string }[];
  if (!typed.length) return;
  const clean = (s: string) => s.toLowerCase().replace(/[^\p{L}\s]/gu, '').replace(/\s+/g, ' ').trim();
  const mine = clean(await nameOf(svc, userId));
  if (!mine) return;
  for (const comp of new Set(typed.map((t) => t.competition_id))) {
    const hits = typed.filter((t) => t.competition_id === comp && clean(t.player_name) === mine);
    if (hits.length !== 1) continue;
    await svc.from('competition_squads').update({ user_id: userId }).eq('id', hits[0]!.id);
    await rateSquadPlaces(svc, [hits[0]!.id]);
  }
}

/** "This is my team": the organiser who listed it decides. */
export async function requestClaim(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = claimTeamSchema.parse(raw);
  const now = deps.now ?? new Date();
  const team = await loadTeam(svc, input.teamId);
  if (await isMinor(svc, userId, now)) throw new ActionError(403, 'An adult has to claim a team.');
  if ((await leadersOf(svc, [team.id])).length) throw new ActionError(409, 'This team already has a captain. Ask them for an invite.');
  const { data: open } = await svc.from('team_claim_requests').select('id').eq('team_id', team.id).eq('user_id', userId).eq('status', 'pending').maybeSingle();
  if (open) return { state: 'pending' as const };
  const { error } = await svc.from('team_claim_requests').insert({ team_id: team.id, user_id: userId, message: input.message || null, status: 'pending', created_at: now.toISOString() });
  if (error) throw new ActionError(500, 'Could not send the request. Try again.');
  const comps = (await competitionsOfTeam(svc, team.id)).sort((a, b) => Number(b.status === 'live') - Number(a.status === 'live'));
  const people = [...new Set((await Promise.all(comps.map((c) => organisersOf(svc, c)))).flat())];
  await notifyUsers((people.length ? people : await platformAdmins(svc)).filter((u) => u !== userId), 'team_claim_requested', {
    teamId: team.id,
    teamName: team.name,
    person: await nameOf(svc, userId),
    leagueId: comps.find((c) => c.league_id)?.league_id ?? null,
  });
  return { state: 'pending' as const };
}

export async function decideClaim(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = decideClaimSchema.parse(raw);
  const now = deps.now ?? new Date();
  const { data } = await svc.from('team_claim_requests').select('*').eq('id', input.requestId).maybeSingle();
  const r = data as { id: string; team_id: string; user_id: string; status: string } | null;
  if (!r) throw new ActionError(404, 'Request not found.');
  if (!(await isPlatformAdmin(svc, userId)) && !(await runsACompetitionOf(svc, r.team_id, userId))) throw new ActionError(403, 'Only an organiser of a competition this team is in can decide.');
  if (r.status !== 'pending') throw new ActionError(409, 'This request was already answered.');
  const team = await loadTeam(svc, r.team_id);
  if (!input.approve) {
    await change(() =>
      commit(svc, {
        event: { entity: 'teams', entity_id: team.id, type: 'claim_declined', actor_id: userId, data: notes(null, [{ to: [r.user_id], type: 'team_claim_answered', payload: { teamId: team.id, teamName: team.name, approved: false } }]) },
        writes: [{ op: 'update', table: 'team_claim_requests', where: { id: r.id, status: 'pending' }, set: { status: 'declined', decided_by: userId, decided_at: now.toISOString() }, expect: 1 }],
      }),
    1);
    return { state: 'declined' as const };
  }
  if ((await leadersOf(svc, [team.id])).length) throw new ActionError(409, 'This team already has a captain.');
  await handOver(svc, team.id, r.user_id, now, { actorId: userId, requestId: r.id, told: (t) => [{ to: [r.user_id], type: 'team_claim_answered', payload: { teamId: t.id, teamName: t.name, approved: true } }] });
  return { state: 'approved' as const };
}

/**
 * Take a wrong claim back. The league's organiser can for 14 days after the claim; a Chabuka admin at any time (also
 * for a captain who left for good). Players stay; the team waits for its real captain again.
 */
export async function reverseClaim(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { teamId } = z.object({ teamId: uuid }).parse(raw);
  const now = deps.now ?? new Date();
  const team = await loadTeam(svc, teamId);
  const admin = await isPlatformAdmin(svc, userId);
  if (!admin) {
    if (!(await runsACompetitionOf(svc, teamId, userId))) throw new ActionError(403, 'Only an organiser of a competition this team is in can do that.');
    if (!team.listed_at || !team.claimed_at) throw new ActionError(409, 'This team was made by its own captain. Ask Chabuka to help.');
    if (now.getTime() - new Date(team.claimed_at).getTime() > CLAIM_UNDO_DAYS * 86_400_000) throw new ActionError(409, `A claim can be undone for ${CLAIM_UNDO_DAYS} days. Ask Chabuka to help.`);
  }
  await change(async () => {
    const version = await versionOf(svc, 'teams', teamId);
    const leaders = await leadersOf(svc, [teamId]);
    if (!leaders.length) throw new ActionError(409, 'Nobody has claimed this team.');
    await commit(svc, {
      checks: [{ table: 'teams', id: teamId, version, touch: true }],
      event: { entity: 'teams', entity_id: teamId, type: 'claim_reversed', actor_id: userId, data: notes(userId, [{ to: leaders, type: 'team_claim_reversed', payload: { teamId, teamName: team.name } }]) },
      writes: [
        { op: 'delete', table: 'team_members', where: { team_id: teamId, user_id: leaders } },
        { op: 'update', table: 'invite_links', where: { team_id: teamId, revoked_at: null }, set: { revoked_at: now.toISOString() } },
        { op: 'update', table: 'teams', where: { id: teamId }, set: { claimed_at: null, listed_at: team.listed_at ?? now.toISOString(), created_by: userId } },
      ],
    });
  });
  return { state: 'reversed' as const };
}

/** What the team page needs to know about claiming. */
export async function teamClaimState(svc: SupabaseClient, userId: string, teamId: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const team = await loadTeam(svc, teamId);
  const leaders = await leadersOf(svc, [teamId]);
  const comps = await competitionsOfTeam(svc, teamId);
  const { data: mine } = await svc.from('team_claim_requests').select('status').eq('team_id', teamId).eq('user_id', userId).eq('status', 'pending').maybeSingle();
  const runs = await runsACompetitionOf(svc, teamId, userId);
  const fresh = !!team.claimed_at && now.getTime() - new Date(team.claimed_at).getTime() <= CLAIM_UNDO_DAYS * 86_400_000;
  return {
    claimed: leaders.length > 0,
    requested: !!mine,
    runsCompetition: runs,
    canUndoClaim: leaders.length > 0 && ((runs && !!team.listed_at && fresh && !leaders.includes(userId)) || (await isPlatformAdmin(svc, userId))),
    competitions: comps.filter((c) => c.status !== 'cancelled').map((c) => ({ id: c.id, name: c.name, status: c.status, leagueId: c.league_id ?? null })),
  };
}

/** Teams by name, for someone adding theirs: whether it is waiting for its captain, and how people join it. No player names. */
export async function findTeams(svc: SupabaseClient, userId: string, search: string) {
  // Wildcard characters are dropped before the length check, so they can't be used to list every team.
  const wanted = search.replace(/[%_\\]/g, '').trim().toLowerCase();
  if (wanted.length < 2) return { teams: [] };
  const { data } = await svc.from('teams').select('id,name,area,logo_url,sport_id,listed_at,claimed_at,join_policy').ilike('name', `%${wanted}%`).limit(25);
  const found = (data ?? []) as { id: string; name: string; area: string | null; logo_url: string | null; sport_id: string; listed_at: string | null; claimed_at: string | null; join_policy: string | null }[];
  const rows = await withoutHidden(svc, found, userId);
  if (!rows.length) return { teams: [] };
  const { data: mine } = await svc.from('team_members').select('team_id').eq('user_id', userId);
  const inAlready = new Set(((mine ?? []) as { team_id: string }[]).map((m) => m.team_id));
  return {
    teams: rows.map((t) => ({ id: t.id, name: t.name, area: t.area, logoUrl: t.logo_url ?? null, sportId: t.sport_id, unclaimed: !!t.listed_at && !t.claimed_at, joinPolicy: t.join_policy ?? 'invite', member: inAlready.has(t.id) })),
  };
}

// --- Two records of one team ---------------------------------------------------------------------------------------------

export async function requestMerge(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = mergeTeamsSchema.parse(raw);
  const [keep, drop] = [await loadTeam(svc, input.keepTeamId), await loadTeam(svc, input.dropTeamId)];
  for (const t of [keep, drop]) if (!(await leadersOf(svc, [t.id])).includes(userId)) throw new ActionError(403, `Claim ${t.name} first: only the captain of both teams can ask.`);
  if (keep.sport_id !== drop.sport_id) throw new ActionError(409, 'These teams play different sports.');
  const both = new Set((await competitionsOfTeam(svc, keep.id)).map((c) => c.id));
  const dropComps = await competitionsOfTeam(svc, drop.id);
  const clash = dropComps.find((c) => both.has(c.id));
  if (clash) throw new ActionError(409, `Both teams are in ${clash.name}, so they can't be one team.`);
  const { data: open } = await svc.from('team_merges').select('id').eq('keep_team_id', keep.id).eq('drop_team_id', drop.id).eq('status', 'pending').maybeSingle();
  if (open) return { state: 'pending' as const };
  const { error } = await svc.from('team_merges').insert({ keep_team_id: keep.id, drop_team_id: drop.id, keep_name: keep.name, drop_name: drop.name, requested_by: userId, status: 'pending', created_at: new Date().toISOString() });
  if (error) throw new ActionError(500, 'Could not send the request. Try again.');
  await notifyUsers(await platformAdmins(svc), 'team_merge_requested', { keepName: keep.name, dropName: drop.name });
  return { state: 'pending' as const };
}

/** Chabuka admins: merges waiting. */
export async function pendingMerges(svc: SupabaseClient, userId: string) {
  await requireAdmin(svc, userId);
  const { data } = await svc.from('team_merges').select('*').eq('status', 'pending');
  const rows = (data ?? []) as { id: string; keep_name: string; drop_name: string; keep_team_id: string | null; drop_team_id: string | null; requested_by: string | null; created_at: string }[];
  return {
    merges: await Promise.all(
      rows.map(async (m) => ({ id: m.id, keepName: m.keep_name, dropName: m.drop_name, keepTeamId: m.keep_team_id, dropTeamId: m.drop_team_id, askedBy: m.requested_by ? await nameOf(svc, m.requested_by) : '', at: m.created_at })),
    ),
  };
}

export async function decideMerge(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = decideMergeSchema.parse(raw);
  await requireAdmin(svc, userId);
  const at = (deps.now ?? new Date()).toISOString();
  const { data } = await svc.from('team_merges').select('*').eq('id', input.mergeId).maybeSingle();
  const m = data as { id: string; keep_team_id: string | null; drop_team_id: string | null; keep_name: string; drop_name: string; requested_by: string | null; status: string } | null;
  if (!m) throw new ActionError(404, 'Request not found.');
  if (m.status !== 'pending') throw new ActionError(409, 'This was already decided.');
  if (!input.approve) {
    await svc.from('team_merges').update({ status: 'declined', decided_by: userId, decided_at: at }).eq('id', m.id).eq('status', 'pending');
    await notifyUsers([m.requested_by], 'team_merge_answered', { approved: false, keepName: m.keep_name, dropName: m.drop_name, teamId: m.keep_team_id });
    return { state: 'declined' as const };
  }
  if (!m.keep_team_id || !m.drop_team_id) throw new ActionError(409, 'One of these teams no longer exists.');
  const organisers = [...new Set((await Promise.all((await competitionsOfTeam(svc, m.drop_team_id)).map((c) => organisersOf(svc, c)))).flat())];
  const { error } = await svc.rpc('merge_teams', { keep_id: m.keep_team_id, drop_id: m.drop_team_id });
  if (error) throw new ActionError(409, error.message || 'Could not merge the teams.');
  await svc.from('team_merges').update({ status: 'merged', decided_by: userId, decided_at: at }).eq('id', m.id);
  await notifyUsers([...new Set([m.requested_by, ...organisers])], 'team_merge_answered', { approved: true, keepName: m.keep_name, dropName: m.drop_name, teamId: m.keep_team_id });
  return { state: 'merged' as const };
}

// --- Registered squads ------------------------------------------------------------------------------------------------------

interface SquadRow {
  id: string;
  competition_id: string;
  team_id: string;
  user_id: string | null;
  player_name: string;
  registered_at: string;
  released_at: string | null;
}

/** Who may change a team's squad in a competition: its captain, or the organiser while nobody has claimed the team. */
async function squadAccess(svc: SupabaseClient, competitionId: string, teamId: string, userId: string) {
  const c = await loadCompetitionV2(svc, competitionId);
  const entry = (await entriesOf(svc, c.id)).find((e) => e.team_id === teamId && (e.status === 'approved' || e.status === 'pending'));
  if (!entry) throw new ActionError(404, 'That team is not in this competition.');
  const leaders = await leadersOf(svc, [teamId]);
  const organiser = await isEventAdmin(svc, c, userId);
  return { c, claimed: leaders.length > 0, captain: leaders.includes(userId), organiser };
}

export async function getSquad(svc: SupabaseClient, userId: string, competitionId: string, teamId: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const { c, claimed, captain, organiser } = await squadAccess(svc, competitionId, teamId, userId);
  const { data: member } = await svc.from('team_members').select('role').eq('team_id', teamId).eq('user_id', userId).maybeSingle();
  // Names are for the team and the organisers. Followers see team names only.
  if (!member && !organiser) throw new ActionError(403, 'Squads are shown to the team and the organisers.');
  const { data } = await svc.from('competition_squads').select('*').eq('competition_id', competitionId).eq('team_id', teamId);
  const rows = (data ?? []) as SquadRow[];
  const rules = (c.rules ?? null) as CompetitionRules | null;
  const open = squadsOpen(rules, now);
  const youth = await isYouthTeam(svc, c, teamId);
  const canEdit = (captain && open) || (organiser && !claimed);
  let choices: { id: string; name: string }[] = [];
  if (claimed && (canEdit || captain || organiser)) {
    const { data: mem } = await svc.from('team_members').select('user_id').eq('team_id', teamId);
    const ids = ((mem ?? []) as { user_id: string }[]).map((m) => m.user_id).filter((id) => !rows.some((r) => r.user_id === id && !r.released_at));
    const { data: ps } = ids.length ? await svc.from('profiles').select('id,name').in('id', ids) : { data: [] };
    choices = ((ps ?? []) as { id: string; name: string | null }[]).map((p) => ({ id: p.id, name: p.name ?? 'Player' }));
  }
  const view = (r: SquadRow) => ({ id: r.id, name: r.player_name, userId: r.user_id, since: r.registered_at, until: r.released_at });
  return {
    players: rows.filter((r) => !r.released_at).map(view).sort((a, b) => a.name.localeCompare(b.name)),
    left: rows.filter((r) => r.released_at).map(view),
    choices: canEdit ? choices : [],
    claimed,
    canEdit,
    // Matches made of games name their players, so a captain can add someone who isn't on Chabuka yet.
    canTypeNames: !youth && ((organiser && !claimed) || (canEdit && madeOfGames(c))),
    // Typed names that belong to someone now in the team can be given to them, games and all.
    canLink: claimed ? captain || organiser : false,
    members: claimed && (captain || organiser) ? choices : [],
    youth,
    open,
    lockAt: rules?.squadLockAt ?? null,
    windows: rules?.windows ?? [],
    min: rules?.minSquad ?? null,
    max: rules?.maxSquad ?? null,
  };
}

async function isYouthTeam(svc: SupabaseClient, c: { name: string; category?: string | null; division_name?: string | null; rules?: unknown }, teamId: string): Promise<boolean> {
  const team = await loadTeam(svc, teamId);
  const rules = (c.rules ?? {}) as CompetitionRules;
  return isYouthLabel(team.name, c.name, c.division_name) || c.category === 'school' || !!rules.bornOnOrAfter || !!rules.grades?.length;
}

export async function registerPlayers(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = registerPlayersSchema.parse(raw);
  const now = deps.now ?? new Date();
  const { c, claimed, captain, organiser } = await squadAccess(svc, input.competitionId, input.teamId, userId);
  if (!captain && !(organiser && !claimed)) throw new ActionError(403, claimed ? 'The team’s captain registers its players.' : 'Only the organiser can add players to this team.');
  const rules = (c.rules ?? {}) as CompetitionRules;
  if (captain) await requireActiveTeam(svc, input.teamId, 'change its squad', deps);
  if (captain && !squadsOpen(rules, now)) throw new ActionError(409, 'Squads are locked for this league. Ask the organiser about the next transfer window.');
  if (input.names.length) {
    if (claimed && !madeOfGames(c)) throw new ActionError(409, 'Invite players to the team instead of typing their names.');
    if (await isYouthTeam(svc, c, input.teamId)) throw new ActionError(409, 'Player names can’t be typed in for under-18 teams.');
  }
  return addToSquad(svc, c, input.teamId, input.playerIds, input.names, userId, now);
}

/** Players named in a match who were not registered yet. The captain's own squad rules apply; the organiser can add anyone in the team. */
export async function registerMembers(svc: SupabaseClient, competitionId: string, teamId: string, userIds: string[], by: string, opts: { organiser: boolean; now?: Date }) {
  const now = opts.now ?? new Date();
  const c = await loadCompetitionV2(svc, competitionId);
  if (!opts.organiser && !squadsOpen((c.rules ?? {}) as CompetitionRules, now)) throw new ActionError(409, 'Squads are locked, so only registered players can play. Ask the organiser.');
  return addToSquad(svc, c, teamId, userIds, [], by, now);
}

async function addToSquad(svc: SupabaseClient, c: Awaited<ReturnType<typeof loadCompetitionV2>>, teamId: string, wantedIds: string[], wantedNames: string[], userId: string, now: Date) {
  const rules = (c.rules ?? {}) as CompetitionRules;
  const { data } = await svc.from('competition_squads').select('*').eq('competition_id', c.id).eq('team_id', teamId).is('released_at', null);
  const current = (data ?? []) as SquadRow[];
  const playerIds = [...new Set(wantedIds)].filter((id) => !current.some((r) => r.user_id === id));
  const names = [...new Map(wantedNames.map((n) => [n.toLowerCase(), n])).values()].filter((n) => !current.some((r) => r.player_name.toLowerCase() === n.toLowerCase()));
  if (!playerIds.length && !names.length) return { added: 0 };
  if (rules.maxSquad && current.length + playerIds.length + names.length > rules.maxSquad) throw new ActionError(409, `Squads can have at most ${rules.maxSquad} players. ${current.length} are registered.`);
  const rows: Record<string, unknown>[] = names.map((n) => ({ player_name: n, user_id: null }));
  if (playerIds.length) {
    const { data: mem } = await svc.from('team_members').select('user_id').eq('team_id', teamId).in('user_id', playerIds);
    if (((mem ?? []) as unknown[]).length !== playerIds.length) throw new ActionError(409, 'Only players in your team can be registered.');
    // Ages, categories and "one team per player" are this competition's own rules; the squad size is checked above.
    const { data: place } = await svc.from('competitions').select('season_id,zone_id').eq('id', c.id).maybeSingle();
    const { season_id = null, zone_id = null } = (place ?? {}) as { season_id?: string | null; zone_id?: string | null };
    const problems = await ruleProblems(svc, { id: c.id, season_id, zone_id, league_id: c.league_id ?? null, rules: { ...rules, minSquad: undefined, maxSquad: undefined } }, teamId, playerIds, { now });
    if (problems.length) throw new ActionError(409, problems.slice(0, 6).join(' '));
    const { data: ps } = await svc.from('profiles').select('id,name').in('id', playerIds);
    const fullName = (n: string | null | undefined) => ((n ?? '').trim().length >= 2 ? (n as string).trim().slice(0, 80) : 'Player');
    const named = new Map(((ps ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name]));
    rows.push(...playerIds.map((id) => ({ player_name: fullName(named.get(id)), user_id: id })));
  }
  const { error } = await svc.from('competition_squads').insert(rows.map((r) => ({ ...r, competition_id: c.id, team_id: teamId, registered_by: userId, registered_at: now.toISOString(), released_at: null })));
  if (error) throw new ActionError(500, 'Could not register the players. Try again.');
  return { added: rows.length };
}

/**
 * "This name is them": a typed name becomes a member's own place, with every game played under it. The captain says so, or
 * the organiser. Someone already registered under their account keeps that place, and the games move to it.
 */
export async function linkSquadPlayer(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ squadId: uuid, userId: uuid }).parse(raw);
  const now = deps.now ?? new Date();
  const { data } = await svc.from('competition_squads').select('*').eq('id', input.squadId).maybeSingle();
  const row = data as SquadRow | null;
  if (!row) throw new ActionError(404, 'That name is not in the squad.');
  if (row.user_id) throw new ActionError(409, 'That name already belongs to someone.');
  const { c, captain, organiser } = await squadAccess(svc, row.competition_id, row.team_id, userId);
  if (!captain && !organiser) throw new ActionError(403, 'Only the captain or the organiser can do that.');
  const { data: member } = await svc.from('team_members').select('user_id').eq('team_id', row.team_id).eq('user_id', input.userId).maybeSingle();
  if (!member) throw new ActionError(409, 'They have to join the team first.');
  const { data: place } = await svc.from('competitions').select('season_id,zone_id').eq('id', c.id).maybeSingle();
  const { season_id = null, zone_id = null } = (place ?? {}) as { season_id?: string | null; zone_id?: string | null };
  const rules = { ...((c.rules ?? {}) as CompetitionRules), minSquad: undefined, maxSquad: undefined };
  const problems = await ruleProblems(svc, { id: c.id, season_id, zone_id, league_id: c.league_id ?? null, rules }, row.team_id, [input.userId], { now });
  if (problems.length) throw new ActionError(409, problems.slice(0, 6).join(' '));
  const { data: mine } = await svc.from('competition_squads').select('*').eq('competition_id', row.competition_id).eq('team_id', row.team_id).eq('user_id', input.userId).is('released_at', null).maybeSingle();
  const theirs = mine as SquadRow | null;
  if (!theirs) {
    const { error } = await svc.from('competition_squads').update({ user_id: input.userId }).eq('id', row.id);
    if (error) throw new ActionError(500, 'Could not save. Try again.');
    await rateSquadPlaces(svc, [row.id]);
    return { state: 'linked' as const };
  }
  await change(async () => {
    const [{ data: h }, { data: a }] = await Promise.all([
      svc.from('fixture_games').select('id,version,home_squad').contains('home_squad', [row.id]),
      svc.from('fixture_games').select('id,version,away_squad').contains('away_squad', [row.id]),
    ]);
    type G = { id: string; version: number; home_squad?: string[]; away_squad?: string[] };
    const swap = (ids: string[]) => [...new Set(ids.map((x) => (x === row.id ? theirs.id : x)))];
    const games = [...((h ?? []) as G[]).map((g) => ({ g, set: { home_squad: swap(g.home_squad ?? []) } })), ...((a ?? []) as G[]).map((g) => ({ g, set: { away_squad: swap(g.away_squad ?? []) } }))];
    await applyChange(svc, {
      checks: games.map(({ g }) => ({ table: 'fixture_games', id: g.id, version: g.version })),
      writes: games.map(({ g, set }): Write => ({ op: 'update', table: 'fixture_games', where: { id: g.id }, set, expect: 1 })),
    });
  });
  await svc.from('competition_squads').update({ released_at: now.toISOString() }).eq('id', row.id);
  await rateSquadPlaces(svc, [theirs.id]);
  return { state: 'joined' as const };
}

/** The player leaves the squad; the dates stay on record. */
export async function releasePlayer(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = releasePlayerSchema.parse(raw);
  const now = deps.now ?? new Date();
  const { data } = await svc.from('competition_squads').select('*').eq('id', input.squadId).maybeSingle();
  const row = data as SquadRow | null;
  if (!row || row.released_at) throw new ActionError(404, 'That player is not in the squad.');
  const { c, claimed, captain, organiser } = await squadAccess(svc, row.competition_id, row.team_id, userId);
  if (!captain && !(organiser && !claimed)) throw new ActionError(403, 'Only the team’s captain can change its squad.');
  if (captain && !squadsOpen(c.rules as CompetitionRules | null, now)) throw new ActionError(409, 'Squads are locked for this league.');
  await svc.from('competition_squads').update({ released_at: now.toISOString() }).eq('id', row.id);
  return { state: 'released' as const };
}
