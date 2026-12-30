// Share links and game invites.
//
// - shareLink: one reusable link per player per game (anyone with it sees the game and can join), or the player's
//   personal "join Chabuka" link. Sharing again returns the same live link.
// - invitePreview: what a link shows before sign-in (public, trimmed: the inviter's first name and photo only).
// - claimInvite: claiming as a signed-in player. Game links join the game, team links join the team, and the first
//   link a player ever uses records who brought them (profiles.invited_by). Old single-use team links still work.
// - circleInviteLink: a circle's link for WhatsApp; claiming it joins the circle under the circle's own rules.
// - groupInviteLink: one reusable link per person for a team, a club (optionally straight into one of its teams) or a
//   competition ("enter your team"). captainClaimLink: the single-use hand-over link for a team an organiser added.
// - inviteToMatch: nudge one of your circles or teams about a game you're in (once per game per audience).
//
// Writes use the service client: invite rows belong to their creator under RLS, so a claimer can't update them.
import type { SupabaseClient } from '@supabase/supabase-js';
import { currencyFor, groupLinkSchema, inviteCodeSchema, inviteToMatchSchema, shareLinkSchema, type InvitePreview } from '@chabuka/shared';
import { ActionError, joinCircle, joinMatch, notifyUsers } from './actions.js';
import { isMinor } from './guardians.js';
import { isYouthSide, refuseUnlessMayJoin, YOUTH_NO_LINK } from './roster.js';
import { requireActiveTeam } from './fees.js';
import { removedFromTeam } from './teamAdmin.js';

type Deps = { now?: Date };

interface LinkRow {
  code: string;
  created_by: string;
  team_id: string | null;
  match_id: string | null;
  circle_id?: string | null;
  org_id?: string | null;
  org_team_id?: string | null;
  competition_id?: string | null;
  captain_claim?: boolean | null;
  multi_use: boolean | null;
  use_count: number | null;
  expires_at: string | null;
  revoked_at: string | null;
  claimed_by: string | null;
}

interface MatchRow {
  id: string;
  organiser_id: string;
  sport_id: string;
  title: string;
  starts_at: string;
  area: string | null;
  venue_name: string | null;
  format: string | null;
  level: string | null;
  capacity: number | null;
  status: string;
  kind: string;
}

/** A game link stays usable until two hours after kick-off. */
const MATCH_LINK_GRACE_MS = 2 * 3600_000;
/** An account younger than this, claiming a link, counts as brought in by whoever sent it. */
const NEW_ACCOUNT_MS = 7 * 86_400_000;
/** Most players one nudge goes to. */
const MAX_RECIPIENTS = 200;

export function appUrl(): string {
  return (process.env.APP_URL ?? 'https://chabuka.waitapp.online').replace(/\/+$/, '');
}

export const inviteUrl = (code: string) => `${appUrl()}/i/${encodeURIComponent(code)}`;

function mintCode(): string {
  return `CHB-${crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`;
}

async function loadMatch(svc: SupabaseClient, matchId: string): Promise<MatchRow> {
  const { data } = await svc.from('matches').select('*').eq('id', matchId).maybeSingle();
  if (!data) throw new ActionError(404, 'Game not found.');
  return data as MatchRow;
}

async function isInGame(svc: SupabaseClient, match: MatchRow, userId: string): Promise<boolean> {
  if (match.organiser_id === userId) return true;
  const { data } = await svc.from('match_participants').select('status').eq('match_id', match.id).eq('user_id', userId).maybeSingle();
  return (data as { status?: string } | null)?.status === 'joined';
}

async function joinedCount(svc: SupabaseClient, matchId: string): Promise<number> {
  const { data } = await svc.from('match_participants').select('user_id,status').eq('match_id', matchId);
  return ((data ?? []) as { status: string }[]).filter((r) => r.status === 'joined').length;
}

function linkState(row: LinkRow | null, now: Date): InvitePreview['reason'] | null {
  if (!row) return 'not_found';
  if (row.revoked_at) return 'revoked';
  if (row.expires_at && new Date(row.expires_at).getTime() < now.getTime()) return 'expired';
  if (!row.multi_use && row.claimed_by) return 'used';
  return null;
}

async function loadLink(svc: SupabaseClient, code: string): Promise<LinkRow | null> {
  const { data } = await svc.from('invite_links').select('*').eq('code', code).maybeSingle();
  return (data as LinkRow | null) ?? null;
}

/** The player's live link for a game (they must be in it, or it must be public), or their personal link. */
export async function shareLink(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = shareLinkSchema.parse(raw ?? {});
  const now = deps.now ?? new Date();
  let expiresAt: string | null = null;
  let title: string | null = null;
  if (input.matchId) {
    const match = await loadMatch(svc, input.matchId);
    if (match.status === 'cancelled' || match.status === 'finished') throw new ActionError(409, 'This game is over, so there is nothing to invite to.');
    if (match.kind !== 'players') throw new ActionError(409, 'Team matches are set up through challenges, not invite links.');
    const kickOff = new Date(match.starts_at).getTime();
    if (kickOff + MATCH_LINK_GRACE_MS < now.getTime()) throw new ActionError(409, 'This game has already been played.');
    // A private game can only be shared by the people in it.
    const vis = (match as unknown as { visibility?: string }).visibility;
    if (vis === 'private' && !(await isInGame(svc, match, userId))) throw new ActionError(403, 'Only players in this game can share it.');
    expiresAt = new Date(kickOff + MATCH_LINK_GRACE_MS).toISOString();
    title = match.title;
  }
  const live = async () => {
    const base = svc.from('invite_links').select('*').eq('created_by', userId).eq('multi_use', true).is('revoked_at', null);
    const { data } = await (input.matchId ? base.eq('match_id', input.matchId) : base.is('match_id', null).is('team_id', null).is('circle_id', null).is('org_id', null).is('competition_id', null)).maybeSingle();
    return data as LinkRow | null;
  };
  const existing = await live();
  let row = existing;
  if (!row) {
    const { data, error } = await svc
      .from('invite_links')
      .insert({ code: mintCode(), created_by: userId, match_id: input.matchId ?? null, multi_use: true, expires_at: expiresAt })
      .select('*')
      .single();
    if (error) {
      // Two taps at once: the unique index let one through, so read that one.
      const again = await live();
      if (!again) throw new ActionError(500, 'Could not make the link. Try again.');
      row = again;
    } else {
      row = data as LinkRow;
    }
  }
  const url = inviteUrl(row.code);
  const text = title
    ? `Join my game on Chabuka: ${title}. ${url}`
    : `Join me on Chabuka, for finding games and people to play with near you. ${url}`;
  return { code: row.code, url, text, matchId: row.match_id, uses: row.use_count ?? 0 };
}

/** What a link shows before anyone signs in. Never more than the inviter's first name and photo. */
export async function invitePreview(svc: SupabaseClient, code: string, deps: Deps = {}): Promise<InvitePreview> {
  const clean = inviteCodeSchema.parse({ code }).code;
  const now = deps.now ?? new Date();
  const row = await loadLink(svc, clean);
  const reason = linkState(row, now);
  const base: InvitePreview = { code: clean, valid: reason === null, kind: 'platform', inviter: null };
  if (reason) base.reason = reason;
  if (!row) return base;
  const { data: who } = await svc.from('profiles').select('name,photo_url').eq('id', row.created_by).maybeSingle();
  const p = who as { name?: string | null; photo_url?: string | null } | null;
  base.inviter = { firstName: (p?.name ?? '').trim().split(/\s+/)[0] || 'A player', avatarUrl: p?.photo_url ?? null };
  if (row.circle_id) {
    const { data: c } = await svc.from('circles').select('id,name,description,sport_id,area,photo_url,archived_at').eq('id', row.circle_id).maybeSingle();
    const circle = c as { id: string; name: string; description: string | null; sport_id: string | null; area: string | null; photo_url: string | null; archived_at: string | null } | null;
    base.kind = 'circle';
    if (circle) {
      const [{ data: members }, { data: sport }, { data: games }] = await Promise.all([
        svc.from('circle_members').select('user_id,removed_at').eq('circle_id', circle.id),
        circle.sport_id ? svc.from('sports').select('name').eq('id', circle.sport_id).maybeSingle() : Promise.resolve({ data: null }),
        svc.from('matches').select('id').eq('circle_id', circle.id).gt('starts_at', now.toISOString()),
      ]);
      base.sportId = circle.sport_id;
      base.area = circle.area;
      base.circle = {
        id: circle.id,
        name: circle.name,
        description: circle.description,
        sport: (sport as { name?: string } | null)?.name ?? null,
        area: circle.area,
        photoUrl: circle.photo_url,
        members: ((members ?? []) as { removed_at: string | null }[]).filter((m) => !m.removed_at).length,
        upcomingGames: ((games ?? []) as unknown[]).length,
      };
      if (circle.archived_at) {
        base.valid = false;
        base.reason = 'revoked';
      }
    } else {
      base.circle = null;
    }
  }
  if (row.team_id) {
    base.kind = 'team';
    base.team = await teamPreview(svc, row.team_id);
    if (base.team) {
      base.sportId = (await teamSportId(svc, row.team_id)) ?? null;
      if (row.captain_claim) {
        base.team.captainClaim = true;
        if (row.competition_id) {
          const { data: comp } = await svc.from('competitions').select('id,name').eq('id', row.competition_id).maybeSingle();
          base.team.competition = (comp as { id: string; name: string } | null) ?? null;
        }
      }
    }
  }
  if (row.org_id) {
    const { data: o } = await svc.from('organisations').select('id,name,kind,area,logo_url,review_status').eq('id', row.org_id).maybeSingle();
    const org = o as { id: string; name: string; kind: string; area: string | null; logo_url: string | null; review_status: string } | null;
    base.kind = 'club';
    if (!org || org.review_status === 'rejected') {
      base.club = null;
      base.valid = false;
      base.reason = 'revoked';
    } else {
      let team: { id: string; name: string } | null = null;
      if (row.org_team_id) {
        const { data: t } = await svc.from('teams').select('id,name,sport_id').eq('id', row.org_team_id).maybeSingle();
        const tr = t as { id: string; name: string; sport_id: string } | null;
        if (tr) {
          team = { id: tr.id, name: tr.name };
          base.sportId = tr.sport_id;
        }
      }
      base.club = { id: org.id, name: org.name, kind: org.kind, area: org.area, logoUrl: org.logo_url, pending: org.review_status !== 'approved', team };
      base.area = org.area;
    }
  }
  if (row.competition_id && !row.captain_claim) {
    const { data: cr } = await svc.from('competitions').select('*').eq('id', row.competition_id).maybeSingle();
    const comp = cr as { id: string; name: string; kind: string; sport_id: string; starts_on: string | null; ends_on: string | null; area: string | null; max_entries: number; status: string; team_entry_fee?: number | string | null; fee_currency?: string | null } | null;
    base.kind = 'competition';
    if (!comp) {
      base.competition = null;
    } else {
      const [{ data: sp }, { data: ent }] = await Promise.all([
        svc.from('sports').select('name').eq('id', comp.sport_id).maybeSingle(),
        svc.from('competition_entries').select('status').eq('competition_id', comp.id),
      ]);
      const taken = ((ent ?? []) as { status: string }[]).filter((e) => ['approved', 'pending', 'registered'].includes(e.status)).length;
      const fee = Number(comp.team_entry_fee ?? 0);
      base.competition = {
        id: comp.id,
        name: comp.name,
        sport: (sp as { name?: string } | null)?.name ?? null,
        kind: comp.kind,
        startsOn: comp.starts_on,
        endsOn: comp.ends_on,
        area: comp.area,
        entryFee: fee > 0 ? fee : null,
        feeCurrency: fee > 0 ? comp.fee_currency ?? currencyFor((comp as { country_code?: string | null }).country_code) : null,
        spotsLeft: Math.max(0, comp.max_entries - taken),
        maxEntries: comp.max_entries,
      };
      base.sportId = comp.sport_id;
      base.area = comp.area;
      if (comp.status !== 'registration') {
        base.valid = false;
        base.reason = 'expired';
      }
    }
  }
  if (row.match_id) {
    const { data: m } = await svc.from('matches').select('*').eq('id', row.match_id).maybeSingle();
    base.kind = 'match';
    const match = m as MatchRow | null;
    if (match) {
      base.sportId = match.sport_id;
      base.area = match.area;
      const { data: s } = await svc.from('sports').select('name').eq('id', match.sport_id).maybeSingle();
      base.game = {
        id: match.id,
        title: match.title,
        sport: (s as { name?: string } | null)?.name ?? null,
        startsAt: match.starts_at,
        area: match.area,
        venueName: match.venue_name,
        format: match.format,
        level: match.level,
        joined: await joinedCount(svc, match.id),
        capacity: match.capacity,
        status: match.status,
      };
    } else {
      base.game = null;
    }
  }
  return base;
}

/**
 * Claim a link as the signed-in player. Joins the game or team it is for; a full or started game still counts the
 * player as invited (they just aren't added), and says why.
 */
export async function claimInvite(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps & { byGuardian?: boolean } = {}) {
  const { code } = inviteCodeSchema.parse(raw ?? {});
  const now = deps.now ?? new Date();
  const row = await loadLink(svc, code);
  const reason = linkState(row, now);
  if (reason === 'not_found' || !row) throw new ActionError(404, 'Invite link not found.');
  if (reason === 'revoked') throw new ActionError(410, 'This invite link was revoked.');
  if (reason === 'expired') throw new ActionError(410, 'This invite link expired.');
  if (reason === 'used' && row.claimed_by !== userId) throw new ActionError(409, 'This invite link was already used.');
  const into = row.org_team_id ?? row.team_id;
  if (into && !row.captain_claim && row.created_by !== userId && (await isYouthSide(svc, into, now))) {
    const { data: already } = await svc.from('team_members').select('user_id').eq('team_id', into).eq('user_id', userId).maybeSingle();
    if (!already) throw new ActionError(403, YOUTH_NO_LINK);
  }
  const own = row.created_by === userId;
  if (into && !row.captain_claim && !own) await refuseIfRemoved(svc, into, userId, row);

  if (!own) {
    if (row.multi_use) {
      // A repeat claim by the same player is fine; only first uses count.
      const { data: used } = await svc.from('invite_link_uses').select('user_id').eq('code', row.code).eq('user_id', userId).maybeSingle();
      if (!used) {
        const { error } = await svc.from('invite_link_uses').insert({ code: row.code, user_id: userId, used_at: now.toISOString() });
        if (!error) await svc.from('invite_links').update({ use_count: (row.use_count ?? 0) + 1 }).eq('code', row.code);
      }
    } else if (!row.claimed_by) {
      await svc.from('invite_links').update({ claimed_by: userId, claimed_at: now.toISOString() }).eq('code', row.code).is('claimed_by', null);
    }
    // First link wins: who brought this player to Chabuka never changes after that. Only a new account (under a week
    // old) counts as brought in: a long-time player opening a friend's link wasn't recruited by it.
    const { data: me } = await svc.from('profiles').select('invited_by,created_at').eq('id', userId).maybeSingle();
    const mine = me as { invited_by?: string | null; created_at?: string | null } | null;
    const isNew = !mine?.created_at || now.getTime() - new Date(mine.created_at).getTime() < NEW_ACCOUNT_MS;
    const firstTime = isNew && !mine?.invited_by;
    if (firstTime) await svc.from('profiles').update({ invited_by: row.created_by }).eq('id', userId).is('invited_by', null);
    const { data: meName } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
    const name = ((meName as { name?: string | null } | null)?.name ?? '').trim().split(/\s+/)[0] || 'Someone';
    if (!row.match_id && !row.team_id && !row.circle_id && !row.org_id && !row.competition_id && firstTime) {
      await notifyUsers([row.created_by], 'invite_joined', { name });
    }
  }

  if (row.captain_claim && row.team_id) {
    if (own) return { state: 'claimed', teamId: row.team_id, matchId: null, circleId: null, orgId: null, competitionId: row.competition_id ?? null, joined: null, joinError: null };
    return await takeOverTeam(svc, userId, row, now);
  }

  if (row.org_id && !own) {
    if (await isMinor(svc, userId, now)) {
      return { state: 'claimed', teamId: null, matchId: null, circleId: null, orgId: row.org_id, competitionId: null, joined: null, joinError: 'Under-18s join a club through a parent or guardian, or the club adds them.' };
    }
    const { addClubMember, clubLinkTarget } = await import('./orgs.js');
    try {
      await clubLinkTarget(svc, row.org_id);
      await addClubMember(svc, row.org_id, userId, row.org_team_id ?? null);
      const { data: staff } = await svc.from('org_staff').select('user_id').eq('org_id', row.org_id).in('role', ['director', 'admin']);
      const { data: meName } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
      const first = ((meName as { name?: string | null } | null)?.name ?? '').trim().split(/\s+/)[0] || 'Someone';
      await notifyUsers(((staff ?? []) as { user_id: string }[]).map((x) => x.user_id), 'club_member_joined', { orgId: row.org_id, name: first });
    } catch (err) {
      return { state: 'claimed', teamId: null, matchId: null, circleId: null, orgId: row.org_id, competitionId: null, joined: null, joinError: err instanceof ActionError ? err.message : 'Could not add you to the club.' };
    }
    return { state: 'claimed', teamId: row.org_team_id ?? null, matchId: null, circleId: null, orgId: row.org_id, competitionId: null, joined: 'joined', joinError: null };
  }

  if (row.team_id && !own) {
    await refuseUnlessMayJoin(svc, userId, row.team_id, !!deps.byGuardian, now);
    const { error } = await svc
      .from('team_members')
      .upsert({ team_id: row.team_id, user_id: userId, role: 'player' }, { onConflict: 'team_id,user_id', ignoreDuplicates: true });
    if (error) throw new ActionError(500, 'Could not add you to the team.');
    const { syncNewTeamMember } = await import('./circles.js');
    await syncNewTeamMember(svc, row.team_id, userId);
    await (await import('./teamClaims.js')).linkSquadName(svc, row.team_id, userId);
  }

  let joined: string | null = null;
  let joinError: string | null = null;
  if (row.circle_id) {
    try {
      await joinCircle(svc, userId, row.circle_id, 'link'); // a link counts as an invite, even for invite-only circles
      joined = 'joined';
    } catch (err) {
      joinError = err instanceof ActionError ? err.message : 'Could not add you to the circle.';
    }
  }
  if (row.match_id) {
    try {
      const out = (await joinMatch(svc, userId, row.match_id)) as { state?: string };
      joined = out?.state ?? 'joined';
    } catch (err) {
      joinError = err instanceof ActionError ? err.message : 'Could not add you to the game.';
    }
  }
  return { state: 'claimed', teamId: row.team_id, matchId: row.match_id, circleId: row.circle_id ?? null, orgId: row.org_id ?? null, competitionId: row.competition_id ?? null, joined, joinError };
}

/** The organiser added this team; whoever claims the hand-over link becomes its owner and captain. */
async function takeOverTeam(svc: SupabaseClient, userId: string, row: LinkRow, now: Date) {
  const teamId = row.team_id as string;
  const { data: claimed } = await svc
    .from('invite_links')
    .update({ claimed_by: userId, claimed_at: now.toISOString() })
    .eq('code', row.code)
    .is('claimed_by', null)
    .select('code')
    .maybeSingle();
  // The single-use bookkeeping in claimInvite may already have marked it as this person's: read it again.
  const fresh = claimed ? null : await loadLink(svc, row.code);
  if (!claimed && fresh?.claimed_by !== userId) throw new ActionError(409, 'Someone has already taken over this team.');
  const { data: meName } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
  const first = ((meName as { name?: string | null } | null)?.name ?? '').trim().split(/\s+/)[0] || 'Someone';
  await (await import('./teamClaims.js')).handOver(svc, teamId, userId, now, {
    actorId: userId,
    told: (t) => [{ to: [row.created_by], type: 'captain_claimed', payload: { teamId, teamName: t.name, name: first, competitionId: row.competition_id ?? null } }],
  });
  return { state: 'claimed', teamId, matchId: null, circleId: null, orgId: null, competitionId: row.competition_id ?? null, joined: 'captain', joinError: null };
}

async function teamSportId(svc: SupabaseClient, teamId: string): Promise<string | null> {
  const { data } = await svc.from('teams').select('sport_id').eq('id', teamId).maybeSingle();
  return (data as { sport_id?: string } | null)?.sport_id ?? null;
}

/** What a team link shows: its sport, kit, size and captain's first name. */
async function teamPreview(svc: SupabaseClient, teamId: string): Promise<NonNullable<InvitePreview['team']> | null> {
  const { data: t } = await svc.from('teams').select('id,name,sport_id,kit_colour,logo_url').eq('id', teamId).maybeSingle();
  const team = t as { id: string; name: string; sport_id: string; kit_colour?: string | null; logo_url: string | null } | null;
  if (!team) return null;
  const [{ data: sp }, { data: members }] = await Promise.all([
    svc.from('sports').select('name').eq('id', team.sport_id).maybeSingle(),
    svc.from('team_members').select('user_id,role').eq('team_id', team.id),
  ]);
  const rows = (members ?? []) as { user_id: string; role: string }[];
  const lead = rows.find((m) => m.role === 'captain') ?? rows.find((m) => m.role === 'owner');
  let captain: string | null = null;
  if (lead) {
    const { data: p } = await svc.from('profiles').select('name').eq('id', lead.user_id).maybeSingle();
    captain = ((p as { name?: string | null } | null)?.name ?? '').trim().split(/\s+/)[0] || null;
  }
  return { id: team.id, name: team.name, sport: (sp as { name?: string } | null)?.name ?? null, kitColour: team.kit_colour ?? null, logoUrl: team.logo_url, members: rows.length, captain };
}

/**
 * One reusable link per person for a team (any member), a club (its directors and admins; clubs and academies only,
 * optionally straight into one of its teams) or a competition (its organisers, while entries are open).
 */
export async function groupInviteLink(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = groupLinkSchema.parse(raw ?? {});
  let target: Record<string, string | null>;
  let text: (url: string) => string;
  if (input.teamId) {
    const { data: t } = await svc.from('teams').select('id,name').eq('id', input.teamId).maybeSingle();
    const team = t as { id: string; name: string } | null;
    if (!team) throw new ActionError(404, 'Team not found.');
    const { data: m } = await svc.from('team_members').select('role').eq('team_id', team.id).eq('user_id', userId).maybeSingle();
    if (!m) throw new ActionError(403, 'Join the team to invite people.');
    if (await isYouthSide(svc, team.id)) throw new ActionError(403, YOUTH_NO_LINK);
    await requireActiveTeam(svc, team.id, 'invite people');
    target = { team_id: team.id };
    text = (url) => `Join ${team.name} on Chabuka. ${url}`;
  } else if (input.orgId) {
    const { requireStaff, clubLinkTarget } = await import('./orgs.js');
    await requireStaff(svc, input.orgId, userId, ['director', 'admin']);
    const org = await clubLinkTarget(svc, input.orgId);
    let teamName: string | null = null;
    if (input.orgTeamId) {
      const { data: t } = await svc.from('teams').select('id,name,org_id').eq('id', input.orgTeamId).maybeSingle();
      const team = t as { id: string; name: string; org_id: string | null } | null;
      if (!team || team.org_id !== org.id) throw new ActionError(404, 'That team is not part of this club.');
      teamName = team.name;
    }
    target = { org_id: org.id, org_team_id: input.orgTeamId ?? null };
    text = (url) => `Join ${teamName ? `${teamName} at ` : ''}${org.name} on Chabuka. ${url}`;
  } else {
    const competitionId = input.competitionId as string;
    const { data: cr } = await svc.from('competitions').select('id,name,kind,status,organiser_id,org_id,league_id').eq('id', competitionId).maybeSingle();
    const comp = cr as { id: string; name: string; kind: string; status: string; organiser_id: string; org_id: string | null } | null;
    if (!comp) throw new ActionError(404, 'Competition not found.');
    const { isEventAdmin } = await import('./competitions.js');
    if (!(await isEventAdmin(svc, comp, userId))) throw new ActionError(403, 'Only the organiser can invite teams.');
    if (comp.kind !== 'tournament' && comp.kind !== 'league') throw new ActionError(409, 'Captains are invited to leagues and tournaments.');
    if (comp.status !== 'registration') throw new ActionError(409, 'Entries are closed.');
    target = { competition_id: comp.id };
    text = (url) => `Enter your team in ${comp.name} on Chabuka. ${url}`;
  }
  const live = async () => {
    let q = svc.from('invite_links').select('*').eq('created_by', userId).eq('multi_use', true).is('revoked_at', null);
    for (const [k, v] of Object.entries(target)) q = v === null ? q.is(k, null) : q.eq(k, v);
    if (!target['team_id']) q = q.is('team_id', null);
    return ((await q.maybeSingle()).data as LinkRow | null) ?? null;
  };
  let row = await live();
  if (!row) {
    const { data, error } = await svc.from('invite_links').insert({ code: mintCode(), created_by: userId, multi_use: true, ...target }).select('*').single();
    row = error ? await live() : (data as LinkRow);
    if (!row) throw new ActionError(500, 'Could not make the link. Try again.');
  }
  const url = inviteUrl(row.code);
  return { code: row.code, url, text: text(url), uses: row.use_count ?? 0 };
}

/** Removed by a captain: only a link a captain has made since then lets them back. */
export async function refuseIfRemoved(svc: SupabaseClient, teamId: string, userId: string, link: { created_by?: string | null; created_at?: string | null }): Promise<void> {
  const removed = await removedFromTeam(svc, teamId, userId);
  if (!removed) return;
  const { data: already } = await svc.from('team_members').select('user_id').eq('team_id', teamId).eq('user_id', userId).maybeSingle();
  if (already) return;
  const { data: maker } = await svc.from('team_members').select('role').eq('team_id', teamId).eq('user_id', link.created_by ?? '').maybeSingle();
  const role = (maker as { role?: string } | null)?.role;
  const since = !!link.created_at && Date.parse(link.created_at) > Date.parse(removed);
  if (!since || (role !== 'owner' && role !== 'captain')) throw new ActionError(403, 'A captain took you out of this team. Ask them for a new invite link.');
}

/** A team's captains turn off every reusable link to it (new ones can be made after). */
export async function revokeTeamLinks(svc: SupabaseClient, userId: string, raw: unknown) {
  const teamId = String((raw as { teamId?: unknown } | null)?.teamId ?? '');
  const { data: m } = await svc.from('team_members').select('role').eq('team_id', teamId).eq('user_id', userId).maybeSingle();
  const role = (m as { role?: string } | null)?.role;
  if (role !== 'owner' && role !== 'captain') throw new ActionError(403, 'Only the captains can do that.');
  await svc.from('invite_links').update({ revoked_at: new Date().toISOString() }).eq('team_id', teamId).eq('multi_use', true).is('revoked_at', null);
  return { state: 'revoked' };
}

/** The open hand-over link for a team an organiser added (made once, reused until someone claims it). */
export async function captainClaimLink(svc: SupabaseClient, organiserId: string, teamId: string, competitionId: string) {
  const { data: open } = await svc
    .from('invite_links')
    .select('code')
    .eq('team_id', teamId)
    .eq('captain_claim', true)
    .is('revoked_at', null)
    .is('claimed_by', null)
    .maybeSingle();
  let code = (open as { code?: string } | null)?.code ?? null;
  if (!code) {
    const { data, error } = await svc
      .from('invite_links')
      .insert({ code: mintCode(), created_by: organiserId, team_id: teamId, competition_id: competitionId, captain_claim: true, multi_use: false })
      .select('code')
      .single();
    if (error || !data) throw new ActionError(500, 'Could not make the captain link. Try again.');
    code = (data as { code: string }).code;
  }
  return { code, url: inviteUrl(code) };
}

/** Tell one of your circles or teams about a game you're in. Once per game per circle/team. */
export async function inviteToMatch(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = inviteToMatchSchema.parse(raw ?? {});
  const now = deps.now ?? new Date();
  const match = await loadMatch(svc, input.matchId);
  if (!(await isInGame(svc, match, userId))) throw new ActionError(403, 'Join the game first, then invite people to it.');
  if (match.status !== 'open') throw new ActionError(409, match.status === 'full' ? 'This game is already full.' : 'This game is not open.');
  if (new Date(match.starts_at).getTime() < now.getTime()) throw new ActionError(409, 'This game has already started.');

  let audience: string;
  let audienceName: string;
  let members: string[];
  if (input.circleId) {
    const { data: me } = await svc.from('circle_members').select('removed_at').eq('circle_id', input.circleId).eq('user_id', userId).maybeSingle();
    if (!me || (me as { removed_at?: string | null }).removed_at) throw new ActionError(403, 'You can only invite circles you are in.');
    const { data: c } = await svc.from('circles').select('name').eq('id', input.circleId).maybeSingle();
    const { data: rows } = await svc.from('circle_members').select('user_id,removed_at').eq('circle_id', input.circleId);
    members = ((rows ?? []) as { user_id: string; removed_at: string | null }[]).filter((r) => !r.removed_at).map((r) => r.user_id);
    audience = `circle:${input.circleId}`;
    audienceName = (c as { name?: string } | null)?.name ?? 'your circle';
  } else {
    const teamId = input.teamId!;
    const { data: me } = await svc.from('team_members').select('user_id').eq('team_id', teamId).eq('user_id', userId).maybeSingle();
    if (!me) throw new ActionError(403, 'You can only invite teams you are in.');
    const { data: t } = await svc.from('teams').select('name').eq('id', teamId).maybeSingle();
    const { data: rows } = await svc.from('team_members').select('user_id').eq('team_id', teamId);
    members = ((rows ?? []) as { user_id: string }[]).map((r) => r.user_id);
    audience = `team:${teamId}`;
    audienceName = (t as { name?: string } | null)?.name ?? 'your team';
  }

  const { data: sent } = await svc.from('match_invites_sent').select('sent_at').eq('match_id', match.id).eq('sender_id', userId).eq('audience', audience).maybeSingle();
  if (sent) throw new ActionError(409, `You already invited ${audienceName} to this game.`);

  const { data: inGame } = await svc.from('match_participants').select('user_id,status').eq('match_id', match.id);
  const already = new Set(((inGame ?? []) as { user_id: string; status: string }[]).filter((r) => r.status === 'joined').map((r) => r.user_id));
  already.add(match.organiser_id);
  already.add(userId);
  const recipients = [...new Set(members)].filter((id) => !already.has(id)).slice(0, MAX_RECIPIENTS);

  await svc.from('match_invites_sent').insert({ match_id: match.id, sender_id: userId, audience, recipients: recipients.length, sent_at: now.toISOString() });
  if (recipients.length) {
    const { data: meName } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
    const from = ((meName as { name?: string | null } | null)?.name ?? '').trim().split(/\s+/)[0] || 'A player';
    await notifyUsers(recipients, 'game_invite', { matchId: match.id, title: match.title, startsAt: match.starts_at, from, via: audienceName });
  }
  const link = await shareLink(svc, userId, { matchId: match.id }, { now });
  return { state: 'sent', matchId: match.id, audience: audienceName, recipients: recipients.length, url: link.url };
}

/**
 * The circle's invite link, to share on WhatsApp. Any member can get it; it is one link per member per circle, reusable,
 * until an admin turns the circle's links off (or the circle is archived).
 */
export async function circleInviteLink(svc: SupabaseClient, userId: string, raw: unknown) {
  const circleId = String((raw as { circleId?: unknown } | null)?.circleId ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(circleId)) throw new ActionError(400, 'Pick a circle.');
  const { data: c } = await svc.from('circles').select('id,name,archived_at').eq('id', circleId).maybeSingle();
  const circle = c as { id: string; name: string; archived_at: string | null } | null;
  if (!circle) throw new ActionError(404, 'Circle not found.');
  if (circle.archived_at) throw new ActionError(409, 'This circle is archived.');
  const { data: m } = await svc.from('circle_members').select('removed_at').eq('circle_id', circle.id).eq('user_id', userId).maybeSingle();
  if (!m || (m as { removed_at: string | null }).removed_at) throw new ActionError(403, 'Join the circle to invite people.');
  const live = async () =>
    ((await svc.from('invite_links').select('*').eq('created_by', userId).eq('circle_id', circle.id).eq('multi_use', true).is('revoked_at', null).maybeSingle()).data as LinkRow | null) ?? null;
  let row = await live();
  if (!row) {
    const { data, error } = await svc.from('invite_links').insert({ code: mintCode(), created_by: userId, circle_id: circle.id, multi_use: true }).select('*').single();
    row = error ? await live() : (data as LinkRow);
    if (!row) throw new ActionError(500, 'Could not make the link. Try again.');
  }
  const url = inviteUrl(row.code);
  return { code: row.code, url, text: `Join ${circle.name} on Chabuka. ${url}`, uses: row.use_count ?? 0 };
}

/** Admins turn off every invite link to the circle (new ones can be made after). */
export async function revokeCircleLinks(svc: SupabaseClient, userId: string, raw: unknown) {
  const circleId = String((raw as { circleId?: unknown } | null)?.circleId ?? '');
  const { data: a } = await svc.from('circle_admins').select('role').eq('circle_id', circleId).eq('user_id', userId).maybeSingle();
  if (!a) throw new ActionError(403, 'Only the circle admins can do that.');
  await svc.from('invite_links').update({ revoked_at: new Date().toISOString() }).eq('circle_id', circleId).is('revoked_at', null);
  return { state: 'revoked' };
}
