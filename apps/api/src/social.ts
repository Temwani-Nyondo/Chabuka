import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  REACTIONS,
  applyCreatorSchema,
  canSeeProfile,
  circleIdOnlySchema,
  circleMemberSchema,
  circleNotifySchema,
  circlePostIdSchema,
  circlePostSchema,
  creatorPostIdSchema,
  creatorPostSchema,
  editCirclePostSchema,
  excerpt,
  followSchema,
  followAlertsSchema,
  notifiesFor,
  pinCirclePostSchema,
  publishToCircleSchema,
  reactSchema,
  reviewCreatorSchema,
  updateCreatorProfileSchema,
  profileVisibilitySchema,
  votePollSchema,
  type FollowSubject,
  type NotifyLevel,
  type ProfileVisibility,
  type Reaction,
  type Relation,
} from '@chabuka/shared';
import { ActionError, notifyUsers } from './actions.js';
import { refuseIfMinor } from './guardians.js';
import { requireAdmin } from './venues.js';
import { recordFor } from './records.js';

// Phase 5: circles as channels (admins post, members react, vote and mute), approved creators (posts and articles),
// one follow system, and player profiles shown by relationship. No comments, no direct messages.
// Everything runs on the service client after the checks here.

type Deps = { now?: Date };

interface CircleRow {
  id: string;
  name: string;
  created_by: string;
  sport_id: string | null;
  area: string | null;
  description: string | null;
  photo_url: string | null;
  cover_url: string | null;
  age_bands: string[];
  genders: string[];
  levels: string[];
  archived_at?: string | null;
  whatsapp_url?: string | null;
  /** Set when this is a club's, school's or academy's official circle for this sport. */
  org_id?: string | null;
}

interface MemberRow {
  circle_id: string;
  user_id: string;
  notify: NotifyLevel | null;
  last_read_at: string | null;
  removed_at: string | null;
  created_at: string;
}

interface PostRow {
  id: string;
  circle_id: string;
  author_id: string | null;
  kind: string;
  body: string;
  images: string[] | null;
  link_type: string | null;
  link_id: string | null;
  poll: { options: string[]; closesAt?: string | null } | null;
  important: boolean;
  pinned: boolean;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
}

export async function loadCircle(svc: SupabaseClient, id: string): Promise<CircleRow> {
  const { data } = await svc.from('circles').select('*').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Circle not found.');
  return data as CircleRow;
}

/** Owner or admin: runs the circle (settings, posting, admins). Moderators are not included; see circleModRole. */
export async function circleRole(svc: SupabaseClient, circleId: string, userId: string): Promise<'owner' | 'admin' | null> {
  const role = await circleModRole(svc, circleId, userId);
  return role === 'moderator' ? null : role;
}

export type CircleStaffRole = 'owner' | 'admin' | 'moderator';

/** Owner, admin or moderator: anyone who keeps the circle tidy (removes posts and members, bans, answers requests). */
export async function circleModRole(svc: SupabaseClient, circleId: string, userId: string): Promise<CircleStaffRole | null> {
  const { data } = await svc.from('circle_admins').select('role').eq('circle_id', circleId).eq('user_id', userId).maybeSingle();
  const role = (data as { role?: 'owner' | 'admin' } | null)?.role;
  if (role) return role;
  // Moderators live in their own table (circle_admins is owner/admin only).
  const { data: mod } = await svc.from('circle_moderators').select('user_id').eq('circle_id', circleId).eq('user_id', userId).maybeSingle();
  return mod ? 'moderator' : null;
}

/** Everyone who runs or moderates a circle, with their role. */
export async function circleStaff(svc: SupabaseClient, circleId: string): Promise<{ user_id: string; role: CircleStaffRole }[]> {
  const [{ data: a }, { data: m }] = await Promise.all([
    svc.from('circle_admins').select('user_id,role').eq('circle_id', circleId),
    svc.from('circle_moderators').select('user_id').eq('circle_id', circleId),
  ]);
  const admins = (a ?? []) as { user_id: string; role: 'owner' | 'admin' }[];
  const taken = new Set(admins.map((x) => x.user_id));
  return [...admins, ...((m ?? []) as { user_id: string }[]).filter((x) => !taken.has(x.user_id)).map((x) => ({ user_id: x.user_id, role: 'moderator' as const }))];
}

export async function requireCircleModerator(svc: SupabaseClient, circleId: string, userId: string) {
  const role = await circleModRole(svc, circleId, userId);
  if (!role) throw new ActionError(403, 'Only the circle owner, admins or moderators can do that.');
  return role;
}

const RANK: Record<CircleStaffRole | 'member', number> = { owner: 3, admin: 2, moderator: 1, member: 0 };

/** Staff act only on people ranked below them: moderators on members, admins on moderators and members. */
async function requireOutranks(svc: SupabaseClient, circleId: string, userId: string, targetId: string) {
  const mine = await requireCircleModerator(svc, circleId, userId);
  const theirs = (await circleModRole(svc, circleId, targetId)) ?? 'member';
  if (theirs === 'owner') throw new ActionError(409, 'The owner cannot be removed.');
  if (RANK[theirs] >= RANK[mine]) throw new ActionError(403, theirs === 'admin' ? 'Only the owner can remove an admin.' : 'Only the owner or an admin can do that to a moderator.');
  return mine;
}

export async function requireCircleAdmin(svc: SupabaseClient, circleId: string, userId: string) {
  const role = await circleRole(svc, circleId, userId);
  if (!role) throw new ActionError(403, 'Only the circle admins can do that.');
  return role;
}

export async function membership(svc: SupabaseClient, circleId: string, userId: string): Promise<MemberRow | null> {
  const { data } = await svc.from('circle_members').select('*').eq('circle_id', circleId).eq('user_id', userId).maybeSingle();
  const m = data as MemberRow | null;
  return m && !m.removed_at ? m : null;
}

export async function activeMembers(svc: SupabaseClient, circleId: string): Promise<MemberRow[]> {
  const { data } = await svc.from('circle_members').select('*').eq('circle_id', circleId);
  return ((data ?? []) as MemberRow[]).filter((m) => !m.removed_at);
}

export async function namesOf(svc: SupabaseClient, ids: string[]): Promise<Map<string, { name: string; photo: string | null }>> {
  const map = new Map<string, { name: string; photo: string | null }>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return map;
  const { data } = await svc.from('profiles').select('id,name,photo_url').in('id', unique);
  for (const p of (data ?? []) as { id: string; name: string | null; photo_url: string | null }[]) map.set(p.id, { name: p.name ?? 'Player', photo: p.photo_url });
  return map;
}

async function notifyMembers(svc: SupabaseClient, circle: CircleRow, post: { id: string; body: string; important: boolean; kind: string }, exceptUserId: string | null) {
  const members = await activeMembers(svc, circle.id);
  const ids = members.filter((m) => m.user_id !== exceptUserId && notifiesFor(m.notify, post.important)).map((m) => m.user_id);
  await notifyUsers(ids, 'circle_post', {
    circleId: circle.id,
    postId: post.id,
    title: circle.name,
    excerpt: excerpt(post.body, 90),
    important: post.important,
    kind: post.kind,
  });
}

// --- Circle posts -----------------------------------------------------------------------------

export async function postToCircle(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = circlePostSchema.parse(raw);
  const circle = await loadCircle(svc, input.circleId);
  if (circle.archived_at) throw new ActionError(409, 'This circle is archived. The owner can bring it back.');
  await requireCircleAdmin(svc, circle.id, userId);
  const kind = input.poll ? 'poll' : input.images.length && !input.body ? 'photo' : 'update';
  const { data, error } = await svc
    .from('circle_posts')
    .insert({
      circle_id: circle.id,
      author_id: userId,
      kind,
      body: input.body,
      images: input.images,
      poll: input.poll ? { options: input.poll.options, closesAt: input.poll.closesAt ?? null } : null,
      important: input.important,
      created_at: new Date().toISOString(),
    })
    .select('id')
    .single();
  if (error) throw new ActionError(500, 'Could not post.');
  const id = (data as { id: string }).id;
  await notifyMembers(svc, circle, { id, body: input.poll && !input.body ? `Poll: ${input.poll.options.join(' / ')}` : input.body, important: input.important, kind }, userId);
  return { state: 'posted', postId: id };
}

/** A post the app makes itself: a game in the circle, its result, an event published to it. */
export async function autoPost(
  svc: SupabaseClient,
  circleId: string,
  kind: 'game' | 'result' | 'event',
  link: { type: 'match' | 'competition' | 'race'; id: string },
  body: string,
  exceptUserId: string | null = null,
) {
  try {
    const circle = await loadCircle(svc, circleId);
    if (circle.archived_at) return;
    const { data } = await svc
      .from('circle_posts')
      .insert({ circle_id: circleId, author_id: null, kind, body, images: [], link_type: link.type, link_id: link.id, important: false, created_at: new Date().toISOString() })
      .select('id')
      .single();
    const id = (data as { id: string } | null)?.id;
    if (id) await notifyMembers(svc, circle, { id, body, important: false, kind }, exceptUserId);
  } catch {
    // An automatic post never blocks the action that triggered it.
  }
}

/** A private or invite-only circle's posts are for its members and staff. */
async function readsCircle(svc: SupabaseClient, circle: CircleRow, userId: string): Promise<boolean> {
  if (((circle as { privacy?: string }).privacy ?? 'public') === 'public') return true;
  return !!(await membership(svc, circle.id, userId)) || !!(await circleModRole(svc, circle.id, userId));
}

async function loadPost(svc: SupabaseClient, postId: string): Promise<PostRow> {
  const { data } = await svc.from('circle_posts').select('*').eq('id', postId).maybeSingle();
  const post = data as PostRow | null;
  if (!post || post.deleted_at) throw new ActionError(404, 'Post not found.');
  return post;
}

export async function editCirclePost(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = editCirclePostSchema.parse(raw);
  const post = await loadPost(svc, input.postId);
  if (post.author_id !== userId) throw new ActionError(403, 'Only the person who wrote it can edit it.');
  await svc.from('circle_posts').update({ body: input.body, edited_at: new Date().toISOString() }).eq('id', post.id);
  return { state: 'edited' };
}

export async function deleteCirclePost(svc: SupabaseClient, userId: string, raw: unknown) {
  const { postId } = circlePostIdSchema.parse(raw);
  const post = await loadPost(svc, postId);
  if (post.author_id !== userId && !(await circleModRole(svc, post.circle_id, userId))) throw new ActionError(403, 'Only the author, a circle admin or a moderator can delete it.');
  await svc.from('circle_posts').update({ deleted_at: new Date().toISOString(), pinned: false }).eq('id', post.id);
  return { state: 'deleted' };
}

export async function pinCirclePost(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = pinCirclePostSchema.parse(raw);
  const post = await loadPost(svc, input.postId);
  await requireCircleAdmin(svc, post.circle_id, userId);
  if (input.pinned) await svc.from('circle_posts').update({ pinned: false }).eq('circle_id', post.circle_id).eq('pinned', true);
  await svc.from('circle_posts').update({ pinned: input.pinned }).eq('id', post.id);
  return { state: input.pinned ? 'pinned' : 'unpinned' };
}

async function reactionSummary(svc: SupabaseClient, postType: 'circle' | 'creator', postIds: string[], userId: string) {
  const counts = new Map<string, Record<Reaction, number>>();
  const mine = new Map<string, Reaction[]>();
  if (!postIds.length) return { counts, mine };
  const { data } = await svc.from('post_reactions').select('post_id,user_id,reaction').eq('post_type', postType).in('post_id', postIds);
  for (const r of (data ?? []) as { post_id: string; user_id: string; reaction: Reaction }[]) {
    const c = counts.get(r.post_id) ?? { like: 0, fire: 0, clap: 0, strong: 0 };
    c[r.reaction] += 1;
    counts.set(r.post_id, c);
    if (r.user_id === userId) mine.set(r.post_id, [...(mine.get(r.post_id) ?? []), r.reaction]);
  }
  return { counts, mine };
}

/** Toggle a reaction. Circle posts: members of the circle; creator posts: anyone who can see the post. */
export async function react(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = reactSchema.parse(raw);
  if (input.postType === 'circle') {
    const post = await loadPost(svc, input.postId);
    if (!(await membership(svc, post.circle_id, userId)) && !(await circleRole(svc, post.circle_id, userId))) {
      throw new ActionError(403, 'Join the circle to react.');
    }
  } else {
    const { data } = await svc.from('creator_posts').select('status,deleted_at').eq('id', input.postId).maybeSingle();
    const p = data as { status: string; deleted_at: string | null } | null;
    if (!p || p.status !== 'published' || p.deleted_at) throw new ActionError(404, 'Post not found.');
  }
  const { data: existing } = await svc
    .from('post_reactions')
    .select('reaction')
    .eq('post_type', input.postType)
    .eq('post_id', input.postId)
    .eq('user_id', userId)
    .eq('reaction', input.reaction)
    .maybeSingle();
  if (existing) {
    await svc.from('post_reactions').delete().eq('post_type', input.postType).eq('post_id', input.postId).eq('user_id', userId).eq('reaction', input.reaction);
  } else {
    await svc.from('post_reactions').insert({ post_type: input.postType, post_id: input.postId, user_id: userId, reaction: input.reaction });
  }
  const { counts, mine } = await reactionSummary(svc, input.postType, [input.postId], userId);
  return { state: existing ? 'removed' : 'added', counts: counts.get(input.postId) ?? { like: 0, fire: 0, clap: 0, strong: 0 }, mine: mine.get(input.postId) ?? [] };
}

export async function votePoll(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = votePollSchema.parse(raw);
  const post = await loadPost(svc, input.postId);
  if (post.kind !== 'poll' || !post.poll) throw new ActionError(400, 'That post is not a poll.');
  if (!(await membership(svc, post.circle_id, userId))) throw new ActionError(403, 'Join the circle to vote.');
  if (post.poll.closesAt && new Date(post.poll.closesAt) < (deps.now ?? new Date())) throw new ActionError(409, 'This poll has closed.');
  if (input.option >= post.poll.options.length) throw new ActionError(400, 'Pick one of the options.');
  const { data: existing } = await svc.from('circle_poll_votes').select('option').eq('post_id', post.id).eq('user_id', userId).maybeSingle();
  if (existing) throw new ActionError(409, 'You have already voted.');
  await svc.from('circle_poll_votes').insert({ post_id: post.id, user_id: userId, option: input.option });
  return { state: 'voted' };
}

export async function setCircleNotify(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = circleNotifySchema.parse(raw);
  if (!(await membership(svc, input.circleId, userId))) throw new ActionError(403, 'Join the circle first.');
  await svc.from('circle_members').update({ notify: input.notify }).eq('circle_id', input.circleId).eq('user_id', userId);
  return { state: 'saved', notify: input.notify };
}

export async function markCircleRead(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = circleIdOnlySchema.parse(raw);
  if (!(await membership(svc, input.circleId, userId))) return { state: 'not_member' };
  await svc.from('circle_members').update({ last_read_at: (deps.now ?? new Date()).toISOString() }).eq('circle_id', input.circleId).eq('user_id', userId);
  return { state: 'read' };
}

// --- Circle admin -----------------------------------------------------------------------------

export async function addCircleAdmin(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = circleMemberSchema.extend({ role: z.enum(['admin', 'moderator']).default('admin') }).parse(raw);
  const circle = await loadCircle(svc, input.circleId);
  const mine = await circleRole(svc, circle.id, userId);
  if (input.role === 'admin' && mine !== 'owner') throw new ActionError(403, 'Only the circle owner can add admins.');
  if (input.role === 'moderator' && !mine) throw new ActionError(403, 'Only the circle owner or admins can add moderators.');
  if (!(await membership(svc, circle.id, input.userId))) throw new ActionError(409, 'They need to be a member first.');
  const theirs = await circleModRole(svc, circle.id, input.userId);
  if (theirs === input.role || theirs === 'owner') return { state: 'already_admin' };
  if (theirs === 'admin' && mine !== 'owner') throw new ActionError(403, 'Only the owner can change an admin.');
  if (input.role === 'admin') {
    await svc.from('circle_admins').upsert({ circle_id: circle.id, user_id: input.userId, role: 'admin' });
    await svc.from('circle_moderators').delete().eq('circle_id', circle.id).eq('user_id', input.userId);
  } else {
    await svc.from('circle_admins').delete().eq('circle_id', circle.id).eq('user_id', input.userId);
    await svc.from('circle_moderators').upsert({ circle_id: circle.id, user_id: input.userId, added_by: userId });
  }
  await notifyUsers([input.userId], input.role === 'admin' ? 'circle_admin_added' : 'circle_moderator_added', { circleId: circle.id, title: circle.name });
  return { state: 'added' };
}

/** Takes away an admin or moderator role (they stay a member). The owner for admins; owner or admins for moderators. */
export async function removeCircleAdmin(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = circleMemberSchema.parse(raw);
  const mine = await circleRole(svc, input.circleId, userId);
  const theirs = await circleModRole(svc, input.circleId, input.userId);
  if (theirs === 'owner') throw new ActionError(409, 'Hand over ownership first.');
  if (theirs === 'admin' && mine !== 'owner') throw new ActionError(403, 'Only the circle owner can remove admins.');
  if (theirs === 'moderator' && !mine) throw new ActionError(403, 'Only the circle owner or admins can remove moderators.');
  await svc.from('circle_admins').delete().eq('circle_id', input.circleId).eq('user_id', input.userId);
  await svc.from('circle_moderators').delete().eq('circle_id', input.circleId).eq('user_id', input.userId);
  return { state: 'removed' };
}

/** Takes someone out of the circle. They may join again under its privacy rules; ban them to keep them out. */
export async function removeCircleMember(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = circleMemberSchema.parse(raw);
  await requireOutranks(svc, input.circleId, userId, input.userId);
  await svc.from('circle_admins').delete().eq('circle_id', input.circleId).eq('user_id', input.userId);
  await svc.from('circle_moderators').delete().eq('circle_id', input.circleId).eq('user_id', input.userId);
  await svc.from('circle_members').delete().eq('circle_id', input.circleId).eq('user_id', input.userId);
  return { state: 'removed' };
}

/** Bans someone: out of the circle, and they cannot join again, even with an invite link, until let back in. */
export async function banCircleMember(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = circleMemberSchema.extend({ reason: z.string().trim().max(200).optional() }).parse(raw);
  await requireOutranks(svc, input.circleId, userId, input.userId);
  await svc.from('circle_admins').delete().eq('circle_id', input.circleId).eq('user_id', input.userId);
  await svc.from('circle_moderators').delete().eq('circle_id', input.circleId).eq('user_id', input.userId);
  await svc.from('circle_join_requests').delete().eq('circle_id', input.circleId).eq('user_id', input.userId);
  await svc.from('circle_invites').delete().eq('circle_id', input.circleId).eq('user_id', input.userId);
  const row = { removed_at: new Date().toISOString(), removed_by: userId, banned_reason: input.reason || null };
  const { data: existing } = await svc.from('circle_members').select('user_id').eq('circle_id', input.circleId).eq('user_id', input.userId).maybeSingle();
  if (existing) await svc.from('circle_members').update(row).eq('circle_id', input.circleId).eq('user_id', input.userId);
  else await svc.from('circle_members').insert({ circle_id: input.circleId, user_id: input.userId, ...row });
  return { state: 'banned' };
}

export async function transferCircleOwnership(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = circleMemberSchema.parse(raw);
  if ((await circleRole(svc, input.circleId, userId)) !== 'owner') throw new ActionError(403, 'Only the owner can hand over the circle.');
  if (!(await membership(svc, input.circleId, input.userId))) throw new ActionError(409, 'The new owner must be a member.');
  await svc.from('circle_admins').upsert({ circle_id: input.circleId, user_id: input.userId, role: 'owner' });
  await svc.from('circle_moderators').delete().eq('circle_id', input.circleId).eq('user_id', input.userId);
  await svc.from('circle_admins').update({ role: 'admin' }).eq('circle_id', input.circleId).eq('user_id', userId);
  await svc.from('circles').update({ created_by: input.userId }).eq('id', input.circleId);
  return { state: 'transferred' };
}

/** Publish a league, cup or race to a circle (organiser who is also a circle admin). */
export async function publishToCircle(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = publishToCircleSchema.parse(raw);
  const { data } = await svc.from('competitions').select('id,name,kind,organiser_id,circle_id').eq('id', input.competitionId).maybeSingle();
  const c = data as { id: string; name: string; kind: string; organiser_id: string; circle_id: string | null } | null;
  if (!c) throw new ActionError(404, 'Event not found.');
  if (c.organiser_id !== userId) throw new ActionError(403, 'Only the organiser can do that.');
  if (input.circleId) await requireCircleAdmin(svc, input.circleId, userId);
  await svc.from('competitions').update({ circle_id: input.circleId }).eq('id', c.id);
  if (input.circleId && input.circleId !== c.circle_id) {
    await autoPost(svc, input.circleId, 'event', { type: c.kind === 'race' ? 'race' : 'competition', id: c.id }, `${c.name}: entries are open.`, userId);
  }
  return { state: input.circleId ? 'published' : 'removed' };
}

/** Called by results publishing: tells the event's circle, if it has one. */
export async function eventNewsToCircle(svc: SupabaseClient, competitionId: string, body: string) {
  const { data } = await svc.from('competitions').select('id,kind,circle_id').eq('id', competitionId).maybeSingle();
  const c = data as { id: string; kind: string; circle_id: string | null } | null;
  if (c?.circle_id) await autoPost(svc, c.circle_id, 'event', { type: c.kind === 'race' ? 'race' : 'competition', id: c.id }, body);
}

// --- Circle reads -----------------------------------------------------------------------------

export async function listCircles(svc: SupabaseClient, userId: string) {
  const { data: circles } = await svc.from('circles').select('*').order('created_at', { ascending: false }).limit(200);
  const list = (circles ?? []) as CircleRow[];
  const ids = list.map((c) => c.id);
  const { data: members } = ids.length ? await svc.from('circle_members').select('*').in('circle_id', ids) : { data: [] };
  const { data: posts } = ids.length ? await svc.from('circle_posts').select('id,circle_id,author_id,kind,body,created_at,deleted_at').in('circle_id', ids).order('created_at', { ascending: false }) : { data: [] };
  const allMembers = ((members ?? []) as MemberRow[]).filter((m) => !m.removed_at);
  const livePosts = ((posts ?? []) as PostRow[]).filter((p) => !p.deleted_at);
  const removedFrom = new Set(((members ?? []) as MemberRow[]).filter((m) => m.removed_at && m.user_id === userId).map((m) => m.circle_id));
  const [{ data: adminRows }, { data: modRows }] = await Promise.all([
    svc.from('circle_admins').select('circle_id,role').eq('user_id', userId),
    svc.from('circle_moderators').select('circle_id').eq('user_id', userId),
  ]);
  const staffRows = [
    ...((adminRows ?? []) as { circle_id: string; role: CircleStaffRole }[]),
    ...((modRows ?? []) as { circle_id: string }[]).map((m) => ({ circle_id: m.circle_id, role: 'moderator' as CircleStaffRole })),
  ];
  const myRole = new Map(staffRows.filter((a) => a.role !== 'moderator').map((a) => [a.circle_id, a.role as 'owner' | 'admin']));
  const moderating = new Set(staffRows.filter((a) => a.role === 'moderator').map((a) => a.circle_id));
  const [{ data: reqRows }, { data: invRows }] = await Promise.all([
    svc.from('circle_join_requests').select('circle_id').eq('user_id', userId),
    svc.from('circle_invites').select('circle_id').eq('user_id', userId),
  ]);
  const requested = new Set(((reqRows ?? []) as { circle_id: string }[]).map((r) => r.circle_id));
  const invited = new Set(((invRows ?? []) as { circle_id: string }[]).map((r) => r.circle_id));
  // Circles are the community around a sport: Discover puts the player's sports first, then their area.
  const [{ data: sportRows }, { data: meRow }] = await Promise.all([
    svc.from('user_sports').select('sport_id').eq('user_id', userId),
    svc.from('profiles').select('area').eq('id', userId).maybeSingle(),
  ]);
  // Circles with a game coming up at a time I said I play.
  const [{ data: freeRows }, { data: soon }] = await Promise.all([
    svc.from('user_availability').select('day,time_band').eq('user_id', userId),
    svc.from('matches').select('circle_id,starts_at').in('circle_id', list.map((c) => c.id)).gte('starts_at', new Date().toISOString()).limit(500),
  ]);
  const free = new Set(((freeRows ?? []) as { day: number; time_band: string }[]).map((a) => `${a.day}-${a.time_band}`));
  const atMyTime = new Set(
    ((soon ?? []) as { circle_id: string; starts_at: string }[])
      .filter((m) => {
        const local = new Date(new Date(m.starts_at).getTime() + 2 * 3_600_000);
        const h = local.getUTCHours();
        return free.has(`${local.getUTCDay()}-${h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'}`);
      })
      .map((m) => m.circle_id),
  );
  const mySportIds = ((sportRows ?? []) as { sport_id: string }[]).map((r) => r.sport_id);
  const mySports = new Set(mySportIds);
  const myArea = ((meRow as { area?: string | null } | null)?.area ?? '').trim().toLowerCase();
  const orgs = await orgNames(svc, list.map((c) => c.org_id ?? null));
  const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const out = list.map((c) => {
    const mine = allMembers.find((m) => m.circle_id === c.id && m.user_id === userId) ?? null;
    const cp = livePosts.filter((p) => p.circle_id === c.id);
    const last = cp[0] ?? null;
    const unread = mine ? cp.filter((p) => p.author_id !== userId && (!mine.last_read_at || p.created_at > mine.last_read_at)).length : 0;
    return {
      circle: c,
      /** The club, school or academy this is the official circle of. */
      org: c.org_id ? (orgs.get(c.org_id) ?? null) : null,
      memberCount: allMembers.filter((m) => m.circle_id === c.id).length,
      isMember: !!mine,
      role: myRole.get(c.id) ?? null,
      moderator: moderating.has(c.id),
      removed: removedFrom.has(c.id),
      requested: requested.has(c.id),
      invited: invited.has(c.id),
      // Trending: posts in the last 30 days.
      activity: cp.filter((p) => p.created_at >= monthAgo).length,
      notify: mine?.notify ?? null,
      unread,
      // What was said in a private circle is for its members.
      last: last && (mine || myRole.has(c.id) || moderating.has(c.id) || ((c as { privacy?: string }).privacy ?? 'public') === 'public') ? { body: last.kind === 'poll' ? 'Poll' : excerpt(last.body, 80) || (last.kind === 'photo' ? 'Photo' : ''), at: last.created_at, kind: last.kind } : null,
    };
  });
  const yours = out.filter((c) => c.isMember).sort((a, b) => (b.last?.at ?? b.circle.id).localeCompare(a.last?.at ?? a.circle.id));
  // Invite-only circles stay out of Discover unless you were invited.
  const rank = (c: (typeof out)[number]) =>
    ([c.circle.sport_id, ...((c.circle as { also_sport_ids?: string[] }).also_sport_ids ?? [])].some((s) => !!s && mySports.has(s)) ? 0 : 4) + (atMyTime.has(c.circle.id) ? 0 : 2) + (myArea && (c.circle.area ?? '').trim().toLowerCase() === myArea ? 0 : 1);
  const discover = out
    .filter((c) => !c.isMember && !c.removed && !c.circle.archived_at && ((c.circle as { privacy?: string }).privacy !== 'invite_only' || c.invited))
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map(({ c }) => c);
  const trending = [...discover].filter((c) => c.activity > 0).sort((a, b) => b.activity - a.activity || b.memberCount - a.memberCount).slice(0, 6);
  return { yours, discover, trending, mySportIds };
}

/** Names of organisations, for the "Official circle of ..." badge. */
export async function orgNames(svc: SupabaseClient, ids: (string | null)[]): Promise<Map<string, { id: string; name: string; kind: string }>> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  if (!want.length) return new Map();
  const { data } = await svc.from('organisations').select('id,name,kind').in('id', want).eq('review_status', 'approved');
  return new Map(((data ?? []) as { id: string; name: string; kind: string }[]).map((o) => [o.id, o]));
}

export async function getCircle(svc: SupabaseClient, userId: string, circleId: string) {
  const circle = await loadCircle(svc, circleId);
  const [role, mine, members, adminsRes, gamesRes, eventsRes] = await Promise.all([
    circleRole(svc, circle.id, userId),
    membership(svc, circle.id, userId),
    activeMembers(svc, circle.id),
    circleStaff(svc, circle.id).then((data) => ({ data })),
    svc.from('matches').select('id,title,starts_at,status,venue_name,area').eq('circle_id', circle.id).gt('starts_at', new Date().toISOString()).order('starts_at').limit(10),
    svc.from('competitions').select('id,name,kind,starts_on,status,banner_url').eq('circle_id', circle.id).limit(10),
  ]);
  const admins = (adminsRes.data ?? []) as { user_id: string; role: string }[];
  // Everyone in the circle sees who else is in it (names and photos only); outsiders see the count.
  const canSeeMembers = !!role || !!mine;
  const names = await namesOf(svc, [...admins.map((a) => a.user_id), ...(canSeeMembers ? members.map((m) => m.user_id) : [])]);
  const { data: pinned } = await svc.from('circle_posts').select('*').eq('circle_id', circle.id).eq('pinned', true).maybeSingle();
  const { data: removed } = await svc.from('circle_members').select('removed_at').eq('circle_id', circle.id).eq('user_id', userId).maybeSingle();
  const staff = admins.find((a) => a.user_id === userId)?.role ?? null;
  const [{ data: myRequest }, { data: myInvite }, { count: requestCount }] = await Promise.all([
    svc.from('circle_join_requests').select('user_id').eq('circle_id', circle.id).eq('user_id', userId).maybeSingle(),
    svc.from('circle_invites').select('user_id').eq('circle_id', circle.id).eq('user_id', userId).maybeSingle(),
    staff ? svc.from('circle_join_requests').select('user_id', { count: 'exact', head: true }).eq('circle_id', circle.id) : Promise.resolve({ count: 0 }),
  ]);
  return {
    circle,
    role,
    moderator: staff === 'moderator',
    requested: !!myRequest,
    invited: !!myInvite,
    requestCount: requestCount ?? 0,
    isMember: !!mine,
    removed: !!(removed as { removed_at: string | null } | null)?.removed_at,
    notify: mine?.notify ?? 'all',
    memberCount: members.length,
    admins: admins.map((a) => ({ userId: a.user_id, role: a.role, name: names.get(a.user_id)?.name ?? 'Admin', photo: names.get(a.user_id)?.photo ?? null })),
    members: canSeeMembers ? members.map((m) => ({ userId: m.user_id, name: names.get(m.user_id)?.name ?? 'Member', photo: names.get(m.user_id)?.photo ?? null, since: m.created_at })) : [],
    pinnedPostId: (pinned as PostRow | null)?.deleted_at || !(await readsCircle(svc, circle, userId)) ? null : ((pinned as PostRow | null)?.id ?? null),
    games: await withGoing(svc, (gamesRes.data ?? []) as { id: string }[]),
    events: eventsRes.data ?? [],
    ...(await circleExtras(svc, circle.id, userId, !!mine || !!role, circle.sport_id)),
    // The circle's WhatsApp conversation: members only, so the group is never handed to strangers.
    whatsappUrl: mine || role ? (circle.whatsapp_url ?? null) : null,
    archived: !!circle.archived_at,
    /** The club, school or academy this is the official circle of. */
    org: circle.org_id ? ((await orgNames(svc, [circle.org_id])).get(circle.org_id) ?? null) : null,
  };
}

/** How many are in each game. A count only. */
async function withGoing<T extends { id: string }>(svc: SupabaseClient, games: T[]): Promise<(T & { going: number })[]> {
  if (!games.length) return [];
  const { data } = await svc.from('match_participants').select('match_id,status').in('match_id', games.map((g) => g.id));
  const rows = (data ?? []) as { match_id: string; status: string }[];
  return games.map((g) => ({ ...g, going: rows.filter((r) => r.match_id === g.id && r.status === 'joined').length }));
}

/** Teams in the circle, recent results of its games and fixtures, and the captain's teams that could join. */
async function circleExtras(svc: SupabaseClient, circleId: string, userId: string, member: boolean, sportId: string | null = null) {
  const [{ data: ct }, { data: played }, { data: comps }, { data: myTeams }] = await Promise.all([
    svc.from('circle_teams').select('team_id,created_at').eq('circle_id', circleId),
    svc.from('matches').select('id,title,starts_at,status,home_score,away_score').eq('circle_id', circleId).lt('starts_at', new Date().toISOString()).order('starts_at', { ascending: false }).limit(20),
    svc.from('competitions').select('id').eq('circle_id', circleId),
    svc.from('team_members').select('team_id,role').eq('user_id', userId),
  ]);
  const teamIds = ((ct ?? []) as { team_id: string }[]).map((t) => t.team_id);
  const leadIds = ((myTeams ?? []) as { team_id: string; role: string }[]).filter((m) => m.role === 'owner' || m.role === 'captain').map((m) => m.team_id);
  const { data: tnames } = teamIds.length || leadIds.length ? await svc.from('teams').select('id,name,logo_url,sport_id').in('id', [...new Set([...teamIds, ...leadIds])]) : { data: [] };
  const tmap = new Map(((tnames ?? []) as { id: string; name: string; logo_url: string | null; sport_id?: string | null }[]).map((t) => [t.id, t]));
  const compIds = ((comps ?? []) as { id: string }[]).map((c) => c.id);
  const { data: fx } = compIds.length
    ? await svc.from('fixtures').select('id,competition_id,home_team_id,away_team_id,home_score,away_score,status,starts_at').in('competition_id', compIds).eq('status', 'finished').limit(40)
    : { data: [] };
  const fixtures = (fx ?? []) as { id: string; competition_id: string; home_team_id: string | null; away_team_id: string | null; home_score: number | null; away_score: number | null; starts_at: string | null }[];
  const fxTeamIds = [...new Set(fixtures.flatMap((f) => [f.home_team_id, f.away_team_id]).filter((x): x is string => !!x))].filter((id) => !tmap.has(id));
  const { data: fxNames } = fxTeamIds.length ? await svc.from('teams').select('id,name,logo_url').in('id', fxTeamIds) : { data: [] };
  for (const t of (fxNames ?? []) as { id: string; name: string; logo_url: string | null }[]) tmap.set(t.id, t);
  const results = [
    ...((played ?? []) as { id: string; title: string; starts_at: string; status: string; home_score: number | null; away_score: number | null }[])
      .filter((m) => m.status === 'finished')
      .map((m) => ({ type: 'match' as const, id: m.id, title: m.title, at: m.starts_at, home: null as string | null, away: null as string | null, homeScore: m.home_score, awayScore: m.away_score })),
    ...fixtures.map((f) => ({ type: 'fixture' as const, id: f.competition_id, title: '', at: f.starts_at ?? '', home: tmap.get(f.home_team_id ?? '')?.name ?? 'Team', away: tmap.get(f.away_team_id ?? '')?.name ?? 'Team', homeScore: f.home_score, awayScore: f.away_score })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 10);
  return {
    teams: teamIds.map((id) => ({ id, name: tmap.get(id)?.name ?? 'Team', logoUrl: tmap.get(id)?.logo_url ?? null })),
    results: member ? results : results.slice(0, 5),
    // Teams I captain that are not in the circle yet: "Join as a team".
    // Only teams in the circle's sport: a circle is the community for one sport.
    myTeamsToAdd: leadIds
      .filter((id) => !teamIds.includes(id) && (!sportId || tmap.get(id)?.sport_id === sportId))
      .map((id) => ({ id, name: tmap.get(id)?.name ?? 'Team' })),
  };
}

export async function getCirclePosts(svc: SupabaseClient, userId: string, circleId: string, before?: string) {
  const circle = await loadCircle(svc, circleId);
  if (!(await readsCircle(svc, circle, userId))) return { posts: [], hasMore: false };
  let q = svc.from('circle_posts').select('*').eq('circle_id', circleId);
  if (before) q = q.lt('created_at', before);
  const { data } = await q.order('created_at', { ascending: false }).limit(31);
  const rows = ((data ?? []) as PostRow[]).filter((p) => !p.deleted_at);
  const page = rows.slice(0, 30);
  const ids = page.map((p) => p.id);
  const [{ counts, mine }, names, votesRes] = await Promise.all([
    reactionSummary(svc, 'circle', ids, userId),
    namesOf(svc, page.map((p) => p.author_id ?? '')),
    ids.length ? svc.from('circle_poll_votes').select('post_id,user_id,option').in('post_id', ids) : Promise.resolve({ data: [] }),
  ]);
  const votes = (votesRes.data ?? []) as { post_id: string; user_id: string; option: number }[];
  const matchIds = page.filter((p) => p.link_type === 'match' && p.link_id).map((p) => p.link_id!);
  const compIds = page.filter((p) => (p.link_type === 'competition' || p.link_type === 'race') && p.link_id).map((p) => p.link_id!);
  const { data: matches } = matchIds.length ? await svc.from('matches').select('id,title,starts_at,status,home_score,away_score,venue_name').in('id', matchIds) : { data: [] };
  const { data: comps } = compIds.length ? await svc.from('competitions').select('id,name,kind,starts_on,status,banner_url').in('id', compIds) : { data: [] };
  const mMap = new Map(((matches ?? []) as { id: string }[]).map((m) => [m.id, m]));
  const cMap = new Map(((comps ?? []) as { id: string }[]).map((c) => [c.id, c]));
  return {
    posts: page.map((p) => {
      const pv = votes.filter((v) => v.post_id === p.id);
      return {
        id: p.id,
        kind: p.kind,
        body: p.body,
        images: p.images ?? [],
        important: p.important,
        pinned: p.pinned,
        createdAt: p.created_at,
        editedAt: p.edited_at,
        author: p.author_id ? { id: p.author_id, name: names.get(p.author_id)?.name ?? 'Admin', photo: names.get(p.author_id)?.photo ?? null } : null,
        mine: p.author_id === userId,
        reactions: counts.get(p.id) ?? { like: 0, fire: 0, clap: 0, strong: 0 },
        myReactions: mine.get(p.id) ?? [],
        poll: p.poll
          ? {
              options: p.poll.options,
              closesAt: p.poll.closesAt ?? null,
              tally: p.poll.options.map((_, i) => pv.filter((v) => v.option === i).length),
              myVote: pv.find((v) => v.user_id === userId)?.option ?? null,
            }
          : null,
        link: p.link_type && p.link_id ? { type: p.link_type, id: p.link_id, data: (p.link_type === 'match' ? mMap.get(p.link_id) : cMap.get(p.link_id)) ?? null } : null,
      };
    }),
    hasMore: rows.length > 30,
  };
}

// --- Creators ---------------------------------------------------------------------------------

interface CreatorRow {
  user_id: string;
  handle: string;
  display_name: string;
  bio: string;
  avatar_url: string | null;
  banner_url: string | null;
  sports: string[];
  links: string[];
  status: 'pending' | 'approved' | 'rejected' | 'suspended';
  pitch: string | null;
  review_note: string | null;
  created_at: string;
}

async function myCreator(svc: SupabaseClient, userId: string): Promise<CreatorRow | null> {
  const { data } = await svc.from('creator_profiles').select('*').eq('user_id', userId).maybeSingle();
  return data as CreatorRow | null;
}

export async function applyCreator(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = applyCreatorSchema.parse(raw);
  await refuseIfMinor(svc, userId, 'Creator pages are for adults.');
  const current = await myCreator(svc, userId);
  if (current?.status === 'approved') throw new ActionError(409, 'You are already a creator.');
  if (current?.status === 'suspended') throw new ActionError(409, 'Your creator page is suspended. Contact support.');
  const { data: taken } = await svc.from('creator_profiles').select('user_id').eq('handle', input.handle).maybeSingle();
  if (taken && (taken as { user_id: string }).user_id !== userId) throw new ActionError(409, 'That handle is taken.');
  const row = {
    user_id: userId,
    handle: input.handle,
    display_name: input.displayName,
    bio: input.bio,
    sports: input.sports,
    links: input.links,
    pitch: input.pitch,
    status: 'pending',
    review_note: null,
  };
  const { error } = await svc.from('creator_profiles').upsert(row);
  if (error) throw new ActionError(500, 'Could not send the application.');
  const { data: admins } = await svc.from('platform_admins').select('user_id');
  await notifyUsers(((admins ?? []) as { user_id: string }[]).map((a) => a.user_id), 'creator_pending', { userId, title: input.displayName, handle: input.handle });
  return { state: 'pending' };
}

export async function reviewCreator(svc: SupabaseClient, adminId: string, raw: unknown) {
  const input = reviewCreatorSchema.parse(raw);
  await requireAdmin(svc, adminId);
  const current = await myCreator(svc, input.userId);
  if (!current) throw new ActionError(404, 'Application not found.');
  if ((input.decision === 'reject' || input.decision === 'suspend') && !input.note) throw new ActionError(400, 'Say why, so they know what to fix.');
  const status = input.decision === 'approve' || input.decision === 'reinstate' ? 'approved' : input.decision === 'reject' ? 'rejected' : 'suspended';
  await svc
    .from('creator_profiles')
    .update({ status, review_note: input.note ?? null, reviewed_by: adminId, reviewed_at: new Date().toISOString() })
    .eq('user_id', input.userId);
  await notifyUsers([input.userId], 'creator_application_reviewed', { status, note: input.note ?? null, handle: current.handle });
  return { state: status };
}

export async function updateCreatorProfile(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = updateCreatorProfileSchema.parse(raw);
  const current = await myCreator(svc, userId);
  if (!current || current.status !== 'approved') throw new ActionError(403, 'Only approved creators have a page to edit.');
  const patch: Record<string, unknown> = {};
  if (input.displayName !== undefined) patch['display_name'] = input.displayName;
  if (input.bio !== undefined) patch['bio'] = input.bio;
  if (input.avatarUrl !== undefined) patch['avatar_url'] = input.avatarUrl;
  if (input.bannerUrl !== undefined) patch['banner_url'] = input.bannerUrl;
  if (input.sports !== undefined) patch['sports'] = input.sports;
  if (input.links !== undefined) patch['links'] = input.links;
  if (Object.keys(patch).length === 0) return { state: 'unchanged' };
  await svc.from('creator_profiles').update(patch).eq('user_id', userId);
  return { state: 'saved' };
}

export async function saveCreatorPost(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = creatorPostSchema.parse(raw);
  const creator = await myCreator(svc, userId);
  if (!creator || creator.status !== 'approved') throw new ActionError(403, 'Only approved creators can publish.');
  const now = (deps.now ?? new Date()).toISOString();
  const fields = {
    kind: input.kind,
    title: input.title,
    body: input.body,
    cover_url: input.coverUrl ?? null,
    images: input.images,
    sport_id: input.sportId ?? null,
  };
  let id = input.postId;
  let firstPublish = false;
  if (id) {
    const { data } = await svc.from('creator_posts').select('*').eq('id', id).maybeSingle();
    const p = data as { creator_id: string; status: string; deleted_at: string | null } | null;
    if (!p || p.creator_id !== userId || p.deleted_at) throw new ActionError(404, 'Post not found.');
    firstPublish = input.publish && p.status !== 'published';
    await svc
      .from('creator_posts')
      .update({ ...fields, edited_at: p.status === 'published' ? now : null, ...(firstPublish ? { status: 'published', published_at: now } : {}) })
      .eq('id', id);
  } else {
    firstPublish = input.publish;
    const { data, error } = await svc
      .from('creator_posts')
      .insert({ ...fields, creator_id: userId, status: input.publish ? 'published' : 'draft', published_at: input.publish ? now : null })
      .select('id')
      .single();
    if (error) throw new ActionError(500, 'Could not save.');
    id = (data as { id: string }).id;
  }
  if (firstPublish) {
    const { data: followers } = await svc.from('user_follows').select('user_id').eq('subject_type', 'creator').eq('subject_id', userId);
    await notifyUsers(((followers ?? []) as { user_id: string }[]).map((f) => f.user_id), 'creator_post', {
      handle: creator.handle,
      postId: id,
      title: creator.display_name,
      excerpt: input.kind === 'article' ? input.title : excerpt(input.body, 90),
      kind: input.kind,
    });
  }
  return { state: input.publish ? 'published' : 'draft', postId: id };
}

export async function deleteCreatorPost(svc: SupabaseClient, userId: string, raw: unknown) {
  const { postId } = creatorPostIdSchema.parse(raw);
  const { data } = await svc.from('creator_posts').select('creator_id').eq('id', postId).maybeSingle();
  if (!data || (data as { creator_id: string }).creator_id !== userId) throw new ActionError(404, 'Post not found.');
  await svc.from('creator_posts').update({ deleted_at: new Date().toISOString() }).eq('id', postId);
  return { state: 'deleted' };
}

interface CreatorPostRow {
  id: string;
  creator_id: string;
  kind: 'post' | 'article';
  title: string;
  body: string;
  cover_url: string | null;
  images: string[] | null;
  sport_id: string | null;
  status: string;
  published_at: string | null;
  edited_at: string | null;
  deleted_at: string | null;
  created_at: string;
}

function postView(p: CreatorPostRow, counts: Map<string, Record<Reaction, number>>, mine: Map<string, Reaction[]>, full: boolean) {
  return {
    id: p.id,
    kind: p.kind,
    title: p.title,
    body: full || p.kind === 'post' ? p.body : '',
    excerpt: excerpt(p.body, 200),
    coverUrl: p.cover_url,
    images: p.images ?? [],
    status: p.status,
    publishedAt: p.published_at,
    editedAt: p.edited_at,
    reactions: counts.get(p.id) ?? { like: 0, fire: 0, clap: 0, strong: 0 },
    myReactions: mine.get(p.id) ?? [],
    words: p.body.split(/\s+/).filter(Boolean).length,
  };
}

async function followerCount(svc: SupabaseClient, type: FollowSubject, id: string): Promise<number> {
  const { data } = await svc.from('user_follows').select('user_id').eq('subject_type', type).eq('subject_id', id);
  return ((data ?? []) as unknown[]).length;
}

async function isFollowing(svc: SupabaseClient, userId: string, type: FollowSubject, id: string): Promise<boolean> {
  const { data } = await svc.from('user_follows').select('user_id').eq('user_id', userId).eq('subject_type', type).eq('subject_id', id).maybeSingle();
  return !!data;
}

export async function getCreator(svc: SupabaseClient, userId: string, handle: string) {
  const { data } = await svc.from('creator_profiles').select('*').eq('handle', handle.toLowerCase()).maybeSingle();
  const c = data as CreatorRow | null;
  const self = c?.user_id === userId;
  if (!c || (c.status !== 'approved' && !self)) throw new ActionError(404, 'Creator not found.');
  const { data: postsRaw } = await svc.from('creator_posts').select('*').eq('creator_id', c.user_id).order('created_at', { ascending: false }).limit(100);
  const posts = ((postsRaw ?? []) as CreatorPostRow[]).filter((p) => !p.deleted_at && (self || p.status === 'published'));
  const { counts, mine } = await reactionSummary(svc, 'creator', posts.map((p) => p.id), userId);
  return {
    creator: { userId: c.user_id, handle: c.handle, displayName: c.display_name, bio: c.bio, avatarUrl: c.avatar_url, bannerUrl: c.banner_url, sports: c.sports, links: c.links, status: c.status },
    self,
    followers: await followerCount(svc, 'creator', c.user_id),
    following: await isFollowing(svc, userId, 'creator', c.user_id),
    posts: posts.sort((a, b) => (b.published_at ?? b.created_at).localeCompare(a.published_at ?? a.created_at)).map((p) => postView(p, counts, mine, false)),
  };
}

export async function getCreatorPost(svc: SupabaseClient, userId: string, postId: string) {
  const { data } = await svc.from('creator_posts').select('*').eq('id', postId).maybeSingle();
  const p = data as CreatorPostRow | null;
  if (!p || p.deleted_at) throw new ActionError(404, 'Post not found.');
  const { data: cRaw } = await svc.from('creator_profiles').select('*').eq('user_id', p.creator_id).maybeSingle();
  const c = cRaw as CreatorRow | null;
  const self = p.creator_id === userId;
  if (!c || (!self && (p.status !== 'published' || c.status !== 'approved'))) throw new ActionError(404, 'Post not found.');
  const { counts, mine } = await reactionSummary(svc, 'creator', [p.id], userId);
  return {
    creator: { userId: c.user_id, handle: c.handle, displayName: c.display_name, avatarUrl: c.avatar_url },
    following: await isFollowing(svc, userId, 'creator', c.user_id),
    self,
    post: postView(p, counts, mine, true),
  };
}

export async function myCreatorStatus(svc: SupabaseClient, userId: string) {
  const c = await myCreator(svc, userId);
  return c ? { handle: c.handle, displayName: c.display_name, status: c.status, reviewNote: c.review_note } : null;
}

export async function listCreatorApplications(svc: SupabaseClient, adminId: string, status: string) {
  await requireAdmin(svc, adminId);
  const { data } = await svc.from('creator_profiles').select('*').eq('status', status).order('created_at');
  const rows = (data ?? []) as CreatorRow[];
  const names = await namesOf(svc, rows.map((r) => r.user_id));
  return rows.map((r) => ({ ...r, account_name: names.get(r.user_id)?.name ?? null }));
}

// --- Following --------------------------------------------------------------------------------

async function subjectExists(svc: SupabaseClient, type: FollowSubject, id: string): Promise<boolean> {
  if (type === 'creator') {
    const { data } = await svc.from('creator_profiles').select('status').eq('user_id', id).maybeSingle();
    return (data as { status?: string } | null)?.status === 'approved';
  }
  const table = type === 'team' ? 'teams' : type === 'competition' ? 'competitions' : type === 'league' ? 'leagues' : 'venues';
  const { data } = await svc.from(table).select('id').eq('id', id).maybeSingle();
  return !!data;
}

export async function follow(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = followSchema.parse(raw);
  if (input.subjectType === 'creator' && input.subjectId === userId) throw new ActionError(400, 'That is you.');
  if (!(await subjectExists(svc, input.subjectType, input.subjectId))) throw new ActionError(404, 'Not found.');
  await svc.from('user_follows').upsert({ user_id: userId, subject_type: input.subjectType, subject_id: input.subjectId });
  return { state: 'following', followers: await followerCount(svc, input.subjectType, input.subjectId) };
}

export async function unfollow(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = followSchema.parse(raw);
  await svc.from('user_follows').delete().eq('user_id', userId).eq('subject_type', input.subjectType).eq('subject_id', input.subjectId);
  if (input.subjectType === 'competition') await svc.from('follows').delete().eq('user_id', userId).eq('competition_id', input.subjectId);
  return { state: 'not_following', followers: await followerCount(svc, input.subjectType, input.subjectId) };
}

/** Followers of a competition, from both the old and the new follow tables. */
/** Everyone following one subject (a venue, team, competition or creator). */
export async function followersOf(svc: SupabaseClient, subjectType: FollowSubject, subjectId: string): Promise<string[]> {
  const { data } = await svc.from('user_follows').select('user_id').eq('subject_type', subjectType).eq('subject_id', subjectId);
  return ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
}

export async function competitionFollowers(svc: SupabaseClient, competitionId: string): Promise<string[]> {
  const [a, b] = await Promise.all([
    svc.from('user_follows').select('user_id').eq('subject_type', 'competition').eq('subject_id', competitionId),
    svc.from('follows').select('user_id').eq('competition_id', competitionId),
  ]);
  return [...new Set([...((a.data ?? []) as { user_id: string }[]), ...((b.data ?? []) as { user_id: string }[])].map((r) => r.user_id))];
}

export type FollowAlert = 'kickoff' | 'final' | 'weekly';

/** Followers of one subject who want this alert. */
export async function wanting(svc: SupabaseClient, type: FollowSubject, id: string, alert: FollowAlert): Promise<string[]> {
  const { data } = await svc.from('user_follows').select('*').eq('subject_type', type).eq('subject_id', id);
  // Rows from before the alert choices existed: results on, kick-offs off.
  return ((data ?? []) as Record<string, unknown>[]).filter((r) => (r[`alert_${alert}`] ?? alert !== 'kickoff') === true).map((r) => String(r['user_id']));
}

/** Everyone to alert about a fixture, once each: followers of the competition, its league and either team. */
export async function followersForFixture(
  svc: SupabaseClient,
  c: { id: string; league_id?: string | null },
  f: { home_team_id: string | null; away_team_id: string | null },
  alert: FollowAlert,
): Promise<string[]> {
  const lists = await Promise.all([
    wanting(svc, 'competition', c.id, alert),
    // The older follow table has no choices: those people asked for results.
    alert === 'final' ? svc.from('follows').select('user_id').eq('competition_id', c.id).then(({ data }) => ((data ?? []) as { user_id: string }[]).map((r) => r.user_id)) : Promise.resolve([]),
    c.league_id ? wanting(svc, 'league', c.league_id, alert) : Promise.resolve([]),
    f.home_team_id ? wanting(svc, 'team', f.home_team_id, alert) : Promise.resolve([]),
    f.away_team_id ? wanting(svc, 'team', f.away_team_id, alert) : Promise.resolve([]),
  ]);
  return [...new Set(lists.flat())];
}

/** Team names for a fixture's notification. */
export async function fixtureNames(svc: SupabaseClient, f: { home_team_id: string | null; away_team_id: string | null }): Promise<{ home: string; away: string }> {
  const ids = [f.home_team_id, f.away_team_id].filter((x): x is string => !!x);
  const { data } = ids.length ? await svc.from('teams').select('id,name').in('id', ids) : { data: [] };
  const name = (id: string | null) => ((data ?? []) as { id: string; name: string }[]).find((t) => t.id === id)?.name ?? '';
  return { home: name(f.home_team_id), away: name(f.away_team_id) };
}

/** What someone following a team, competition or league hears about it. */
export async function setFollowAlerts(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = followAlertsSchema.parse(raw);
  const patch: Record<string, boolean> = {};
  if (input.kickoff !== undefined) patch['alert_kickoff'] = input.kickoff;
  if (input.final !== undefined) patch['alert_final'] = input.final;
  if (input.weekly !== undefined) patch['alert_weekly'] = input.weekly;
  const { data } = await svc.from('user_follows').update(patch).eq('user_id', userId).eq('subject_type', input.subjectType).eq('subject_id', input.subjectId).select('user_id').maybeSingle();
  if (!data) throw new ActionError(404, 'Follow it first.');
  return { state: 'saved' };
}

export async function getMyFollows(svc: SupabaseClient, userId: string) {
  const { data } = await svc.from('user_follows').select('*').eq('user_id', userId);
  const rows = (data ?? []) as { subject_type: FollowSubject; subject_id: string; created_at: string }[];
  const ids = (t: FollowSubject) => rows.filter((r) => r.subject_type === t).map((r) => r.subject_id);
  const [creators, teams, comps, venues, leagues] = await Promise.all([
    ids('creator').length ? svc.from('creator_profiles').select('user_id,handle,display_name,avatar_url').in('user_id', ids('creator')) : Promise.resolve({ data: [] }),
    ids('team').length ? svc.from('teams').select('id,name,logo_url').in('id', ids('team')) : Promise.resolve({ data: [] }),
    ids('competition').length ? svc.from('competitions').select('id,name,kind,banner_url').in('id', ids('competition')) : Promise.resolve({ data: [] }),
    ids('venue').length ? svc.from('venues').select('id,name,photos').in('id', ids('venue')) : Promise.resolve({ data: [] }),
    ids('league').length ? svc.from('leagues').select('id,name,logo_url').in('id', ids('league')) : Promise.resolve({ data: [] }),
  ]);
  return { creators: creators.data ?? [], teams: teams.data ?? [], competitions: comps.data ?? [], venues: venues.data ?? [], leagues: leagues.data ?? [] };
}

/** Fixtures as feed items: results from the last 30 days and games in the next 14. */
async function fixtureItems(svc: SupabaseClient, column: 'home_team_id' | 'away_team_id' | 'competition_id', ids: string[], now: Date) {
  const { data } = await svc.from('fixtures').select('*').in(column, ids);
  const rows = ((data ?? []) as Record<string, unknown>[]).filter((f) => {
    if (!f['starts_at'] || f['status'] === 'cancelled') return false;
    const t = new Date(String(f['starts_at'])).getTime();
    return f['status'] === 'finished' ? t >= now.getTime() - 30 * 86_400_000 : t >= now.getTime() && t <= now.getTime() + 14 * 86_400_000;
  });
  const teams = [...new Set(rows.flatMap((f) => [f['home_team_id'], f['away_team_id']]).filter((x): x is string => typeof x === 'string'))];
  const { data: named } = teams.length ? await svc.from('teams').select('id,name').in('id', teams) : { data: [] };
  const name = new Map(((named ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
  return rows.map((f) => ({
    type: f['status'] === 'finished' ? 'team_result' : 'team_fixture',
    at: String(f['starts_at']),
    fixtureId: String(f['id']),
    competitionId: f['competition_id'],
    home: name.get(String(f['home_team_id'])) ?? 'TBC',
    away: name.get(String(f['away_team_id'])) ?? 'TBC',
    homeScore: f['home_score'] ?? null,
    awayScore: f['away_score'] ?? null,
  }));
}

/** The Following feed: creator posts, followed teams' fixtures and results, followed events' news. Newest first. */
export async function getFollowingFeed(svc: SupabaseClient, userId: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const { data } = await svc.from('user_follows').select('*').eq('user_id', userId);
  const rows = (data ?? []) as { subject_type: FollowSubject; subject_id: string }[];
  const ids = (t: FollowSubject) => rows.filter((r) => r.subject_type === t).map((r) => r.subject_id);
  const items: { type: string; at: string; [k: string]: unknown }[] = [];

  const creatorIds = ids('creator');
  if (creatorIds.length) {
    const { data: posts } = await svc.from('creator_posts').select('*').in('creator_id', creatorIds).eq('status', 'published').order('published_at', { ascending: false }).limit(40);
    const live = ((posts ?? []) as CreatorPostRow[]).filter((p) => !p.deleted_at);
    const { data: cs } = await svc.from('creator_profiles').select('user_id,handle,display_name,avatar_url,status').in('user_id', creatorIds);
    const cMap = new Map(((cs ?? []) as { user_id: string; handle: string; display_name: string; avatar_url: string | null; status: string }[]).map((c) => [c.user_id, c]));
    const { counts, mine } = await reactionSummary(svc, 'creator', live.map((p) => p.id), userId);
    for (const p of live) {
      const c = cMap.get(p.creator_id);
      if (!c || c.status !== 'approved') continue;
      items.push({ type: 'creator_post', at: p.published_at ?? p.created_at, creator: { handle: c.handle, displayName: c.display_name, avatarUrl: c.avatar_url }, post: postView(p, counts, mine, false) });
    }
  }

  const teamIds = ids('team');
  if (teamIds.length) {
    const [home, away] = await Promise.all([fixtureItems(svc, 'home_team_id', teamIds, now), fixtureItems(svc, 'away_team_id', teamIds, now)]);
    items.push(...home, ...away.filter((x) => !home.some((y) => y.fixtureId === x.fixtureId)));
  }

  // Following a league follows every division of every season it runs.
  const { data: divisions } = ids('league').length ? await svc.from('competitions').select('id').in('league_id', ids('league')) : { data: [] };
  const divisionIds = ((divisions ?? []) as { id: string }[]).map((d) => d.id);
  if (divisionIds.length) items.push(...(await fixtureItems(svc, 'competition_id', divisionIds, now)).filter((x) => !items.some((y) => y['fixtureId'] === x['fixtureId'])));
  const compIds = [...new Set([...ids('competition'), ...divisionIds])];
  if (compIds.length) {
    const { data: news } = await svc.from('announcements').select('*').in('competition_id', compIds).order('created_at', { ascending: false }).limit(30);
    const { data: comps } = await svc.from('competitions').select('id,name,kind').in('id', compIds);
    const cName = new Map(((comps ?? []) as { id: string; name: string; kind: string }[]).map((c) => [c.id, c]));
    for (const n of (news ?? []) as { competition_id: string; text: string; created_at: string }[]) {
      const c = cName.get(n.competition_id);
      items.push({ type: 'event_news', at: n.created_at, competitionId: n.competition_id, kind: c?.kind ?? 'tournament', name: c?.name ?? 'Event', text: n.text });
    }
    const { data: dists } = await svc.from('race_distances').select('competition_id,name,results_published,starts_at').in('competition_id', compIds);
    for (const d of (dists ?? []) as { competition_id: string; name: string; results_published: boolean; starts_at: string }[]) {
      if (d.results_published) items.push({ type: 'race_results', at: d.starts_at, competitionId: d.competition_id, name: cName.get(d.competition_id)?.name ?? 'Race', distance: d.name });
    }
  }

  return { items: items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 60), follows: rows.length };
}

// --- Privacy and player profiles ----------------------------------------------------------------

export async function setVisibility(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = profileVisibilitySchema.parse(raw);
  await svc.from('profiles').update({ visibility: input.visibility }).eq('id', userId);
  return { state: 'saved', visibility: input.visibility };
}

async function shares(svc: SupabaseClient, table: string, key: string, a: string, b: string, extra?: (row: Record<string, unknown>) => boolean): Promise<boolean> {
  const { data: mine } = await svc.from(table).select('*').eq('user_id', a);
  const keys = new Set(((mine ?? []) as Record<string, unknown>[]).filter((r) => !extra || extra(r)).map((r) => String(r[key])));
  if (!keys.size) return false;
  const { data: theirs } = await svc.from(table).select('*').eq('user_id', b).in(key, [...keys]);
  return ((theirs ?? []) as Record<string, unknown>[]).some((r) => !extra || extra(r));
}

export async function relationBetween(svc: SupabaseClient, viewer: string, player: string): Promise<Relation> {
  if (viewer === player) return 'self';
  if (await shares(svc, 'team_members', 'team_id', viewer, player)) return 'connection';
  if (await shares(svc, 'match_participants', 'match_id', viewer, player, (r) => r['status'] === 'joined')) return 'connection';
  if (await shares(svc, 'circle_members', 'circle_id', viewer, player, (r) => !r['removed_at'])) return 'connection';
  if (await shares(svc, 'race_entries', 'competition_id', viewer, player, (r) => r['status'] === 'confirmed')) return 'connection';
  return 'other';
}

export async function getPlayer(svc: SupabaseClient, viewer: string, playerId: string) {
  const { data } = await svc.from('profiles').select('id,name,photo_url,cover_url,visibility').eq('id', playerId).maybeSingle();
  const p = data as { id: string; name: string | null; photo_url: string | null; cover_url: string | null; visibility: ProfileVisibility | null } | null;
  if (!p) throw new ActionError(404, 'Player not found.');
  const [b1, b2] = await Promise.all([
    svc.from('blocks').select('blocker_id').eq('blocker_id', viewer).eq('blocked_user_id', playerId).maybeSingle(),
    svc.from('blocks').select('blocker_id').eq('blocker_id', playerId).eq('blocked_user_id', viewer).maybeSingle(),
  ]);
  const blockedByMe = !!b1.data;
  const blocked = blockedByMe || !!b2.data;
  const relation = await relationBetween(svc, viewer, playerId);
  const visible = canSeeProfile(p.visibility, relation, blocked);
  const base = { id: p.id, name: p.name ?? 'Player', photoUrl: p.photo_url, coverUrl: p.cover_url, relation, visible, blockedByMe, visibility: relation === 'self' ? p.visibility : null };
  if (!visible) return base;

  const [{ data: sportRows }, { data: memberRows }, { data: partRows }, { data: raceRows }] = await Promise.all([
    svc.from('user_sports').select('sport_id,level').eq('user_id', playerId),
    svc.from('team_members').select('team_id,role').eq('user_id', playerId),
    svc.from('match_participants').select('match_id,status').eq('user_id', playerId),
    svc.from('race_entries').select('id,competition_id,distance_id,runner_name,status').eq('user_id', playerId),
  ]);
  const sportIds = ((sportRows ?? []) as { sport_id: string }[]).map((s) => s.sport_id);
  const { data: sports } = sportIds.length ? await svc.from('sports').select('id,name').in('id', sportIds) : { data: [] };
  const teamIds = ((memberRows ?? []) as { team_id: string }[]).map((m) => m.team_id);
  const { data: teams } = teamIds.length ? await svc.from('teams').select('id,name,logo_url,sport_id').in('id', teamIds) : { data: [] };
  const matchIds = ((partRows ?? []) as { match_id: string; status: string }[]).filter((r) => r.status === 'joined').map((r) => r.match_id);
  const { data: matches } = matchIds.length ? await svc.from('matches').select('id,title,starts_at,status,home_score,away_score').in('id', matchIds) : { data: [] };
  const played = ((matches ?? []) as { id: string; title: string; starts_at: string; status: string; home_score: number | null; away_score: number | null }[])
    .filter((m) => m.status === 'finished' || new Date(m.starts_at) < new Date())
    .sort((a, b) => b.starts_at.localeCompare(a.starts_at));
  // Race results: only the runner's own name entries (not people they entered for others), and only once published.
  const myName = (p.name ?? '').toLowerCase();
  const entries = ((raceRows ?? []) as { id: string; competition_id: string; distance_id: string; runner_name: string; status: string }[]).filter(
    (e) => e.status === 'confirmed' && e.runner_name.toLowerCase() === myName,
  );
  const eIds = entries.map((e) => e.id);
  const { data: results } = eIds.length ? await svc.from('race_results').select('*').in('entry_id', eIds) : { data: [] };
  const dIds = [...new Set(entries.map((e) => e.distance_id))];
  const { data: dists } = dIds.length ? await svc.from('race_distances').select('id,name,distance_km,results_published,starts_at,competition_id').in('id', dIds) : { data: [] };
  const cIds = [...new Set(entries.map((e) => e.competition_id))];
  const { data: comps } = cIds.length ? await svc.from('competitions').select('id,name').in('id', cIds) : { data: [] };
  const dMap = new Map(((dists ?? []) as { id: string; name: string; distance_km: number; results_published: boolean; starts_at: string }[]).map((d) => [d.id, d]));
  const cMap = new Map(((comps ?? []) as { id: string; name: string }[]).map((c) => [c.id, c.name]));
  const races = ((results ?? []) as { entry_id: string; gun_seconds: number | null; chip_seconds: number | null; status: string; overall_pos: number | null }[])
    .map((r) => {
      const e = entries.find((x) => x.id === r.entry_id)!;
      const d = dMap.get(e.distance_id);
      if (!d?.results_published) return null;
      return { raceId: e.competition_id, race: cMap.get(e.competition_id) ?? 'Race', distance: d.name, km: Number(d.distance_km), date: d.starts_at, seconds: r.chip_seconds != null ? Number(r.chip_seconds) : r.gun_seconds != null ? Number(r.gun_seconds) : null, status: r.status, position: r.overall_pos };
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => b.date.localeCompare(a.date));
  const levelOf = new Map(((sportRows ?? []) as { sport_id: string; level: string }[]).map((s) => [s.sport_id, s.level]));
  return {
    ...base,
    sports: ((sports ?? []) as { id: string; name: string }[]).map((s) => ({ name: s.name, level: levelOf.get(s.id) ?? null })),
    teams: teams ?? [],
    record: { played: played.length, recent: played.slice(0, 8) },
    stats: await recordFor(svc, playerId),
    races,
  };
}

export { REACTIONS };
