import { createTeamSchema, DEFAULT_ZONE, dayIn } from '@chabuka/shared';
import { placeOf } from './place.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ActionError, createInviteLink, createTeam, joinCircle, notifyUsers } from './actions.js';
import { isYouthSide } from './roster.js';
import { autoPost, circleRole, loadCircle, membership, requireCircleModerator } from './social.js';

// Running a circle: archiving or deleting it, undoing a removal, inviting people you play with, teams as members, and
// publishing an existing game into the circle. (Joining by invite link is in invites.ts; posts and admins in social.ts.)

const uuid = z.string().uuid();
const idOf = (raw: unknown) => z.object({ circleId: uuid }).parse(raw).circleId;

async function requireOwner(svc: SupabaseClient, circleId: string, userId: string) {
  if ((await circleRole(svc, circleId, userId)) !== 'owner') throw new ActionError(403, 'Only the circle owner can do that.');
}

// --- archive, restore, delete (owner) --------------------------------------------------------------------------------
export async function archiveCircle(svc: SupabaseClient, userId: string, raw: unknown) {
  const circleId = idOf(raw);
  await loadCircle(svc, circleId);
  await requireOwner(svc, circleId, userId);
  await svc.from('circles').update({ archived_at: new Date().toISOString() }).eq('id', circleId);
  // Its invite links stop working while it is archived.
  await svc.from('invite_links').update({ revoked_at: new Date().toISOString() }).eq('circle_id', circleId).is('revoked_at', null);
  return { state: 'archived' };
}

export async function unarchiveCircle(svc: SupabaseClient, userId: string, raw: unknown) {
  const circleId = idOf(raw);
  await loadCircle(svc, circleId);
  await requireOwner(svc, circleId, userId);
  await svc.from('circles').update({ archived_at: null }).eq('id', circleId);
  return { state: 'restored' };
}

/** Deletes the circle and its posts. Games and competitions stay; they just no longer belong to a circle. */
export async function deleteCircle(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ circleId: uuid, confirmName: z.string().trim() }).parse(raw);
  const circle = await loadCircle(svc, input.circleId);
  await requireOwner(svc, circle.id, userId);
  if (input.confirmName.toLowerCase() !== circle.name.trim().toLowerCase()) throw new ActionError(400, 'Type the circle name exactly to delete it.');
  const { error } = await svc.from('circles').delete().eq('id', circle.id);
  if (error) throw new ActionError(500, 'Could not delete the circle.');
  return { state: 'deleted' };
}

// --- members (admins) ------------------------------------------------------------------------------------------------
/** Lets a removed member back in (they still join themselves, or are re-added if their team is in the circle). */
export async function restoreCircleMember(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ circleId: uuid, userId: uuid }).parse(raw);
  await requireCircleModerator(svc, input.circleId, userId);
  // Letting someone back in clears the ban; they join again themselves.
  await svc.from('circle_members').delete().eq('circle_id', input.circleId).eq('user_id', input.userId);
  return { state: 'restored' };
}

export async function removedMembers(svc: SupabaseClient, userId: string, circleId: string) {
  await requireCircleModerator(svc, circleId, userId);
  const { data } = await svc.from('circle_members').select('user_id,removed_at').eq('circle_id', circleId);
  const rows = ((data ?? []) as { user_id: string; removed_at: string | null }[]).filter((r) => r.removed_at);
  const { data: people } = rows.length ? await svc.from('profiles').select('id,name').in('id', rows.map((r) => r.user_id)) : { data: [] };
  const name = new Map(((people ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name]));
  return { removed: rows.map((r) => ({ userId: r.user_id, name: name.get(r.user_id) ?? 'Player', removedAt: r.removed_at })) };
}

/** People you play with (teammates, players from your games) who are not in the circle yet: to invite. */
export async function peopleToInvite(svc: SupabaseClient, userId: string, circleId: string) {
  if (!(await membership(svc, circleId, userId)) && !(await circleRole(svc, circleId, userId))) throw new ActionError(403, 'Join the circle first.');
  const { data: myTeams } = await svc.from('team_members').select('team_id').eq('user_id', userId);
  const teamIds = ((myTeams ?? []) as { team_id: string }[]).map((t) => t.team_id);
  const { data: mates } = teamIds.length ? await svc.from('team_members').select('user_id').in('team_id', teamIds) : { data: [] };
  const { data: myGames } = await svc.from('match_participants').select('match_id').eq('user_id', userId).eq('status', 'joined');
  const gameIds = ((myGames ?? []) as { match_id: string }[]).map((g) => g.match_id).slice(-50);
  const { data: players } = gameIds.length ? await svc.from('match_participants').select('user_id').in('match_id', gameIds).eq('status', 'joined') : { data: [] };
  const inCircle = new Set((await svc.from('circle_members').select('user_id').eq('circle_id', circleId)).data?.map((m) => (m as { user_id: string }).user_id) ?? []);
  const ids = [...new Set([...((mates ?? []) as { user_id: string }[]), ...((players ?? []) as { user_id: string }[])].map((r) => r.user_id))].filter((id) => id !== userId && !inCircle.has(id)).slice(0, 100);
  const { data: people } = ids.length ? await svc.from('profiles').select('id,name,photo_url,account_kind').in('id', ids) : { data: [] };
  return {
    people: ((people ?? []) as { id: string; name: string | null; photo_url: string | null; account_kind?: string | null }[])
      .filter((p) => p.account_kind !== 'child')
      .map((p) => ({ userId: p.id, name: p.name ?? 'Player', photo: p.photo_url }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Invites people you play with: they get a notification with the circle and decide themselves. */
export async function inviteToCircle(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ circleId: uuid, userIds: z.array(uuid).min(1).max(50) }).parse(raw);
  const circle = await loadCircle(svc, input.circleId);
  if (circle.archived_at) throw new ActionError(409, 'This circle is archived.');
  if (!(await membership(svc, circle.id, userId)) && !(await circleRole(svc, circle.id, userId))) throw new ActionError(403, 'Join the circle first.');
  const allowed = new Set((await peopleToInvite(svc, userId, circle.id)).people.map((p) => p.userId));
  const to = input.userIds.filter((id) => allowed.has(id));
  if (!to.length) throw new ActionError(400, 'Pick people you play with who are not in the circle yet.');
  // The invite is recorded: accepting it gets past a private or invite-only circle.
  await svc.from('circle_invites').upsert(to.map((id) => ({ circle_id: circle.id, user_id: id, invited_by: userId })), { onConflict: 'circle_id,user_id', ignoreDuplicates: true });
  const { data: me } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
  await notifyUsers(to, 'circle_invite', { circleId: circle.id, title: circle.name, from: ((me as { name?: string | null } | null)?.name ?? '').split(/\s+/)[0] || 'A player' });
  return { invited: to.length };
}

// --- join requests and personal invites ------------------------------------------------------------------------------
/** People asking to join a private circle (owner, admins and moderators). */
export async function listJoinRequests(svc: SupabaseClient, userId: string, circleId: string) {
  await requireCircleModerator(svc, circleId, userId);
  const { data } = await svc.from('circle_join_requests').select('user_id,created_at').eq('circle_id', circleId).order('created_at');
  const rows = (data ?? []) as { user_id: string; created_at: string }[];
  const { data: people } = rows.length ? await svc.from('profiles').select('id,name,photo_url').in('id', rows.map((r) => r.user_id)) : { data: [] };
  const byId = new Map(((people ?? []) as { id: string; name: string | null; photo_url: string | null }[]).map((p) => [p.id, p]));
  return { requests: rows.map((r) => ({ userId: r.user_id, name: byId.get(r.user_id)?.name ?? 'Player', photo: byId.get(r.user_id)?.photo_url ?? null, at: r.created_at })) };
}

/** Let a request in (they join and hear about it) or decline it (quietly). */
export async function decideJoinRequest(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ circleId: uuid, userId: uuid, approve: z.boolean() }).parse(raw);
  const circle = await loadCircle(svc, input.circleId);
  await requireCircleModerator(svc, circle.id, userId);
  const { data: req } = await svc.from('circle_join_requests').select('user_id').eq('circle_id', circle.id).eq('user_id', input.userId).maybeSingle();
  if (!req) throw new ActionError(404, 'That request is no longer waiting.');
  if (!input.approve) {
    await svc.from('circle_join_requests').delete().eq('circle_id', circle.id).eq('user_id', input.userId);
    return { state: 'declined' };
  }
  await joinCircle(svc, input.userId, circle.id, 'approved');
  await notifyUsers([input.userId], 'circle_request_approved', { circleId: circle.id, title: circle.name });
  return { state: 'approved' };
}

/** The invited person says no: the invite goes away. (Saying yes is joining.) */
export async function declineCircleInvite(svc: SupabaseClient, userId: string, raw: unknown) {
  const circleId = idOf(raw);
  await svc.from('circle_invites').delete().eq('circle_id', circleId).eq('user_id', userId);
  return { state: 'declined' };
}

// --- teams -----------------------------------------------------------------------------------------------------------
/** For a challenge made in a circle: every side has to be one of its teams. */
export async function requireCircleTeams(svc: SupabaseClient, circleId: string, teamIds: string[]): Promise<void> {
  const circle = await loadCircle(svc, circleId);
  if (circle.archived_at) throw new ActionError(409, 'This circle is archived.');
  const { data } = await svc.from('circle_teams').select('team_id').eq('circle_id', circleId).in('team_id', teamIds);
  const inside = new Set(((data ?? []) as { team_id: string }[]).map((r) => r.team_id));
  if (teamIds.some((id) => !inside.has(id))) throw new ActionError(409, `Only teams in ${circle.name} can play this challenge. A captain brings a team in from the circle page.`);
  for (const id of teamIds) if (await isYouthSide(svc, id)) throw new ActionError(403, 'Under-18 teams play through their school or club, not through circles.');
}

/**
 * A captain or owner brings their team into the circle. Each player the circle's rules allow joins it; anyone they
 * don't (age, gender, level, removed before, or under 18) is skipped and named back to the captain.
 */
export async function joinCircleAsTeam(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ circleId: uuid, teamId: uuid }).parse(raw);
  const circle = await loadCircle(svc, input.circleId);
  if (circle.archived_at) throw new ActionError(409, 'This circle is archived and not taking new members.');
  const { data: me } = await svc.from('team_members').select('role').eq('team_id', input.teamId).eq('user_id', userId).maybeSingle();
  const role = (me as { role?: string } | null)?.role;
  if (role !== 'owner' && role !== 'captain') throw new ActionError(403, "Only the team's captain or owner can bring it in.");
  // A circle is the community for one sport: a team joins the circles of the sport it plays.
  const { data: tsport } = await svc.from('teams').select('sport_id').eq('id', input.teamId).maybeSingle();
  if (circle.sport_id && ![circle.sport_id, ...((circle as { also_sport_ids?: string[] }).also_sport_ids ?? [])].includes((tsport as { sport_id?: string } | null)?.sport_id ?? '')) {
    throw new ActionError(409, 'This circle is for another sport. A team joins the circles for the sport it plays.');
  }
  // A private or invite-only circle takes a team only from someone already inside it.
  if ((circle as { privacy?: string }).privacy && (circle as { privacy?: string }).privacy !== 'public' && !(await membership(svc, circle.id, userId))) {
    throw new ActionError(403, 'Join this circle yourself first, then bring your team in.');
  }
  if (await isYouthSide(svc, input.teamId)) throw new ActionError(403, 'Circles are for adults. An under-18 team plays through its school or club.');
  await svc.from('circle_teams').upsert({ circle_id: circle.id, team_id: input.teamId, added_by: userId }, { onConflict: 'circle_id,team_id', ignoreDuplicates: true });
  const { data: players } = await svc.from('team_members').select('user_id').eq('team_id', input.teamId);
  const joined: string[] = [];
  const skipped: { userId: string; reason: string }[] = [];
  for (const p of (players ?? []) as { user_id: string }[]) {
    try {
      await joinCircle(svc, p.user_id, circle.id, 'team');
      joined.push(p.user_id);
    } catch (e) {
      skipped.push({ userId: p.user_id, reason: e instanceof Error ? e.message : 'Not allowed in this circle.' });
    }
  }
  const { data: t } = await svc.from('teams').select('name').eq('id', input.teamId).maybeSingle();
  const teamName = (t as { name?: string } | null)?.name ?? 'A team';
  const { data: names } = skipped.length ? await svc.from('profiles').select('id,name').in('id', skipped.map((s) => s.userId)) : { data: [] };
  const nm = new Map(((names ?? []) as { id: string; name: string | null }[]).map((n) => [n.id, n.name ?? 'Player']));
  const others = joined.filter((id) => id !== userId);
  if (others.length) await notifyUsers(others, 'circle_team_joined', { circleId: circle.id, title: circle.name, team: teamName });
  return { state: 'joined', joined: joined.length, skipped: skipped.map((s) => ({ name: nm.get(s.userId) ?? 'Player', reason: s.reason })) };
}

/**
 * Starts a team from people in the circle. It is a new team like any other (the yearly fee is the same), already in the
 * circle; the people picked get its invite link and each decides for themselves.
 */
export async function makeTeamFromCircle(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ circleId: uuid, name: z.string(), userIds: z.array(uuid).min(1).max(40) }).parse(raw);
  const circle = await loadCircle(svc, input.circleId);
  if (circle.archived_at) throw new ActionError(409, 'This circle is archived.');
  if (!(await membership(svc, circle.id, userId))) throw new ActionError(403, 'Join the circle first.');
  if (!circle.sport_id) throw new ActionError(409, 'This circle has no sport yet. Its owner can set one.');
  const { data: members } = await svc.from('circle_members').select('user_id,removed_at').eq('circle_id', circle.id).in('user_id', input.userIds);
  const picked = ((members ?? []) as { user_id: string; removed_at: string | null }[]).filter((m) => !m.removed_at && m.user_id !== userId).map((m) => m.user_id);
  if (!picked.length) throw new ActionError(400, 'Pick people who are in the circle.');
  const made = (await createTeam(svc, userId, createTeamSchema.parse({ name: input.name, sportId: circle.sport_id, area: (circle as { area?: string | null }).area || 'Lusaka' }))) as { team: { id: string; name: string } };
  await svc.from('circle_teams').upsert({ circle_id: circle.id, team_id: made.team.id, added_by: userId }, { onConflict: 'circle_id,team_id', ignoreDuplicates: true });
  let code: string;
  try {
    code = ((await createInviteLink(svc, userId, { teamId: made.team.id, expiresInHours: 14 * 24 })) as { invite: { code: string } }).invite.code;
  } catch (e) {
    // Inviting is a team tool: with the fee due, the team exists and the invites go out once it is paid.
    if (e instanceof ActionError && e.status === 402) return { teamId: made.team.id, invited: 0, feeDue: true };
    throw e;
  }
  const { data: me } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
  await notifyUsers(picked, 'circle_team_invite', { code, teamName: made.team.name, title: circle.name, from: ((me as { name?: string | null } | null)?.name ?? '').split(/\s+/)[0] || 'A player' });
  return { teamId: made.team.id, invited: picked.length, feeDue: false };
}

/** Takes a team out of the circle. Players stay members; they can leave themselves. */
export async function removeCircleTeam(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ circleId: uuid, teamId: uuid }).parse(raw);
  const admin = await circleRole(svc, input.circleId, userId);
  const { data: me } = await svc.from('team_members').select('role').eq('team_id', input.teamId).eq('user_id', userId).maybeSingle();
  const role = (me as { role?: string } | null)?.role;
  if (!admin && role !== 'owner' && role !== 'captain') throw new ActionError(403, "Only the circle admins or the team's captain can do that.");
  await svc.from('circle_teams').delete().eq('circle_id', input.circleId).eq('team_id', input.teamId);
  return { state: 'removed' };
}

/** A player just joined a team: they join every circle that team is in (where the circle's rules allow). */
export async function syncNewTeamMember(svc: SupabaseClient, teamId: string, userId: string) {
  try {
    const { data } = await svc.from('circle_teams').select('circle_id').eq('team_id', teamId);
    for (const r of (data ?? []) as { circle_id: string }[]) {
      try {
        await joinCircle(svc, userId, r.circle_id, 'team');
      } catch {
        // not allowed in that circle: skip quietly
      }
    }
  } catch {
    // never blocks joining the team
  }
}

// --- games -----------------------------------------------------------------------------------------------------------
/** Posts an existing game into a circle you're in. Its organiser or a player in it can; a game belongs to one circle. */
export async function publishGameToCircle(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ matchId: uuid, circleId: uuid }).parse(raw);
  const circle = await loadCircle(svc, input.circleId);
  if (circle.archived_at) throw new ActionError(409, 'This circle is archived.');
  if (!(await membership(svc, circle.id, userId))) throw new ActionError(403, 'Join the circle first.');
  const { data } = await svc.from('matches').select('id,title,starts_at,status,organiser_id,circle_id,visibility').eq('id', input.matchId).maybeSingle();
  const m = data as { id: string; title: string; starts_at: string; status: string; organiser_id: string; circle_id: string | null; visibility?: string | null } | null;
  if (!m) throw new ActionError(404, 'Game not found.');
  if (m.status === 'cancelled') throw new ActionError(409, 'This game was cancelled.');
  if (m.organiser_id !== userId) {
    const { data: p } = await svc.from('match_participants').select('status').eq('match_id', m.id).eq('user_id', userId).maybeSingle();
    if ((p as { status?: string } | null)?.status !== 'joined') throw new ActionError(403, 'Only the organiser or a player in the game can share it.');
  }
  if (m.circle_id === circle.id) return { state: 'already' };
  if (m.circle_id) throw new ActionError(409, 'This game is already in another circle.');
  await svc.from('matches').update({ circle_id: circle.id }).eq('id', m.id);
  const when = new Date(m.starts_at).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: (await placeOf(svc, 'matches', m.id)).zone });
  await autoPost(svc, circle.id, m.status === 'finished' ? 'result' : 'game', { type: 'match', id: m.id }, m.status === 'finished' ? `Result: ${m.title}.` : `New game: ${m.title}, ${when}.`, userId);
  return { state: 'published' };
}

/** Circles you're in that a game could go to (not archived). */
export async function myCirclesForSharing(svc: SupabaseClient, userId: string) {
  const { data } = await svc.from('circle_members').select('circle_id,removed_at').eq('user_id', userId);
  const ids = ((data ?? []) as { circle_id: string; removed_at: string | null }[]).filter((r) => !r.removed_at).map((r) => r.circle_id);
  const { data: circles } = ids.length ? await svc.from('circles').select('id,name,archived_at').in('id', ids) : { data: [] };
  return { circles: ((circles ?? []) as { id: string; name: string; archived_at: string | null }[]).filter((c) => !c.archived_at).map((c) => ({ id: c.id, name: c.name })) };
}


/** Counted once per person, day and screen (see the circle_opens table). Nothing is shown to anyone. */
export async function recordCircleOpen(svc: SupabaseClient, userId: string, raw: unknown) {
  const { what } = z.object({ what: z.enum(['hub', 'circle']) }).parse(raw);
  await svc.from('circle_opens').upsert({ user_id: userId, day: dayIn(new Date(), DEFAULT_ZONE), what }, { onConflict: 'user_id,day,what' });
  return { ok: true };
}
