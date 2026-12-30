import { UNDER_18_NAME, YOUTH_TEAM_NEEDS_APPROVAL } from '@chabuka/shared';
import * as Sentry from '@sentry/node';
import { placeOf } from './place.js';
import { runsTeamForOrg } from './sportLeads.js';
import * as vb from './venueBooking.js';
import { sendPush } from './push.js';
import { MoveError, StaleError, change, commit, currentEvent, versionOf } from './lifecycle.js';
import type { Write } from './lifecycle.js';
import { notes } from './notes.js';
import * as games from './games.js';
import * as races from './races.js';
import { refusePast } from './pastDates.js';
import * as social from './social.js';
import * as records from './records.js';
import * as handshake from './venueHandshake.js';
import * as invites from './invites.js';
import * as golf from './golf.js';
import * as golfDays from './golfDays.js';
import {
  acceptChallengeSchema,
  describeNote,
  addDisciplineSchema,
  addPlaceSchema,
  announcementSchema,
  answerPollSchema,
  blockUserSchema,
  circleEligibility,
  circleIdSchema,
  joinCircleSchema,
  circleSchema,
  createCircleSchema,
  createPollSchema,
  bookingIdSchema,
  bookingSchema,
  challengeIdSchema,
  challengeSchema,
  competitionEntrySchema,
  competitionIdSchema,
  competitionSchema,
  createInviteLinkSchema,
  addEntryTeamSchema,
  createMatchSchema,
  createTeamSchema,
  createVenueSchema,
  createVenueSlotSchema,
  claimVenueSchema,
  deleteVenueSlotSchema,
  updateVenueSchema,
  updateVenueSlotSchema,
  fixtureSchema,
  inviteCodeSchema,
  matchIdSchema,
  matchSchema,
  normaliseDisciplineName,
  pollSchema,
  postAnnouncementSchema,
  postChallengeSchema,
  postResultSchema,
  proposeTimeSchema,
  registerEntrySchema,
  reportScoreSchema,
  updateMatchSchema,
  createCompetitionV2Schema,
  fixtureIdSchema,
  createSeriesSchema,
  leagueTable,
  pointsRuleOf,
  registerTeamSchema,
  removeSponsorSchema,
  reportResultSchema,
  reviewEntrySchema,
  scheduleFixtureSchema,
  endSeriesSchema,
  seriesIdSchema,
  skipOccurrenceSchema,
  sponsorInputSchema,
  updateCompetitionSchema,
  withdrawEntrySchema,
  removeMemberSchema,
  reportTeamSchema,
  reportUserSchema,
  requestBookingSchema,
  respondBookingSchema,
  setAvailabilitySchema,
  setGameTypesSchema,
  setPositionSchema,
  setRoleSchema,
  setSportsSchema,
  teamIdSchema,
  teamSchema,
  ticketIdSchema,
  ticketSchema,
  updateCircleSchema,
  updateProfileSchema,
  updateTeamSchema,
  venueSchema,
  venueSupportsSport,
  venueSlotSchema,
} from '@chabuka/shared';
import {
  cancelCompetition,
  confirmResult,
  createCompetitionV2,
  createSeries,
  endSeries,
  generateFixtures,
  previewDraw,
  setSeeds,
  joinSeries,
  leaveSeries,
  registerTeam,
  addEntryTeam,
  adjustmentsOf,
  captainLinks,
  leagueRole,
  removeSponsor,
  reportResult,
  reviewEntry,
  scheduleFixture,
  skipOccurrence,
  startKnockout,
  updateCompetition,
  upsertSponsor,
  withdrawEntry,
  withdrawResult,
} from './competitions.js';
import { saveBroadcast, splitMark, voidSplit } from './broadcast.js';
import { createScoreLink, revokeScoreLink } from './scoreLinks.js';
import type {
  UpdateMatchInput,
  ActionResult,
  AddDisciplineInput,
  AddPlaceInput,
  Announcement,
  AnswerPollInput,
  BlockUserInput,
  Booking,
  Challenge,
  Circle,
  Competition,
  CreateCircleInput,
  CreateCompetitionInput,
  CreateInviteLinkInput,
  CreateMatchInput,
  CreatePollInput,
  CreateTeamInput,
  CreateVenueInput,
  CreateVenueSlotInput,
  ClaimVenueInput,
  DeleteVenueSlotInput,
  UpdateVenueInput,
  UpdateVenueSlotInput,
  Fixture,
  Match,
  Poll,
  PostAnnouncementInput,
  PostChallengeInput,
  PostResultInput,
  RegisterEntryInput,
  RemoveMemberInput,
  ReportScoreInput,
  ReportTeamInput,
  ReportUserInput,
  RequestBookingInput,
  SetAvailabilityInput,
  SetGameTypesInput,
  SetPositionInput,
  SetRoleInput,
  SetSportsInput,
  Team,
  Ticket,
  UpdateCircleInput,
  UpdateProfileInput,
  UpdateTeamInput,
  Venue,
  VenueSlot,
} from '@chabuka/shared';
import { availableActions, pollIsOpen } from '@chabuka/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServiceClient } from './supabase.js';
import { guardiansFor, refuseIfMinor, refuseUnlessCrowd, onlyThoseWhoFit } from './guardians.js';
import { isYouthSide, YOUTH_NO_LINK } from './roster.js';
import { requireCircleTeams } from './circles.js';
import { z } from 'zod';
import { feesFrom, requireActiveTeam } from './fees.js';
import { personCannotRun } from '@chabuka/shared';

export class ActionError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function dbError(error: { message: string }): ActionError {
  return new ActionError(500, error.message);
}

async function loadMatch(db: SupabaseClient, matchId: string): Promise<Match> {
  const { data, error } = await db.from('matches').select('*').eq('id', matchId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new ActionError(404, 'Match not found.');
  return matchSchema.parse(data);
}

async function joinedCount(db: SupabaseClient, matchId: string): Promise<number> {
  const { count, error } = await db
    .from('match_participants')
    .select('user_id', { count: 'exact', head: true })
    .eq('match_id', matchId)
    .eq('status', 'joined');
  if (error) throw dbError(error);
  return count ?? 0;
}

function resultFor(
  match: Match,
  userId: string,
  isParticipant: boolean,
  count: number,
  state: string,
): ActionResult {
  return {
    state,
    actions: availableActions({
      status: match.status,
      kind: match.kind,
      isOrganiser: match.organiser_id === userId,
      isParticipant,
      joinedCount: count,
      capacity: match.capacity,
    }),
    joinedCount: count,
    capacity: match.capacity,
  };
}

/** A new game is ahead of now (a few minutes' grace for a phone's clock) and within two years. */
function refuseOddStart(startsAt: string): void {
  const at = Date.parse(startsAt);
  if (at < Date.now() - 10 * 60_000) throw new ActionError(409, 'Pick a time in the future.');
  if (at > Date.now() + 731 * 86_400_000) throw new ActionError(409, 'Pick a date within the next two years.');
}

// The organiser counts as the first player, so fill counts are real from
// the start and one person can host and play at once.
export async function createMatch(
  db: SupabaseClient,
  userId: string,
  input: CreateMatchInput,
): Promise<ActionResult & { matchId: string }> {
  refuseOddStart(input.startsAt);
  const crowd = input.crowd ?? 'adults';
  await refuseUnlessCrowd(privilegedClient(db), userId, crowd, "Under-18s don't host open games on Chabuka. They play through their team, school or club.");
  // Sharing a new game to a circle: only into a circle you are in, and not an archived one.
  if (input.circleId) {
    const { data: cm } = await privilegedClient(db).from('circle_members').select('removed_at').eq('circle_id', input.circleId).eq('user_id', userId).maybeSingle();
    if (!cm || (cm as { removed_at: string | null }).removed_at) throw new ActionError(403, 'You can only share a game to a circle you are in.');
    const { data: cc } = await privilegedClient(db).from('circles').select('archived_at,genders').eq('id', input.circleId).maybeSingle();
    if ((cc as { archived_at?: string | null } | null)?.archived_at) throw new ActionError(409, 'That circle is archived.');
    // A women's or men's game is not announced to a mixed circle: the post says when and where.
    const genders = (cc as { genders?: string[] | null } | null)?.genders ?? [];
    if (crowd !== 'adults' && !(genders.length && genders.every((g) => (crowd === 'women' ? /^(w|f)/i : /^m/i).test(g.trim())))) {
      throw new ActionError(409, `A ${crowd}-only game can only be shared to a ${crowd}-only circle.`);
    }
  }
  let venueName: string | null = null;
  if (input.venueId) {
    const venue = await loadVenue(db, input.venueId);
    venueName = venue.name;
    const { data: sportRow } = await db.from('sports').select('name').eq('id', input.sportId).maybeSingle();
    const sportName = (sportRow as { name?: string } | null)?.name ?? '';
    if (!venueSupportsSport(venue.sports, sportName)) {
      throw new ActionError(
        400,
        `${venue.name} doesn't host ${sportName || 'that sport'} — pick a venue with the right courts, or drop a pin.`,
      );
    }
  }
  // The game and its host's place are saved together: a game never exists without its host.
  const matchId = crypto.randomUUID();
  await commit(privilegedClient(db), {
    event: { entity: 'matches', entity_id: matchId, type: 'create', actor_id: userId },
    writes: [
      {
        op: 'insert',
        table: 'matches',
        row: {
          id: matchId,
          organiser_id: userId,
          sport_id: input.sportId,
          title: input.title,
          starts_at: input.startsAt,
          venue_id: input.venueId ?? null,
          place_id: input.placeId ?? null,
          venue_name: input.venueName ?? null,
          lat: input.lat ?? null,
          lng: input.lng ?? null,
          area: input.area,
          format: input.format ?? null,
          capacity: input.capacity ?? null,
          level: input.level,
          kind: 'players',
          visibility: input.visibility,
          crowd,
          status: 'open',
          notes: input.notes ?? null,
          circle_id: input.circleId ?? null,
        },
      },
      { op: 'insert', table: 'match_participants', row: { match_id: matchId, user_id: userId, status: 'joined' } },
    ],
  });

  // Asking the venue for the slot ties the game to its booking. A refused request
  // never blocks the game itself: the organiser can retry from the venue page.
  let booking: unknown = null;
  if (input.slotId && input.venueId) {
    try {
      booking = await requestBooking(db, userId, { venueId: input.venueId, slotId: input.slotId, matchId });
    } catch (err) {
      booking = { error: err instanceof ActionError ? err.message : 'Could not request the slot.' };
    }
  }
  const match = await loadMatch(db, matchId);
  const count = await joinedCount(db, matchId);
  // A game in a circle is a post in that channel (members are told by their notification level).
  if (input.circleId) {
    const when = new Date(match.starts_at).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: (await placeOf(privilegedClient(db), 'matches', match.id)).zone });
    await social.autoPost(privilegedClient(db), input.circleId, 'game', { type: 'match', id: matchId }, `New game: ${input.title}, ${when}.`, userId);
  }
  // A public game at a venue: people who follow that venue hear about it (not the organiser).
  if (input.venueId && input.visibility === 'public') {
    const followers = await social.followersOf(privilegedClient(db), 'venue', input.venueId).catch(() => [] as string[]);
    const told = await onlyThoseWhoFit(privilegedClient(db), crowd, followers.filter((id) => id !== userId));
    await notifyUsers(told, 'venue_new_game', {
      matchId,
      venueId: input.venueId,
      title: venueName ?? 'A venue you follow',
      game: input.title,
      startsAt: match.starts_at,
    });
  }
  return { matchId, ...resultFor(match, userId, true, count, 'organiser'), ...(booking ? { booking } : {}) };
}

/** A player's first name from their public card, or null. Never fails the caller. */
export async function firstNameOf(db: SupabaseClient, userId: string): Promise<string | null> {
  try {
    const { data } = await privilegedClient(db).from('public_profiles').select('name').eq('id', userId).maybeSingle();
    const first = ((data as { name?: string | null } | null)?.name ?? '').trim().split(/\s+/)[0];
    return first || null;
  } catch {
    return null;
  }
}

export async function joinMatch(
  db: SupabaseClient,
  userId: string,
  matchId: string,
): Promise<ActionResult> {
  const match = await loadMatch(db, matchId);
  if (match.kind !== 'players') {
    throw new ActionError(409, 'Team matches are set up through challenges.');
  }
  if (match.status !== 'open' && match.status !== 'full') {
    throw new ActionError(409, 'This match is not open.');
  }
  if (new Date(match.starts_at).getTime() < Date.now()) {
    throw new ActionError(409, 'This has already started or finished.');
  }
  await refuseUnlessCrowd(privilegedClient(db), userId, match.crowd, "Under-18s don't join open pickup games on Chabuka. They play through their team, school or club.");
  const taken = await games.takePlace(privilegedClient(db), userId, matchId);
  const after = await joinedCount(db, matchId);
  // Already in (the organiser always is): a clear state, so Gaffer and the app don't report a fresh join.
  const state = taken.changed ? 'joined' : match.organiser_id === userId ? 'already_organiser' : 'already_joined';
  return resultFor({ ...match, status: taken.game.status as Match['status'] }, userId, true, after, state);
}

export async function withdrawMatch(
  db: SupabaseClient,
  userId: string,
  matchId: string,
): Promise<ActionResult> {
  const match = await loadMatch(db, matchId);
  const left = await games.leavePlace(privilegedClient(db), userId, matchId);
  const count = await joinedCount(db, matchId);
  const state = match.organiser_id === userId ? 'organiser' : 'not_joined';
  return resultFor({ ...match, status: left.game.status as Match['status'] }, userId, false, count, state);
}

async function loadTeam(db: SupabaseClient, teamId: string): Promise<Team> {
  const { data, error } = await db.from('teams').select('*').eq('id', teamId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new ActionError(404, 'Team not found.');
  return teamSchema.parse(data);
}

async function loadChallenge(db: SupabaseClient, challengeId: string): Promise<Challenge> {
  const { data, error } = await db.from('challenges').select('*').eq('id', challengeId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new ActionError(404, 'Challenge not found.');
  return challengeSchema.parse(data);
}

async function myTeamRole(
  db: SupabaseClient,
  teamId: string,
  userId: string,
): Promise<'owner' | 'captain' | 'player' | null> {
  const { data, error } = await db
    .from('team_members')
    .select('role')
    .eq('team_id', teamId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw dbError(error);
  const role = (data as { role?: unknown } | null)?.role;
  return role === 'owner' || role === 'captain' || role === 'player' ? role : null;
}

async function requireCaptain(db: SupabaseClient, teamId: string, userId: string): Promise<void> {
  const role = await myTeamRole(db, teamId, userId);
  // A school's or club's director, and the lead of the team's sport, run it without being on it.
  if (role !== 'owner' && role !== 'captain' && !(await runsTeamForOrg(privilegedClient(db), teamId, userId))) {
    throw new ActionError(403, 'Only a team captain or owner can do that.');
  }
}

function challengeResult(challenge: Challenge, actions: string[]): unknown {
  return { state: challenge.status, actions, challenge };
}

export async function createTeam(
  db: SupabaseClient,
  userId: string,
  input: CreateTeamInput,
): Promise<unknown> {
  if (UNDER_18_NAME.test(input.name)) throw new ActionError(403, YOUTH_TEAM_NEEDS_APPROVAL);
  const { data, error } = await db
    .from('teams')
    .insert({
      name: input.name,
      sport_id: input.sportId,
      category: input.category,
      city: input.city ?? null,
      area: input.area,
      logo_url: input.logoUrl ?? null,
      created_by: userId,
    })
    .select('id')
    .single();
  if (error) throw dbError(error);
  const teamId = (data as { id: string }).id;
  const { error: memberErr } = await db
    .from('team_members')
    .insert({ team_id: teamId, user_id: userId, role: 'owner' });
  if (memberErr) throw dbError(memberErr);
  const team = await loadTeam(db, teamId);
  return { state: 'created', actions: ['post_challenge'], team };
}

export async function postChallenge(
  db: SupabaseClient,
  userId: string,
  input: PostChallengeInput,
): Promise<unknown> {
  const team = await loadTeam(db, input.teamId);
  await requireCaptain(db, team.id, userId);
  if (feesFrom()) await requireActiveTeam(privilegedClient(db), team.id, 'post a challenge');
  if (new Date(input.windowEnd).getTime() <= new Date(input.windowStart).getTime()) {
    throw new ActionError(400, 'The window must end after it starts.');
  }
  if (new Date(input.windowEnd).getTime() < Date.now()) throw new ActionError(400, 'That time has already passed.');
  const opponent = input.opponentTeamId ? await loadTeam(db, input.opponentTeamId) : null;
  if (opponent?.id === team.id) throw new ActionError(409, 'A team cannot challenge itself.');
  if (opponent && opponent.sport_id !== team.sport_id) throw new ActionError(409, 'That team plays a different sport.');
  if (input.circleId) await requireCircleTeams(privilegedClient(db), input.circleId, [team.id, ...(opponent ? [opponent.id] : [])]);
  await refuseSameChallenge(db, team.id, opponent?.id ?? null, input.windowStart, input.windowEnd);
  const { data, error } = await privilegedClient(db)
    .from('challenges')
    .insert({
      team_id: team.id,
      sport_id: team.sport_id,
      format: input.format ?? null,
      level: input.level,
      window_start: input.windowStart,
      window_end: input.windowEnd,
      area: input.area,
      radius_km: input.radiusKm,
      status: 'open',
      created_by: userId,
      ...(opponent ? { target_team_id: opponent.id } : {}),
      ...(input.circleId ? { circle_id: input.circleId } : {}),
    })
    .select('id')
    .single();
  if (error) throw dbError(error);
  const challenge = await loadChallenge(db, (data as { id: string }).id);
  if (opponent) {
    await notifyUsers(await leaders(privilegedClient(db), [opponent.id]), 'team_challenged', { teamId: opponent.id, teamName: team.name, venue: input.area, startsAt: input.windowStart });
  }
  return challengeResult(challenge, []);
}

/** The same opponent and the same time is one challenge, not two games. */
async function refuseSameChallenge(db: SupabaseClient, teamId: string, opponentId: string | null, start: string, end: string): Promise<void> {
  const { data, error } = await db.from('challenges').select('status,match_id,target_team_id,opponent_team_id,window_start,window_end').eq('team_id', teamId);
  if (error) throw dbError(error);
  const rows = (data ?? []) as { status: string; match_id: string | null; target_team_id?: string | null; opponent_team_id?: string | null; window_start: string; window_end: string }[];
  for (const c of rows) {
    if (Date.parse(c.window_start) !== Date.parse(start) || Date.parse(c.window_end) !== Date.parse(end)) continue;
    if (c.status === 'open' || c.status === 'reschedule_proposed') {
      if ((c.target_team_id ?? null) === opponentId) throw new ActionError(409, 'You already have this challenge open.');
    } else if (c.status === 'accepted' && c.match_id && opponentId && c.opponent_team_id === opponentId) {
      const { data: m } = await db.from('matches').select('status').eq('id', c.match_id).maybeSingle();
      if ((m as { status?: string } | null)?.status !== 'cancelled') throw new ActionError(409, 'You already have a game with them at this time.');
    }
  }
}

// Writes that must land on rows the caller does not own (an opponent
// accepting/declining/proposing on the poster's challenge and match) cannot
// ride the caller's JWT past RLS. The action-layer checks above already ran,
// so the service client finishes the agreed writes. Falls back to the
// caller's client only where no server env exists (unit tests).
function privilegedClient(db: SupabaseClient): SupabaseClient {
  try {
    return createServiceClient();
  } catch {
    return db;
  }
}

/** A challenge as it is now, with the version a change must still find when it saves. */
async function challengeNow(svc: SupabaseClient, id: string): Promise<{ challenge: Challenge; version: number | null }> {
  const version = await versionOf(svc, 'challenges', id);
  return { challenge: await loadChallenge(svc, id), version };
}

/** After this nobody can answer it any more: the time offered has passed. */
const challengeEnds = (c: Challenge) => new Date(c.proposed_starts_at ?? c.window_end).getTime();

const leaders = async (svc: SupabaseClient, teamIds: (string | null | undefined)[]) => {
  const ids = teamIds.filter((t): t is string => !!t);
  if (!ids.length) return [];
  const { data } = await svc.from('team_members').select('user_id,role').in('team_id', ids).in('role', ['owner', 'captain']);
  return ((data ?? []) as { user_id: string }[]).map((m) => m.user_id);
};

export async function acceptChallenge(
  db: SupabaseClient,
  userId: string,
  challengeId: string,
  opponentTeamId: string,
  startsAt?: string,
): Promise<unknown> {
  // The game and the challenge belong to other people too, so the service client saves them; the captain checks are here.
  const svc = privilegedClient(db);
  const matchId = await change(async () => {
    const { challenge, version } = await challengeNow(svc, challengeId);
    const acceptingOwnProposal = challenge.status === 'reschedule_proposed';
    if (challenge.status !== 'open' && !acceptingOwnProposal) {
      throw new ActionError(409, challenge.status === 'accepted' ? 'This challenge has already been accepted.' : 'This challenge is no longer open.');
    }
    // Open: the opponent captain accepts. Another time proposed: the posting captain accepts that time.
    const actingTeamId = acceptingOwnProposal ? challenge.team_id : opponentTeamId;
    const opponentId = acceptingOwnProposal ? challenge.opponent_team_id : opponentTeamId;
    if (!opponentId) throw new ActionError(409, 'No opponent team on this challenge.');
    if (challenge.target_team_id && opponentId !== challenge.target_team_id) throw new ActionError(403, 'This challenge was sent to another team.');
    if (!acceptingOwnProposal && opponentId === challenge.team_id) {
      throw new ActionError(409, 'A team cannot accept its own challenge.');
    }
    await requireCaptain(svc, actingTeamId, userId);
    await requireActiveTeam(svc, actingTeamId, 'accept a challenge');
    if (challenge.circle_id) await requireCircleTeams(svc, challenge.circle_id, [challenge.team_id, opponentId]);
    const inCircle = challenge.circle_id ? { circle_id: challenge.circle_id } : {};
    const [home, away] = await Promise.all([loadTeam(svc, challenge.team_id), loadTeam(svc, opponentId)]);
    if (home.sport_id !== away.sport_id) throw new ActionError(409, 'That team plays a different sport.');
    // Taken up part-way through the window: the game starts from now, not in the past.
    // Sent with a booked pitch: the game is already in the calendar, at that time.
    const booked = challenge.target_team_id ? challenge.match_id : null;
    if (booked) {
      const { data } = await svc.from('matches').select('status').eq('id', booked).maybeSingle();
      if (!data || (data as { status: string }).status === 'cancelled') throw new ActionError(409, 'That game was called off.');
    }
    const wanted = challenge.proposed_starts_at ?? (booked ? undefined : startsAt) ?? challenge.window_start;
    const inWindow = !challenge.proposed_starts_at && !startsAt && new Date(challenge.window_end).getTime() > Date.now();
    const starts = new Date(wanted).getTime() < Date.now() && inWindow ? new Date().toISOString() : wanted;
    if (new Date(starts).getTime() < Date.now() - 60_000) throw new ActionError(409, 'That time has already passed. Agree a new one.');
    const id = booked ?? crypto.randomUUID();
    const title = `${home.name} vs ${away.name}`;
    await commit(svc, {
      checks: [{ table: 'challenges', id: challenge.id, version }],
      event: {
        entity: 'challenges',
        entity_id: challenge.id,
        type: 'accept',
        actor_id: userId,
        data: { matchId: id, ...notes(userId, [{ to: await leaders(svc, [home.id, away.id]), type: 'challenge_accepted', payload: { matchId: id, title, startsAt: starts } }]) },
      },
      writes: [
        booked
          ? { op: 'update', table: 'matches', where: { id }, set: { title, kind: 'team-vs-team', visibility: 'public', capacity: 22, ...inCircle }, expect: 1 }
          : {
              op: 'insert',
              table: 'matches',
              row: {
                id,
                organiser_id: challenge.created_by,
                sport_id: challenge.sport_id,
                title,
                starts_at: starts,
                area: challenge.area ?? null,
                format: challenge.format ?? null,
                capacity: 22,
                level: challenge.level ?? null,
                kind: 'team-vs-team',
                visibility: 'public',
                status: 'open',
                ...inCircle,
              },
            },
        { op: 'update', table: 'challenges', where: { id: challenge.id }, set: { status: 'accepted', opponent_team_id: opponentId, match_id: id }, expect: 1 },
      ],
    });
    return id;
  });
  const agreed = await loadChallenge(svc, challengeId);
  if (agreed.circle_id) {
    const { data: m } = await svc.from('matches').select('title').eq('id', matchId).maybeSingle();
    await social.autoPost(svc, agreed.circle_id, 'game', { type: 'match', id: matchId }, `Challenge accepted: ${(m as { title?: string } | null)?.title ?? 'a game'}.`, userId);
  }
  return { state: 'accepted', actions: ['directions'], challenge: await loadChallenge(svc, challengeId), matchId };
}

/** The team that posted a challenge calls it off; a team that proposed another time takes the proposal back, which leaves the challenge open for others. */
export async function declineChallenge(
  db: SupabaseClient,
  userId: string,
  challengeId: string,
  opponentTeamId?: string,
): Promise<unknown> {
  const svc = privilegedClient(db);
  await change(async () => {
    const { challenge, version } = await challengeNow(svc, challengeId);
    if (challenge.status !== 'open' && challenge.status !== 'reschedule_proposed') {
      throw new ActionError(409, 'This challenge is no longer open.');
    }
    const role = await myTeamRole(svc, challenge.team_id, userId);
    const poster = role === 'owner' || role === 'captain';
    // The team it was sent to can say no; the other side's booking and game stay.
    const sentTo = !poster && challenge.status === 'open' ? (challenge.target_team_id ?? null) : null;
    if (!poster) {
      const other = sentTo ?? challenge.opponent_team_id;
      if (!other || (opponentTeamId && opponentTeamId !== other)) throw new ActionError(403, 'Only the team that posted this challenge can call it off.');
      await requireCaptain(svc, other, userId);
    }
    const team = await loadTeam(svc, poster ? challenge.team_id : (sentTo ?? challenge.opponent_team_id!));
    const hear = poster ? (challenge.opponent_team_id ?? challenge.target_team_id) : challenge.team_id;
    await commit(svc, {
      checks: [{ table: 'challenges', id: challenge.id, version }],
      event: {
        entity: 'challenges',
        entity_id: challenge.id,
        type: poster || sentTo ? 'decline' : 'withdraw_time',
        actor_id: userId,
        data: notes(userId, [{ to: await leaders(svc, [hear]), type: poster || sentTo ? 'challenge_declined' : 'challenge_time_withdrawn', payload: { teamName: team.name, teamId: challenge.team_id, ...(sentTo ? { turnedDown: true } : {}) } }]),
      },
      writes: [
        {
          op: 'update',
          table: 'challenges',
          where: { id: challenge.id },
          set: poster || sentTo ? { status: 'declined' } : { status: 'open', opponent_team_id: null, proposed_starts_at: null },
          expect: 1,
        },
      ],
    });
  });
  return challengeResult(await loadChallenge(svc, challengeId), []);
}

export async function proposeTime(
  db: SupabaseClient,
  userId: string,
  challengeId: string,
  opponentTeamId: string,
  proposedStartsAt: string,
): Promise<unknown> {
  const svc = privilegedClient(db);
  if (new Date(proposedStartsAt).getTime() < Date.now()) throw new ActionError(400, 'Pick a time in the future.');
  await change(async () => {
    const { challenge, version } = await challengeNow(svc, challengeId);
    if (challenge.status !== 'open') {
      throw new ActionError(409, challenge.status === 'reschedule_proposed' ? 'Another team has already proposed a time. Wait for the answer.' : 'This challenge is no longer open.');
    }
    if (opponentTeamId === challenge.team_id) {
      throw new ActionError(409, 'A team cannot propose a time on its own challenge.');
    }
    // Sent with a booked pitch, the time is fixed. Sent to one team without one, only they may suggest another.
    if (challenge.target_team_id && challenge.match_id) throw new ActionError(409, 'The pitch is booked for this time. Accept it or turn it down.');
    if (challenge.target_team_id && opponentTeamId !== challenge.target_team_id) throw new ActionError(403, 'This challenge was sent to another team.');
    await requireCaptain(svc, opponentTeamId, userId);
    const team = await loadTeam(svc, opponentTeamId);
    if (team.sport_id !== challenge.sport_id) throw new ActionError(409, 'That team plays a different sport.');
    if (challenge.circle_id) await requireCircleTeams(svc, challenge.circle_id, [challenge.team_id, opponentTeamId]);
    await commit(svc, {
      checks: [{ table: 'challenges', id: challenge.id, version }],
      event: {
        entity: 'challenges',
        entity_id: challenge.id,
        type: 'propose',
        actor_id: userId,
        data: notes(userId, [{ to: await leaders(svc, [challenge.team_id]), type: 'challenge_time_proposed', payload: { challengeId: challenge.id, teamName: team.name, teamId: challenge.team_id, startsAt: proposedStartsAt } }]),
      },
      writes: [{ op: 'update', table: 'challenges', where: { id: challenge.id }, set: { status: 'reschedule_proposed', opponent_team_id: opponentTeamId, proposed_starts_at: proposedStartsAt }, expect: 1 }],
    });
  });
  return challengeResult(await loadChallenge(svc, challengeId), []);
}

/** Nobody answered in time: the challenge lapses and its team hears so. */
export async function expireChallenge(svc: SupabaseClient, challengeId: string, now: Date = new Date()): Promise<boolean> {
  return change(async () => {
    const { challenge, version } = await challengeNow(svc, challengeId);
    if ((challenge.status !== 'open' && challenge.status !== 'reschedule_proposed') || challengeEnds(challenge) > now.getTime()) return false;
    await commit(svc, {
      checks: [{ table: 'challenges', id: challenge.id, version }],
      event: { entity: 'challenges', entity_id: challenge.id, type: 'expire', data: notes(null, [{ to: await leaders(svc, [challenge.team_id]), type: 'challenge_expired', payload: { teamId: challenge.team_id } }]) },
      writes: [{ op: 'update', table: 'challenges', where: { id: challenge.id }, set: { status: 'expired' }, expect: 1 }],
    });
    return true;
  });
}

// --- Team availability polls: captains ask "who's in?", members answer. ---
async function loadPoll(db: SupabaseClient, pollId: string): Promise<Poll> {
  const { data, error } = await db.from('polls').select('*').eq('id', pollId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new ActionError(404, 'Poll not found.');
  return pollSchema.parse(data);
}

async function requireTeamMember(db: SupabaseClient, teamId: string, userId: string): Promise<void> {
  const { data, error } = await db
    .from('team_members')
    .select('role')
    .eq('team_id', teamId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new ActionError(403, 'Only team members can do that.');
}

export async function createPoll(
  db: SupabaseClient,
  userId: string,
  input: CreatePollInput,
): Promise<unknown> {
  await requireTeamMember(db, input.teamId, userId);
  const { data, error } = await db
    .from('polls')
    .insert({
      team_id: input.teamId,
      created_by: userId,
      question: input.question,
      closes_at: input.closesAt ?? null,
      status: 'open',
    })
    .select('id')
    .single();
  if (error) throw dbError(error);
  const poll = await loadPoll(db, (data as { id: string }).id);
  const { data: members } = await db.from('team_members').select('user_id').eq('team_id', input.teamId);
  const others = ((members ?? []) as { user_id: string }[]).map((m) => m.user_id).filter((id) => id !== userId);
  await notifyUsers(others, 'poll_created', { pollId: poll.id, teamId: input.teamId, question: input.question });
  return { state: 'open', actions: ['answer_poll'], poll };
}

export async function answerPoll(
  db: SupabaseClient,
  userId: string,
  input: AnswerPollInput,
): Promise<unknown> {
  const poll = await loadPoll(db, input.pollId);
  if (!pollIsOpen(poll)) throw new ActionError(409, 'This poll is closed.');
  await requireTeamMember(db, poll.team_id, userId);
  const { error } = await db
    .from('poll_responses')
    .upsert({ poll_id: poll.id, user_id: userId, response: input.response }, { onConflict: 'poll_id,user_id' });
  if (error) throw dbError(error);
  return { state: 'answered', actions: ['answer_poll'], pollId: poll.id, response: input.response };
}

// --- Post-game scores on casual matches (tournaments use post_result). ---
export async function reportScore(
  db: SupabaseClient,
  userId: string,
  input: ReportScoreInput,
): Promise<unknown> {
  const match = await loadMatch(db, input.matchId);
  const out = await games.reportMatchScore(privilegedClient(db), userId, input);
  return { state: out.result === 'corrected' ? 'corrected' : 'reported', actions: [], match: { ...match, ...matchSchema.parse(out.game) } };
}

// --- Organiser game management: edit, move, cancel, close out. ---
export async function updateMatch(
  db: SupabaseClient,
  userId: string,
  input: UpdateMatchInput,
): Promise<unknown> {
  await loadMatch(privilegedClient(db), input.matchId);
  const out = await games.changeMatch(privilegedClient(db), userId, input);
  return { state: out.changed ? 'updated' : 'unchanged', actions: [], match: matchSchema.parse(out.game) };
}

// --- Venue system (Amendment 3): profiles, dashboard, free bookings ---
// All bookings and tickets are free; confirming a booking issues its ticket.

async function loadVenue(db: SupabaseClient, venueId: string): Promise<Venue> {
  const { data, error } = await db.from('venues').select('*').eq('id', venueId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new ActionError(404, 'Venue not found.');
  return venueSchema.parse(data);
}

async function loadSlot(db: SupabaseClient, slotId: string): Promise<VenueSlot> {
  const { data, error } = await db.from('venue_slots').select('*').eq('id', slotId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new ActionError(404, 'Slot not found.');
  return venueSlotSchema.parse(data);
}

async function loadBooking(db: SupabaseClient, bookingId: string): Promise<Booking> {
  const { data, error } = await db.from('bookings').select('*').eq('id', bookingId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new ActionError(404, 'Booking not found.');
  return bookingSchema.parse(data);
}

async function requireVenueOwner(db: SupabaseClient, venueId: string, userId: string): Promise<Venue> {
  const venue = await loadVenue(db, venueId);
  if (venue.owner_id !== userId) {
    throw new ActionError(403, 'Only the venue owner can do that.');
  }
  return venue;
}

async function confirmedForSlot(db: SupabaseClient, slotId: string): Promise<number> {
  const { count, error } = await db
    .from('bookings')
    .select('id', { count: 'exact', head: true })
    .eq('slot_id', slotId)
    .eq('status', 'confirmed');
  if (error) throw dbError(error);
  return count ?? 0;
}

export async function createVenue(
  db: SupabaseClient,
  userId: string,
  input: CreateVenueInput,
): Promise<unknown> {
  const { data, error } = await db
    .from('venues')
    .insert({
      owner_id: userId,
      google_place_id: input.googlePlaceId ?? null,
      name: input.name,
      area: input.area,
      lat: input.lat ?? null,
      lng: input.lng ?? null,
      sports: input.sports,
      facility_types: input.facilityTypes,
      price_note: input.priceNote || null,
      contact: input.contact ?? null,
      photos: [],
      // Always starts pending: a platform admin approves it before anyone else sees it.
      status: 'pending',
    })
    .select('id')
    .single();
  if (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new ActionError(409, 'This place is already listed on Chabuka.');
    }
    throw dbError(error);
  }
  const venue = await loadVenue(db, (data as { id: string }).id);
  // Tell the admins a venue is waiting. Best effort: the admin screen lists it anyway.
  try {
    const { data: admins } = await createServiceClient().from('platform_admins').select('user_id');
    const adminIds = ((admins ?? []) as { user_id: string }[]).map((a) => a.user_id);
    await notifyUsers(adminIds, 'venue_pending', { venueId: venue.id, title: input.name });
  } catch {
    // never blocks the owner
  }
  return { state: 'pending_review', actions: ['create_venue_slot'], venue };
}

export async function createVenueSlot(
  db: SupabaseClient,
  userId: string,
  input: CreateVenueSlotInput,
): Promise<unknown> {
  await requireVenueOwner(db, input.venueId, userId);
  if (new Date(input.endsAt).getTime() <= new Date(input.startsAt).getTime()) {
    throw new ActionError(400, 'The slot must end after it starts.');
  }
  if (input.price !== undefined && !input.currency) {
    throw new ActionError(400, 'Give the currency for a priced slot.');
  }
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  if (new Date(input.endsAt).getTime() < Date.now()) throw new ActionError(400, 'That time has already passed.');
  const svc = privilegedClient(db);
  return change(async () => {
  const venueVersion = await versionOf(svc, 'venues', input.venueId);
  // Block publishing a window that overlaps an existing slot: the usual mistake with
  // weekly repeats, and the calendar would otherwise show two slots for one time.
  const firstStart = new Date(input.startsAt).getTime();
  const lastEnd = new Date(input.endsAt).getTime() + (input.repeatWeeks - 1) * weekMs;
  const { data: existing, error: existingErr } = await svc
    .from('venue_slots')
    .select('starts_at,ends_at')
    .eq('venue_id', input.venueId)
    .lt('starts_at', new Date(lastEnd).toISOString())
    .gt('ends_at', new Date(firstStart).toISOString());
  if (existingErr) throw dbError(existingErr);
  const taken = ((existing ?? []) as { starts_at: string; ends_at: string }[]).map((r) => [
    new Date(r.starts_at).getTime(),
    new Date(r.ends_at).getTime(),
  ]);
  for (let i = 0; i < input.repeatWeeks; i++) {
    const a = firstStart + i * weekMs;
    const b = new Date(input.endsAt).getTime() + i * weekMs;
    if (taken.some(([ts, te]) => ts! < b && te! > a)) {
      throw new ActionError(409, 'You already have a slot that overlaps these times. Edit or delete it first.');
    }
  }
  const rows = Array.from({ length: input.repeatWeeks }, (_, i) => ({
    id: crypto.randomUUID(),
    venue_id: input.venueId,
    starts_at: new Date(new Date(input.startsAt).getTime() + i * weekMs).toISOString(),
    ends_at: new Date(new Date(input.endsAt).getTime() + i * weekMs).toISOString(),
    capacity: input.capacity,
    price: input.price ?? null,
    currency: input.price !== undefined ? (input.currency ?? null) : null,
  }));
  // Counted as a change to the venue, so pressing the button twice can't publish the same times twice.
  await commit(svc, { checks: [{ table: 'venues', id: input.venueId, version: venueVersion, touch: true }], writes: [{ op: 'insert', table: 'venue_slots', rows }] });
  return { state: 'created', actions: ['request_booking'], slot: await loadSlot(svc, rows[0]!.id), created: rows.length };
  });
}

type BookingNow = Booking & { space_id?: string | null };
async function bookingNow(svc: SupabaseClient, id: string): Promise<{ booking: BookingNow; version: number | null }> {
  const version = await versionOf(svc, 'bookings', id);
  const { data } = await svc.from('bookings').select('space_id').eq('id', id).maybeSingle();
  return { booking: { ...(await loadBooking(svc, id)), space_id: (data as { space_id?: string | null } | null)?.space_id ?? null }, version };
}
const venueNameOf = async (svc: SupabaseClient, venueId: string) => ((await svc.from('venues').select('name').eq('id', venueId).maybeSingle()).data as { name?: string } | null)?.name ?? '';

/** Everyone who runs a venue: its owner and staff. */
async function venueManagers(svc: SupabaseClient, venueId: string, ownerId: string | null | undefined): Promise<string[]> {
  const { data } = await svc.from('venue_staff').select('user_id').eq('venue_id', venueId);
  return [...(ownerId ? [ownerId] : []), ...((data ?? []) as { user_id: string }[]).map((r) => r.user_id)];
}

export async function requestBooking(
  db: SupabaseClient,
  userId: string,
  input: RequestBookingInput,
): Promise<unknown> {
  const svc = privilegedClient(db);
  const venue = await loadVenue(svc, input.venueId);
  if (venue.status !== 'approved') {
    throw new ActionError(409, 'This venue is waiting for approval and cannot take bookings yet.');
  }
  if (input.matchId && (await loadMatch(svc, input.matchId)).organiser_id !== userId) throw new ActionError(403, 'Only the game organiser can book a venue for it.');
  const id = crypto.randomUUID();
  await change(async () => {
    const slotVersion = input.slotId ? await versionOf(svc, 'venue_slots', input.slotId) : null;
    let startsAt = input.requestedStartsAt ?? null;
    if (input.slotId) {
      const slot = await loadSlot(svc, input.slotId);
      if (slot.venue_id !== venue.id) throw new ActionError(400, 'That slot is for another venue.');
      // Paid slots are collected through WaitApp, which is not switched on yet:
      // refuse rather than quietly book a priced slot for free.
      if (slot.price != null && slot.price > 0) {
        throw new ActionError(409, 'This slot is paid. Paid booking is not available yet.');
      }
      startsAt = slot.starts_at;
      const { data: mine } = await svc.from('bookings').select('id').eq('slot_id', slot.id).eq('requester_id', userId).in('status', ['requested', 'confirmed']);
      if (((mine as unknown[]) ?? []).length > 0) throw new ActionError(409, 'You already have a booking for this slot.');
      if ((await confirmedForSlot(svc, slot.id)) >= slot.capacity) throw new ActionError(409, 'This slot is fully booked.');
    }
    if (startsAt && new Date(startsAt).getTime() < Date.now()) throw new ActionError(409, 'That time has already passed.');
    await commit(svc, {
      checks: input.slotId ? [{ table: 'venue_slots', id: input.slotId, version: slotVersion, touch: true }] : [],
      event: {
        entity: 'bookings',
        entity_id: id,
        type: 'request',
        actor_id: userId,
        data: notes(userId, [{ to: await venueManagers(svc, venue.id, venue.owner_id), type: 'booking_requested', payload: { bookingId: id, venueId: venue.id, title: venue.name, startsAt, matchId: input.matchId ?? null } }]),
      },
      writes: [
        {
          op: 'insert',
          table: 'bookings',
          row: { id, venue_id: venue.id, slot_id: input.slotId ?? null, match_id: input.matchId ?? null, requester_id: userId, requested_starts_at: startsAt, status: 'requested', source: 'player' },
        },
      ],
    });
  });
  const booking = await loadBooking(svc, id);
  return { state: booking.status, actions: ['cancel_booking'], booking };
}

export async function respondBooking(
  db: SupabaseClient,
  userId: string,
  bookingId: string,
  decision: 'confirm' | 'decline',
): Promise<unknown> {
  const svc = privilegedClient(db);
  const first = await bookingNow(svc, bookingId);
  if (first.booking.space_id) {
    // A booking of a space needs a free unit: the newer path finds it one.
    const { respondSpaceBooking } = await import('./venueBooking.js');
    await respondSpaceBooking(svc, userId, { venueId: first.booking.venue_id, bookingId, decision });
  } else {
    await requireVenueOwner(svc, first.booking.venue_id, userId);
    await change(async () => {
      const slotVersion = first.booking.slot_id ? await versionOf(svc, 'venue_slots', first.booking.slot_id) : null;
      const { booking, version } = await bookingNow(svc, bookingId);
      if (booking.status !== 'requested') throw new ActionError(409, 'This booking has already been answered.');
      const yes = decision === 'confirm';
      if (yes && booking.requested_starts_at && new Date(booking.requested_starts_at).getTime() < Date.now()) throw new ActionError(409, 'That time has already passed.');
      if (yes && booking.slot_id) {
        const slot = await loadSlot(svc, booking.slot_id);
        if ((await confirmedForSlot(svc, slot.id)) >= slot.capacity) throw new ActionError(409, 'This slot is fully booked.');
      }
      await commit(svc, {
        checks: [
          { table: 'bookings', id: booking.id, version },
          // Counted as a change to the slot, so two confirmations can't both take its last place.
          ...(yes && booking.slot_id ? [{ table: 'venue_slots', id: booking.slot_id, version: slotVersion, touch: true }] : []),
        ],
        event: {
          entity: 'bookings',
          entity_id: booking.id,
          type: decision,
          actor_id: userId,
          data: notes(userId, [{ to: [booking.requester_id], type: 'booking_answered', payload: { bookingId: booking.id, venueId: booking.venue_id, title: await venueNameOf(svc, booking.venue_id), decision, startsAt: booking.requested_starts_at ?? null } }]),
        },
        writes: [
          { op: 'update', table: 'bookings', where: { id: booking.id }, set: { status: yes ? 'confirmed' : 'declined', decided_by: userId, decided_at: new Date().toISOString() }, expect: 1 },
          ...(yes ? [{ op: 'insert' as const, table: 'tickets', row: { id: crypto.randomUUID(), booking_id: booking.id, user_id: booking.requester_id, code: ticketCode(), status: 'issued' } }] : []),
        ],
      });
    });
  }
  const booking = await loadBooking(svc, bookingId);
  if (decision === 'decline') return { state: 'declined', actions: [], booking };
  const { data } = await svc.from('tickets').select('*').eq('booking_id', bookingId).maybeSingle();
  return { state: booking.status, actions: ['check_in_ticket'], booking, ticket: data ? ticketSchema.parse(data) : null };
}

/** Either side can call a booking off; the other always hears. */
export async function cancelBooking(
  db: SupabaseClient,
  userId: string,
  bookingId: string,
): Promise<unknown> {
  const svc = privilegedClient(db);
  const first = await bookingNow(svc, bookingId);
  if (first.booking.space_id) {
    const { cancelSpaceBooking } = await import('./venueBooking.js');
    await cancelSpaceBooking(svc, userId, { bookingId });
    return { state: 'cancelled', actions: [], booking: await loadBooking(svc, bookingId) };
  }
  await change(async () => {
    const { booking, version } = await bookingNow(svc, bookingId);
    const venue = await loadVenue(svc, booking.venue_id);
    const managers = await venueManagers(svc, venue.id, venue.owner_id);
    const mine = booking.requester_id === userId;
    if (!mine && !managers.includes(userId)) throw new ActionError(403, 'Only the person who booked or the venue can cancel it.');
    if (booking.status !== 'requested' && booking.status !== 'confirmed') throw new ActionError(409, 'This booking is already closed.');
    const { data: used } = await svc.from('tickets').select('id').eq('booking_id', booking.id).eq('status', 'used').maybeSingle();
    if (used) throw new ActionError(409, 'This booking has been used, so it can’t be cancelled.');
    await commit(svc, {
      checks: [{ table: 'bookings', id: booking.id, version }, ...(booking.slot_id ? [{ table: 'venue_slots', id: booking.slot_id, touch: true }] : [])],
      event: {
        entity: 'bookings',
        entity_id: booking.id,
        type: 'cancel',
        actor_id: userId,
        data: notes(userId, [
          mine
            ? { to: managers, type: 'booking_cancelled_by_player', payload: { bookingId: booking.id, venueId: venue.id, title: venue.name, count: 1, startsAt: booking.requested_starts_at ?? null } }
            : { to: [booking.requester_id], type: 'booking_cancelled_by_venue', payload: { bookingId: booking.id, venueId: venue.id, title: venue.name, count: 1, reason: '', startsAt: booking.requested_starts_at ?? null } },
        ]),
      },
      writes: [
        { op: 'update', table: 'bookings', where: { id: booking.id }, set: { status: 'cancelled' }, expect: 1 },
        { op: 'update', table: 'tickets', where: { booking_id: booking.id, status: 'issued' }, set: { status: 'cancelled' } },
      ],
    });
  });
  return { state: 'cancelled', actions: [], booking: await loadBooking(svc, bookingId) };
}

/** A request the venue never answered lapses when its time comes, and the person is told. */
export async function expireBooking(svc: SupabaseClient, bookingId: string, now: Date = new Date()): Promise<boolean> {
  return change(async () => {
    const { booking, version } = await bookingNow(svc, bookingId);
    if (booking.status !== 'requested' || !booking.requested_starts_at || new Date(booking.requested_starts_at).getTime() > now.getTime()) return false;
    await commit(svc, {
      checks: [{ table: 'bookings', id: booking.id, version }],
      event: {
        entity: 'bookings',
        entity_id: booking.id,
        type: 'expire',
        data: notes(null, [{ to: [booking.requester_id], type: 'booking_answered', payload: { bookingId: booking.id, venueId: booking.venue_id, title: await venueNameOf(svc, booking.venue_id), decision: 'expired', startsAt: booking.requested_starts_at } }]),
      },
      writes: [{ op: 'update', table: 'bookings', where: { id: booking.id }, set: { status: 'declined' }, expect: 1 }],
    });
    return true;
  });
}

export const ticketCode = () => `CHB-${crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`;

export async function checkInTicket(
  db: SupabaseClient,
  userId: string,
  ticketId: string,
): Promise<unknown> {
  const svc = privilegedClient(db);
  const load = async (): Promise<Ticket> => {
    const { data, error } = await svc.from('tickets').select('*').eq('id', ticketId).maybeSingle();
    if (error) throw dbError(error);
    if (!data) throw new ActionError(404, 'Ticket not found.');
    return ticketSchema.parse(data);
  };
  await change(async () => {
    const ticket = await load();
    const booking = await loadBooking(svc, ticket.booking_id);
    await requireVenueOwner(svc, booking.venue_id, userId);
    if (ticket.status !== 'issued') throw new ActionError(409, 'This ticket has already been used or cancelled.');
    await commit(svc, {
      event: { entity: 'bookings', entity_id: booking.id, type: 'check_in', actor_id: userId },
      writes: [
        { op: 'update', table: 'tickets', where: { id: ticket.id, status: 'issued' }, set: { status: 'used' }, expect: 1 },
        { op: 'update', table: 'bookings', where: { id: booking.id }, set: { checked_in_at: new Date().toISOString() } },
      ],
    });
  });
  return { state: 'used', actions: [], ticket: await load() };
}

export async function updateVenue(
  db: SupabaseClient,
  userId: string,
  input: UpdateVenueInput,
): Promise<unknown> {
  const venue = await requireVenueOwner(db, input.venueId, userId);
  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) patch['name'] = input.name;
  if (input.area !== undefined) patch['area'] = input.area;
  if (input.sports !== undefined) patch['sports'] = input.sports;
  if (input.facilityTypes !== undefined) patch['facility_types'] = input.facilityTypes;
  if (input.priceNote !== undefined) patch['price_note'] = input.priceNote || null;
  if (input.contact !== undefined) patch['contact'] = input.contact || null;
  if (input.hours !== undefined) patch['hours'] = input.hours || null;
  if (input.photos !== undefined) patch['photos'] = input.photos;
  if (Object.keys(patch).length === 0) throw new ActionError(400, 'Nothing to change.');
  const { error } = await db.from('venues').update(patch).eq('id', venue.id);
  if (error) throw dbError(error);
  const updated = await loadVenue(db, venue.id);
  // Linked to its own WaitApp venue account: the same name, contact and photos land there too (best effort).
  if (updated.waitapp_restaurant_id && (input.name !== undefined || input.contact !== undefined || input.photos !== undefined)) {
    await handshake.pushVenueProfile(
      privilegedClient(db),
      { id: venue.id, owner_id: userId, waitapp_restaurant_id: updated.waitapp_restaurant_id },
      {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.contact !== undefined ? { contact: input.contact || null } : {}),
        ...(input.photos !== undefined ? { photos: input.photos } : {}),
      },
    ).catch(() => false);
  }
  // A new name sends an approved venue back to review (database trigger): say so.
  return {
    state: updated.status === 'pending' && venue.status === 'approved' ? 'pending_review' : 'saved',
    actions: [],
    venue: updated,
  };
}

async function loadSlotForOwner(db: SupabaseClient, slotId: string, userId: string): Promise<VenueSlot> {
  const slot = await loadSlot(db, slotId);
  await requireVenueOwner(db, slot.venue_id, userId);
  return slot;
}

export async function updateVenueSlot(
  db: SupabaseClient,
  userId: string,
  input: UpdateVenueSlotInput,
): Promise<unknown> {
  const svc = privilegedClient(db);
  await change(async () => {
    const version = await versionOf(svc, 'venue_slots', input.slotId);
    const slot = await loadSlotForOwner(svc, input.slotId, userId);
    const startsAt = input.startsAt ?? slot.starts_at;
    const endsAt = input.endsAt ?? slot.ends_at;
    if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
      throw new ActionError(400, 'The slot must end after it starts.');
    }
    const confirmed = await confirmedForSlot(svc, slot.id);
    if (input.capacity !== undefined && input.capacity < confirmed) {
      throw new ActionError(409, `${confirmed} bookings are already confirmed. Capacity cannot go below that.`);
    }
    const timeChanged =
      new Date(startsAt).getTime() !== new Date(slot.starts_at).getTime() ||
      new Date(endsAt).getTime() !== new Date(slot.ends_at).getTime();
    if (timeChanged && confirmed > 0) {
      throw new ActionError(409, 'People already hold confirmed bookings for this time. Cancel them first, or add a new slot.');
    }
    if (timeChanged) {
      const { data: clash } = await svc.from('venue_slots').select('id').eq('venue_id', slot.venue_id).neq('id', slot.id).lt('starts_at', endsAt).gt('ends_at', startsAt).limit(1);
      if ((clash ?? []).length) throw new ActionError(409, 'You already have a slot that overlaps these times.');
    }
    const patch: Record<string, unknown> = { starts_at: startsAt, ends_at: endsAt };
    if (input.capacity !== undefined) patch['capacity'] = input.capacity;
    if (input.price !== undefined) {
      patch['price'] = input.price;
      patch['currency'] = input.price === null ? null : (input.currency ?? slot.currency ?? (await placeOf(svc, 'venues', slot.venue_id)).currency);
    }
    // People still waiting for an answer asked for the old time: they are moved with the slot, and told.
    const waiting = timeChanged ? await waitingOn(svc, slot.id) : [];
    await commit(svc, {
      checks: [{ table: 'venue_slots', id: slot.id, version }],
      event: {
        entity: 'venue_slots',
        entity_id: slot.id,
        type: 'edit',
        actor_id: userId,
        data: notes(userId, [{ to: waiting.map((b) => b.requester_id), type: 'booking_moved', payload: { venueId: slot.venue_id, title: await venueNameOf(svc, slot.venue_id), startsAt } }]),
      },
      writes: [
        { op: 'update', table: 'venue_slots', where: { id: slot.id }, set: patch, expect: 1 },
        ...(waiting.length ? [{ op: 'update' as const, table: 'bookings', where: { id: waiting.map((b) => b.id), status: 'requested' }, set: { requested_starts_at: startsAt }, expect: waiting.length }] : []),
      ],
    });
  });
  return { state: 'saved', actions: [], slot: await loadSlot(svc, input.slotId) };
}

async function waitingOn(svc: SupabaseClient, slotId: string): Promise<{ id: string; requester_id: string }[]> {
  const { data } = await svc.from('bookings').select('id,requester_id').eq('slot_id', slotId).eq('status', 'requested');
  return (data ?? []) as { id: string; requester_id: string }[];
}

export async function deleteVenueSlot(
  db: SupabaseClient,
  userId: string,
  input: DeleteVenueSlotInput,
): Promise<unknown> {
  const svc = privilegedClient(db);
  const declined = await change(async () => {
    const version = await versionOf(svc, 'venue_slots', input.slotId);
    const slot = await loadSlotForOwner(svc, input.slotId, userId);
    if ((await confirmedForSlot(svc, slot.id)) > 0) {
      throw new ActionError(409, 'People hold confirmed bookings for this slot. Decline or cancel them first.');
    }
    // Pending requests for a deleted slot are declined, and their requesters told.
    const open = await waitingOn(svc, slot.id);
    await commit(svc, {
      checks: [{ table: 'venue_slots', id: slot.id, version }],
      event: {
        entity: 'venue_slots',
        entity_id: slot.id,
        type: 'delete',
        actor_id: userId,
        data: notes(userId, [{ to: open.map((b) => b.requester_id), type: 'booking_answered', payload: { venueId: slot.venue_id, title: await venueNameOf(svc, slot.venue_id), decision: 'decline', startsAt: slot.starts_at } }]),
      },
      writes: [
        ...(open.length ? [{ op: 'update' as const, table: 'bookings', where: { id: open.map((b) => b.id), status: 'requested' }, set: { status: 'declined' }, expect: open.length }] : []),
        { op: 'delete', table: 'venue_slots', where: { id: slot.id }, expect: 1 },
      ],
    });
    return open.length;
  });
  return { state: 'deleted', actions: [], declined };
}

export async function claimVenue(
  db: SupabaseClient,
  userId: string,
  input: ClaimVenueInput,
): Promise<unknown> {
  const venue = await loadVenue(db, input.venueId);
  if (venue.owner_id) {
    throw new ActionError(
      409,
      venue.owner_id === userId ? 'You already own this venue.' : 'This venue already has an owner.',
    );
  }
  const { error } = await db
    .from('venue_claims')
    .insert({ venue_id: venue.id, user_id: userId, message: input.message, status: 'pending' });
  if (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new ActionError(409, 'You already asked to claim this venue. An admin will review it.');
    }
    throw dbError(error);
  }
  try {
    const { data: admins } = await createServiceClient().from('platform_admins').select('user_id');
    await notifyUsers(
      ((admins ?? []) as { user_id: string }[]).map((a) => a.user_id),
      'venue_claim_pending',
      { venueId: venue.id, title: venue.name },
    );
  } catch {
    // The admin screen lists pending claims anyway.
  }
  return { state: 'claim_pending', actions: [], venueId: venue.id };
}

// --- Tournaments (Day 5 board, brief sections 6-7) ---

async function loadCompetition(db: SupabaseClient, competitionId: string): Promise<Competition> {
  const { data, error } = await db
    .from('competitions')
    .select('*')
    .eq('id', competitionId)
    .maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new ActionError(404, 'Tournament not found.');
  return competitionSchema.parse(data);
}

async function loadFixture(db: SupabaseClient, fixtureId: string): Promise<Fixture> {
  const { data, error } = await db.from('fixtures').select('*').eq('id', fixtureId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new ActionError(404, 'Fixture not found.');
  return fixtureSchema.parse(data);
}

async function loadEntries(db: SupabaseClient, competitionId: string): Promise<string[]> {
  const { data, error } = await db
    .from('competition_entries')
    .select('team_id,status')
    .eq('competition_id', competitionId);
  if (error) throw dbError(error);
  const rows = (data as { team_id: string; status: string }[] | null) ?? [];
  return rows
    .map((r) => competitionEntrySchema.parse({ competition_id: competitionId, team_id: r.team_id, status: r.status }))
    .filter((e) => e.status === 'approved')
    .map((e) => e.team_id);
}

async function loadFixtures(db: SupabaseClient, competitionId: string): Promise<Fixture[]> {
  const { data, error } = await db
    .from('fixtures')
    .select('*')
    .eq('competition_id', competitionId)
    .order('created_at');
  if (error) throw dbError(error);
  return ((data as unknown[] | null) ?? []).map((row) => fixtureSchema.parse(row));
}

export async function createCompetition(
  db: SupabaseClient,
  userId: string,
  input: CreateCompetitionInput,
): Promise<unknown> {
  const tooLong = feesFrom() ? personCannotRun({ kind: 'tournament', format: 'round_robin', startsOn: input.startsOn, endsOn: input.endsOn }) : null;
  if (tooLong) throw new ActionError(402, tooLong);
  const { data, error } = await db
    .from('competitions')
    .insert({
      organiser_id: userId,
      sport_id: input.sportId,
      name: input.name,
      kind: 'tournament',
      format: 'round_robin',
      area: input.area,
      starts_on: input.startsOn,
      ends_on: input.endsOn ?? null,
      max_entries: input.maxEntries,
      status: 'registration',
    })
    .select('id')
    .single();
  if (error) throw dbError(error);
  const competition = await loadCompetition(db, (data as { id: string }).id);
  return { state: competition.status, actions: ['register_entry'], competition };
}

export async function registerEntry(
  db: SupabaseClient,
  userId: string,
  input: RegisterEntryInput,
): Promise<unknown> {
  const svc = privilegedClient(db);
  const before = await loadCompetition(svc, input.competitionId);
  if (before.status === 'registration' && before.registration_questions.some((q) => q.required)) {
    throw new ActionError(409, 'This competition has entry questions. Enter from the competition page in the app.');
  }
  const { enterTeam } = await import('./competitions.js');
  const { status } = await enterTeam(svc, userId, { competitionId: before.id, teamId: input.teamId, answers: [] }, null);
  return { state: status, actions: [], competition: before, entries: await loadEntries(svc, before.id) };
}

export async function closeRegistration(
  db: SupabaseClient,
  userId: string,
  competitionId: string,
): Promise<unknown> {
  const competition = await loadCompetition(db, competitionId);
  if (competition.organiser_id !== userId) {
    throw new ActionError(403, 'Only the tournament organiser can start it.');
  }
  if (competition.status !== 'registration') {
    throw new ActionError(409, 'This tournament has already started.');
  }
  await generateFixtures(privilegedClient(db), userId, competition.id);
  return { state: 'live', actions: ['post_result'], competition: { ...competition, status: 'live' as const }, fixtures: await loadFixtures(db, competition.id) };
}

/** The organiser types a result (the short way, used by Gaffer): the same as reporting it, with the table sent back. */
export async function postResult(
  db: SupabaseClient,
  userId: string,
  input: PostResultInput,
): Promise<unknown> {
  const svc = privilegedClient(db);
  const fixture = await loadFixture(svc, input.fixtureId);
  const before = await loadCompetition(svc, fixture.competition_id);
  if (before.organiser_id !== userId && !(await leagueRole(svc, before.league_id, userId))) {
    throw new ActionError(403, 'Only the tournament organiser can post results.');
  }
  if (before.status !== 'live') throw new ActionError(409, 'This tournament is not live.');
  await reportResult(svc, userId, { fixtureId: fixture.id, homeScore: input.homeScore, awayScore: input.awayScore });
  const [competition, fixtures, entries] = await Promise.all([loadCompetition(svc, before.id), loadFixtures(svc, before.id), loadEntries(svc, before.id)]);
  const standings = leagueTable(entries, fixtures.filter((f) => f.stage !== 'knockout'), pointsRuleOf(competition), null, competition.league_id ? await adjustmentsOf(svc, competition.id) : []);
  return { state: competition.status, actions: competition.status === 'live' ? ['post_result'] : [], competition, fixtures, standings };
}

export async function postAnnouncement(
  db: SupabaseClient,
  userId: string,
  input: PostAnnouncementInput,
): Promise<unknown> {
  const competition = await loadCompetition(db, input.competitionId);
  if (competition.organiser_id !== userId && (await leagueRole(privilegedClient(db), competition.league_id, userId)) !== 'organiser') {
    throw new ActionError(403, 'Only the tournament organiser can announce.');
  }
  const { data, error } = await (competition.organiser_id === userId ? db : privilegedClient(db))
    .from('announcements')
    .insert({
      competition_id: competition.id,
      author_id: userId,
      type: input.type,
      text: input.text,
    })
    .select('id')
    .single();
  if (error) throw dbError(error);
  const { data: row } = await db
    .from('announcements')
    .select('*')
    .eq('id', (data as { id: string }).id)
    .maybeSingle();
  const announcement: Announcement | null = row ? announcementSchema.parse(row) : null;
  return { state: competition.status, actions: [], announcement };
}

export async function followCompetition(
  db: SupabaseClient,
  userId: string,
  competitionId: string,
): Promise<unknown> {
  await loadCompetition(db, competitionId);
  // One follow system (Phase 5); the old table is kept in step until it is retired.
  await social.follow(privilegedClient(db), userId, { subjectType: 'competition', subjectId: competitionId });
  const { data: existing } = await db
    .from('follows')
    .select('user_id')
    .eq('user_id', userId)
    .eq('competition_id', competitionId)
    .maybeSingle();
  if (existing) return { state: 'following', actions: [] };
  const { error } = await db
    .from('follows')
    .insert({ user_id: userId, competition_id: competitionId });
  if (error) throw dbError(error);
  return { state: 'following', actions: [] };
}

// --- Circles ---

async function loadCircle(db: SupabaseClient, circleId: string): Promise<Circle> {
  const { data, error } = await db.from('circles').select('*').eq('id', circleId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new ActionError(404, 'Circle not found.');
  return circleSchema.parse(data);
}

/** Whoever booked hears the venue's answer by email. Best-effort, like push. */
async function emailBooked(svc: SupabaseClient, rows: { user_id: string; type: string; payload: Record<string, unknown> }[]) {
  if (!rows.some((r) => typeof r.payload['venueId'] === 'string')) return;
  try {
    const { emailBookers } = await import('./guestBookings.js');
    await emailBookers(svc, rows, (type, payload) => describeNote({ type, payload } as Parameters<typeof describeNote>[0]));
  } catch (err) {
    console.error('booking email', err instanceof Error ? err.message : 'unknown');
  }
}

export async function notifyUsers(
  userIds: (string | null | undefined)[],
  type: string,
  payload: Record<string, unknown>,
): Promise<void> {
  // Best-effort: a failed notification must never fail the game action.
  // Written with the service client because recipients are other users —
  // the actor's own JWT cannot insert their rows under RLS.
  // Guest entries (made from WaitApp, no Chabuka account) have no user to tell.
  const ids = userIds.filter((id): id is string => typeof id === 'string' && id.length > 0);
  if (ids.length === 0) return;
  // Sent because of a saved change: each person hears about it once, however often the follow-up is retried.
  const event = currentEvent();
  const about = String(payload['fixtureId'] ?? payload['matchId'] ?? '');
  const key = (childId?: string) => (event ? { dedupe_key: `${event}:${type}:${about}${childId ? `:${childId}` : ''}` } : {});
  const rows: { user_id: string; type: string; payload: Record<string, unknown>; dedupe_key?: string }[] = [...new Set(ids)].map((user_id) => ({ user_id, type, payload, ...key() }));
  try {
    // A child's guardians hear what the child would (with the child named), so a parent sees their child's fixtures,
    // changes and results. A child with their own login gets it too.
    const svc = createServiceClient();
    const guardians = await guardiansFor(svc, ids);
    if (guardians.size > 0) {
      const { data: kids } = await svc.from('profiles').select('id,name').in('id', [...guardians.keys()]);
      const nameOf = new Map(((kids ?? []) as { id: string; name: string | null }[]).map((k) => [k.id, (k.name ?? '').split(/\s+/)[0] || 'Your child']));
      for (const [childId, list] of guardians) {
        for (const guardianId of list) {
          if (!ids.includes(guardianId)) rows.push({ user_id: guardianId, type, payload: { ...payload, childId, childName: nameOf.get(childId) }, ...key(childId) });
        }
      }
    }
  } catch {
    // Guardians are a bonus: the child's own notification still goes.
  }
  try {
    const svc = createServiceClient();
    if (event) {
      const { data, error } = await svc.from('notifications').upsert(rows, { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true }).select('user_id,type,payload');
      if (error) throw new Error(error.message);
      await sendPush(svc, (data ?? []) as typeof rows);
      await emailBooked(svc, (data ?? []) as typeof rows);
      return;
    }
    const { error } = await svc.from('notifications').insert(rows);
    if (error) console.error('notification failed', type, error.message);
    else {
      await sendPush(svc, rows);
      await emailBooked(svc, rows);
    }
  } catch (err) {
    // Following up a saved change: say so, and the hourly job sends it later. Nobody hears twice.
    if (event) throw err;
    console.error('notification failed', type, err instanceof Error ? err.message : 'unknown');
  }
}

const MAX_OWN_CIRCLES = 5;

export async function createCircle(
  db: SupabaseClient,
  userId: string,
  input: CreateCircleInput,
): Promise<unknown> {
  const forOne = input.genders.length === 1 ? (/^(w|f)/i.test(input.genders[0]!) ? 'women' : /^m/i.test(input.genders[0]!) ? 'men' : null) : null;
  await refuseUnlessCrowd(privilegedClient(db), userId, forOne, 'Circles are open communities for adults. Under-18s play through their team, school or club.');
  // A person keeps up to five circles of their own, so nobody can fill an area with copies.
  const { data: own } = await privilegedClient(db).from('circles').select('id,org_id').eq('created_by', userId);
  if (((own ?? []) as { org_id?: string | null }[]).filter((c) => !c.org_id).length >= MAX_OWN_CIRCLES) {
    throw new ActionError(409, `You already run ${MAX_OWN_CIRCLES} circles. Delete one you no longer use to start another.`);
  }
  const { data, error } = await privilegedClient(db)
    .from('circles')
    .insert({
      name: input.name,
      sport_id: input.sportId,
      also_sport_ids: [...new Set(input.alsoSportIds ?? [])].filter((id) => id !== input.sportId),
      area: input.area,
      description: input.description ?? null,
      age_bands: input.ageBands,
      genders: input.genders,
      levels: input.levels,
      photo_url: input.photoUrl ?? null,
      cover_url: input.coverUrl ?? null,
      privacy: input.privacy ?? 'public',
      rules: input.rules ?? [],
      welcome: input.welcome?.trim() || null,
      category: input.category ?? null,
      created_by: userId,
    })
    .select('id')
    .single();
  if (error) throw dbError(error);
  const circle = await loadCircle(db, (data as { id: string }).id);
  const { error: memberErr } = await privilegedClient(db)
    .from('circle_members')
    .insert({ circle_id: circle.id, user_id: userId });
  if (memberErr) throw dbError(memberErr);
  // The creator owns the channel: only owner and admins post.
  await privilegedClient(db).from('circle_admins').upsert({ circle_id: circle.id, user_id: userId, role: 'owner' });
  return { state: 'created', actions: ['join_circle'], circle };
}

/**
 * How someone got here decides whether the circle's privacy applies: an invite link, a team the circle took in, or an
 * admin letting a request in all count as being invited. Otherwise public circles join straight away, private ones
 * take a request, and invite-only ones need a personal invite.
 */
export type CircleJoinVia = 'self' | 'link' | 'team' | 'approved';

export async function joinCircle(
  db: SupabaseClient,
  userId: string,
  circleId: string,
  via: CircleJoinVia = 'self',
  opts: { ageConfirmed?: boolean } = {},
): Promise<unknown> {
  await refuseIfMinor(privilegedClient(db), userId, 'Circles are open communities for adults. Under-18s play through their team, school or club.');
  const circle = await loadCircle(db, circleId);
  if (circle.archived_at) throw new ActionError(409, 'This circle is archived and not taking new members.');
  const { data: profileRow } = await db
    .from('profiles')
    .select('birth_year,gender')
    .eq('id', userId)
    .maybeSingle();
  const profile = (profileRow ?? {}) as { birth_year: number | null; gender: string | null };
  const reason = circleEligibility({
    birthYear: profile.birth_year,
    gender: profile.gender,
    ageBands: circle.age_bands,
    genders: circle.genders,
    // Joining on their own: they confirm the circle's age range (no date of birth is asked). Added by a team, let in
    // by a moderator or through an invite link: someone in the circle brought them in, so they are not asked.
    ageConfirmed: via !== 'self' || opts.ageConfirmed === true,
  });
  if (reason) throw new ActionError(403, reason);
  if (circle.sport_id && circle.levels.length > 0) {
    const { data: sportRow } = await db
      .from('user_sports')
      .select('level')
      .eq('user_id', userId)
      .eq('sport_id', circle.sport_id)
      .maybeSingle();
    const level = (sportRow as { level?: string } | null)?.level;
    if (!level || !(circle.levels as string[]).includes(level)) {
      throw new ActionError(403, `This circle is for ${circle.levels.join(', ')} players.`);
    }
  }
  const { data: existing } = await privilegedClient(db)
    .from('circle_members')
    .select('user_id,removed_at')
    .eq('circle_id', circle.id)
    .eq('user_id', userId)
    .maybeSingle();
  if ((existing as { removed_at?: string | null } | null)?.removed_at) throw new ActionError(403, 'The admins removed you from this circle.');
  if (existing) return { state: 'joined', actions: ['leave_circle'], circle };
  const svc = privilegedClient(db);
  const privacy = (circle as { privacy?: string }).privacy ?? 'public';
  if (via === 'self' && privacy !== 'public') {
    const { data: invite } = await svc.from('circle_invites').select('user_id').eq('circle_id', circle.id).eq('user_id', userId).maybeSingle();
    if (!invite) {
      if (privacy === 'invite_only') throw new ActionError(403, 'This circle is invite only. Ask a member for an invite link.');
      const { data: asked } = await svc.from('circle_join_requests').select('user_id').eq('circle_id', circle.id).eq('user_id', userId).maybeSingle();
      if (!asked) {
        await svc.from('circle_join_requests').insert({ circle_id: circle.id, user_id: userId });
        const mods = await social.circleStaff(svc, circle.id);
        const { data: me } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
        await notifyUsers(mods.map((m) => m.user_id), 'circle_join_request', {
          circleId: circle.id,
          title: circle.name,
          from: ((me as { name?: string | null } | null)?.name ?? '').split(/\s+/)[0] || 'A player',
        });
      }
      return { state: 'requested', actions: ['leave_circle'], circle };
    }
  }
  const { error } = await svc.from('circle_members').insert({ circle_id: circle.id, user_id: userId });
  if (error) throw dbError(error);
  await svc.from('circle_invites').delete().eq('circle_id', circle.id).eq('user_id', userId);
  await svc.from('circle_join_requests').delete().eq('circle_id', circle.id).eq('user_id', userId);
  return { state: 'joined', actions: ['leave_circle'], circle };
}

export async function leaveCircle(
  db: SupabaseClient,
  userId: string,
  circleId: string,
): Promise<unknown> {
  const circle = await loadCircle(db, circleId);
  if ((await social.circleRole(privilegedClient(db), circle.id, userId)) === 'owner') {
    throw new ActionError(409, 'Hand the circle over to another member before you leave.');
  }
  await privilegedClient(db).from('circle_admins').delete().eq('circle_id', circle.id).eq('user_id', userId);
  await privilegedClient(db).from('circle_moderators').delete().eq('circle_id', circle.id).eq('user_id', userId);
  // Leaving also withdraws a pending request.
  await privilegedClient(db).from('circle_join_requests').delete().eq('circle_id', circle.id).eq('user_id', userId);
  // A removed member's row is the ban: leaving does not clear it.
  const { error } = await privilegedClient(db)
    .from('circle_members')
    .delete()
    .eq('circle_id', circle.id)
    .eq('user_id', userId)
    .is('removed_at', null);
  if (error) throw dbError(error);
  return { state: 'left', actions: ['join_circle'], circle };
}

export async function updateCircle(
  db: SupabaseClient,
  userId: string,
  input: UpdateCircleInput,
): Promise<unknown> {
  const circle = await loadCircle(db, input.circleId);
  // Admins only (Phase 5): circles are channels run by their owner and admins.
  if (!(await social.circleRole(privilegedClient(db), circle.id, userId))) throw new ActionError(403, 'Only the circle admins can change it.');
  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.description !== undefined) patch.description = input.description;
  if (input.area !== undefined) patch.area = input.area;
  if (input.sportId !== undefined) patch.sport_id = input.sportId;
  if (input.alsoSportIds !== undefined) patch.also_sport_ids = [...new Set(input.alsoSportIds)].filter((id) => id !== (input.sportId ?? circle.sport_id));
  if (input.photoUrl !== undefined) patch.photo_url = input.photoUrl;
  if (input.coverUrl !== undefined) patch.cover_url = input.coverUrl;
  if (input.whatsappUrl !== undefined) patch.whatsapp_url = input.whatsappUrl || null;
  if (input.privacy !== undefined) patch.privacy = input.privacy;
  if (input.rules !== undefined) patch.rules = input.rules;
  if (input.welcome !== undefined) patch.welcome = input.welcome?.trim() || null;
  if (input.category !== undefined) patch.category = input.category ?? null;
  if (Object.keys(patch).length === 0) throw new ActionError(400, 'Nothing to update.');
  const { data, error } = await privilegedClient(db)
    .from('circles')
    .update(patch)
    .eq('id', circle.id)
    .select('*')
    .single();
  if (error) throw dbError(error);
  return { state: 'updated', actions: ['join_circle'], circle: data };
}

// --- Onboarding wizard (Amendment 3): one shared profile, every step
// skippable. Writes go through here so the web app, Gaffer and MCP share
// the same rules. Availability rows stay private to their owner. ---
export async function updateProfile(
  db: SupabaseClient,
  userId: string,
  input: UpdateProfileInput,
): Promise<unknown> {
  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.area !== undefined) patch.area = input.area;
  if (input.city !== undefined) patch.city = input.city;
  if (input.birthYear !== undefined) patch.birth_year = input.birthYear;
  if (input.gender !== undefined) patch.gender = input.gender;
  if (input.photoUrl !== undefined) patch.photo_url = input.photoUrl;
  if (input.coverUrl !== undefined) patch.cover_url = input.coverUrl;
  if (input.travelKm !== undefined) patch.travel_km = input.travelKm;
  if (input.countryCode !== undefined) patch.country_code = input.countryCode;
  if (input.timeZone !== undefined) patch.time_zone = input.timeZone;
  if (input.termsAcceptedAt !== undefined) patch.terms_accepted_at = input.termsAcceptedAt;
  if (Object.keys(patch).length === 0) throw new ActionError(400, 'Nothing to update.');
  const { data, error } = await db
    .from('profiles')
    .upsert({ id: userId, ...patch }, { onConflict: 'id' })
    .select('*')
    .single();
  if (error) throw dbError(error);
  return { profile: data };
}

export async function setAvailability(
  db: SupabaseClient,
  userId: string,
  input: SetAvailabilityInput,
): Promise<unknown> {
  const { error: delError } = await db.from('user_availability').delete().eq('user_id', userId);
  if (delError) throw dbError(delError);
  if (input.slots.length > 0) {
    const rows = input.slots.map((s) => ({ user_id: userId, day: s.day, time_band: s.timeBand }));
    const { error } = await db.from('user_availability').insert(rows);
    if (error) throw dbError(error);
  }
  return { state: 'saved', slots: input.slots };
}

export async function setSports(
  db: SupabaseClient,
  userId: string,
  input: SetSportsInput,
): Promise<unknown> {
  const { error: delError } = await db.from('user_sports').delete().eq('user_id', userId);
  if (delError) throw dbError(delError);
  const rows = input.sportIds.map((sportId) => ({ user_id: userId, sport_id: sportId, level: input.level }));
  const { error } = await db.from('user_sports').insert(rows);
  if (error) throw dbError(error);
  return { state: 'saved', sports: input.sportIds.length };
}

export async function addPlace(
  db: SupabaseClient,
  userId: string,
  input: AddPlaceInput,
): Promise<unknown> {
  const { data, error } = await db
    .from('user_places')
    .insert({
      user_id: userId,
      label: input.label,
      area: input.area ?? null,
      lat: input.lat ?? null,
      lng: input.lng ?? null,
      venue_id: input.venueId ?? null,
    })
    .select('*')
    .single();
  if (error) throw dbError(error);
  return { place: data };
}

export async function removePlace(
  db: SupabaseClient,
  userId: string,
  placeId: string,
): Promise<unknown> {
  const { error } = await db.from('user_places').delete().eq('id', placeId).eq('user_id', userId);
  if (error) throw dbError(error);
  return { state: 'removed', placeId };
}

export async function setGameTypes(
  db: SupabaseClient,
  userId: string,
  input: SetGameTypesInput,
): Promise<unknown> {
  const { error: delError } = await db.from('user_game_types').delete().eq('user_id', userId);
  if (delError) throw dbError(delError);
  const unique = [...new Set(input.gameTypes)];
  if (unique.length > 0) {
    const { error } = await db
      .from('user_game_types')
      .insert(unique.map((game_type) => ({ user_id: userId, game_type })));
    if (error) throw dbError(error);
  }
  return { state: 'saved', gameTypes: unique };
}

export async function setPosition(
  db: SupabaseClient,
  userId: string,
  input: SetPositionInput,
): Promise<unknown> {
  await loadTeam(db, input.teamId);
  const targetId = input.userId ?? userId;
  if (targetId !== userId) {
    await requireCaptain(db, input.teamId, userId);
  }
  // Members only: setting a position used to add the person to the team, which let anyone in without an invite.
  const { data: member } = await db.from('team_members').select('user_id').eq('team_id', input.teamId).eq('user_id', targetId).maybeSingle();
  if (!member) throw new ActionError(403, targetId === userId ? 'Join the team first. Ask its captain for an invite link.' : 'That player is not in this team yet. Send them an invite link.');
  const { error } = await db
    .from('team_members')
    .update({ position: input.position })
    .eq('team_id', input.teamId)
    .eq('user_id', targetId);
  if (error) throw dbError(error);
  return { state: 'saved', teamId: input.teamId, userId: targetId, position: input.position };
}

// Team management (Amendment 4, section 1): owners manage the team —
// profile, members, roles, deletion. Captains and owners run matches.
async function requireOwner(db: SupabaseClient, teamId: string, userId: string): Promise<void> {
  const role = await myTeamRole(db, teamId, userId);
  if (role !== 'owner') throw new ActionError(403, 'Only the team owner can do that.');
}

async function ownerCount(db: SupabaseClient, teamId: string): Promise<number> {
  const { data, error } = await db
    .from('team_members')
    .select('user_id')
    .eq('team_id', teamId)
    .eq('role', 'owner');
  if (error) throw dbError(error);
  return (data ?? []).length;
}

/** One paid team stays one side: its sport is fixed, and so is its name while it is in a competition. */
async function refuseAnotherSide(svc: SupabaseClient, input: UpdateTeamInput): Promise<void> {
  if (input.name === undefined && input.sportId === undefined) return;
  const { data } = await svc.from('teams').select('name,sport_id,listed_at,claimed_at').eq('id', input.teamId).maybeSingle();
  const team = data as { name: string; sport_id: string; listed_at: string | null; claimed_at: string | null } | null;
  if (!team) return;
  if (input.sportId !== undefined && input.sportId !== team.sport_id) throw new ActionError(409, 'A team’s sport cannot change. Make a team for the other sport.');
  // A typed-in name still waiting for its captain may be corrected.
  if (input.name === undefined || input.name === team.name || (team.listed_at && !team.claimed_at)) return;
  const { data: entries } = await svc.from('competition_entries').select('competition_id').eq('team_id', input.teamId).eq('status', 'approved');
  const ids = ((entries ?? []) as { competition_id: string }[]).map((e) => e.competition_id);
  if (!ids.length) return;
  const { data: running } = await svc.from('competitions').select('name').in('id', ids).in('status', ['registration', 'live']).limit(1);
  const c = (running as { name: string }[] | null)?.[0];
  if (c) throw new ActionError(409, `The name is fixed while the team is in ${c.name}.`);
}

export async function updateTeam(
  db: SupabaseClient,
  userId: string,
  input: UpdateTeamInput,
): Promise<unknown> {
  await loadTeam(db, input.teamId);
  await requireCaptain(db, input.teamId, userId);
  if (input.name !== undefined && UNDER_18_NAME.test(input.name)) {
    const { data: own } = await privilegedClient(db).from('teams').select('org_id').eq('id', input.teamId).maybeSingle();
    if (!(own as { org_id?: string | null } | null)?.org_id) throw new ActionError(403, YOUTH_TEAM_NEEDS_APPROVAL);
  }
  if (feesFrom()) await refuseAnotherSide(privilegedClient(db), input);
  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.area !== undefined) patch.area = input.area;
  if (input.city !== undefined) patch.city = input.city;
  if (input.description !== undefined) patch.description = input.description;
  if (input.logoUrl !== undefined) patch.logo_url = input.logoUrl;
  if (input.coverUrl !== undefined) patch.cover_url = input.coverUrl;
  if (input.sportId !== undefined) patch.sport_id = input.sportId;
  if (Object.keys(patch).length === 0) throw new ActionError(400, 'Nothing to update.');
  // Who may edit is decided above: the database's own rule only knows who first made the team.
  const { data, error } = await privilegedClient(db)
    .from('teams')
    .update(patch)
    .eq('id', input.teamId)
    .select('*')
    .single();
  if (error) throw dbError(error);
  return { team: data };
}

export async function deleteTeam(
  db: SupabaseClient,
  userId: string,
  teamId: string,
): Promise<unknown> {
  await loadTeam(db, teamId);
  await requireOwner(db, teamId, userId);
  const svc = privilegedClient(db);
  return change(async () => {
    const version = await versionOf(svc, 'teams', teamId);
    // Games it has said yes or no to, whichever side it is on.
    const ahead: string[] = [];
    for (const side of ['team_id', 'opponent_team_id']) {
      const { data, error } = await svc.from('challenges').select('id,status,match_id').eq(side, teamId);
      if (error) throw dbError(error);
      for (const c of (data ?? []) as { status: string; match_id: string | null }[]) {
        if (c.status === 'open' || c.status === 'reschedule_proposed') throw new ActionError(409, 'This team has open challenges. Close or finish them first.');
        if (c.status === 'accepted' && c.match_id) ahead.push(c.match_id);
      }
    }
    if (ahead.length) {
      const { data } = await svc.from('matches').select('id,status').in('id', ahead);
      if (((data ?? []) as { status: string }[]).some((m) => ['open', 'full', 'live', 'postponed'].includes(m.status))) {
        throw new ActionError(409, 'This team still has a game to play. Play it or cancel it first.');
      }
    }
    const { data: entries, error: entriesError } = await svc.from('competition_entries').select('team_id').eq('team_id', teamId).limit(1);
    if (entriesError) throw dbError(entriesError);
    if ((entries ?? []).length > 0) throw new ActionError(409, 'This team has tournament history and cannot be deleted.');
    // Its links are switched off first: once the team is gone they would read as a plain "join Chabuka".
    await svc.from('invite_links').update({ revoked_at: new Date().toISOString() }).eq('team_id', teamId).is('revoked_at', null);
    await commit(svc, {
      checks: [{ table: 'teams', id: teamId, version }],
      event: { entity: 'teams', entity_id: teamId, type: 'delete', actor_id: userId },
      writes: [{ op: 'delete', table: 'teams', where: { id: teamId }, expect: 1 }],
    });
    return { state: 'deleted', teamId };
  });
}

/** Changes who is in a team, or their role, against the team as it was: two people can't both be "not the last owner". */
async function changeMember(db: SupabaseClient, actorId: string, input: { teamId: string; userId: string }, type: string, allowed: () => Promise<void>, lastOwner: string, write: (where: Record<string, unknown>) => Write, keepsOwner = false) {
  const svc = privilegedClient(db);
  await loadTeam(db, input.teamId);
  await change(async () => {
    const version = await versionOf(svc, 'teams', input.teamId);
    await allowed();
    const { data: target, error } = await svc.from('team_members').select('role').eq('team_id', input.teamId).eq('user_id', input.userId).maybeSingle();
    if (error) throw dbError(error);
    if (!target) throw new ActionError(404, 'That player is not on this team.');
    if (!keepsOwner && (target as { role: string }).role === 'owner' && (await ownerCount(svc, input.teamId)) <= 1) throw new ActionError(409, lastOwner);
    await commit(svc, {
      checks: [{ table: 'teams', id: input.teamId, version, touch: true }],
      event: { entity: 'teams', entity_id: input.teamId, type, actor_id: actorId, data: { userId: input.userId } },
      writes: [write({ team_id: input.teamId, user_id: input.userId })],
    });
  });
}

/** A captain takes a player out, or a player leaves. */
export async function removeMember(
  db: SupabaseClient,
  userId: string,
  input: RemoveMemberInput,
): Promise<unknown> {
  await changeMember(
    db,
    userId,
    input,
    'member_removed',
    async () => void (input.userId === userId || (await requireCaptain(db, input.teamId, userId))),
    'You cannot remove the last owner. Hand over ownership first.',
    (where) => ({ op: 'delete', table: 'team_members', where, expect: 1 }),
  );
  return { state: 'removed', teamId: input.teamId, userId: input.userId };
}

export async function setRole(
  db: SupabaseClient,
  userId: string,
  input: SetRoleInput,
): Promise<unknown> {
  await changeMember(
    db,
    userId,
    input,
    'role_changed',
    () => requireOwner(db, input.teamId, userId),
    'You cannot demote the last owner. Hand over ownership first.',
    (where) => ({ op: 'update', table: 'team_members', where, set: { role: input.role }, expect: 1 }),
    input.role === 'owner',
  );
  return { state: 'saved', teamId: input.teamId, userId: input.userId, role: input.role };
}

// Open-ended disciplines (Amendment 4, section 3): normalised, so "Hiking"
// and "hikes" share one row. Anyone can add one straight away for now.
/**
 * A player names a sport they play. If Chabuka has it (or it is a format of one, like "5-a-side"), that sport comes
 * back. If not, nothing is created: the sports list is shared by everyone, so a new sport is a request the platform
 * admins add by hand (it used to insert straight into the list, which any player could fill with junk).
 */
export async function addDiscipline(
  db: SupabaseClient,
  userId: string,
  input: AddDisciplineInput,
): Promise<unknown> {
  const wanted = normaliseDisciplineName(input.name);
  const { data: existing, error: listError } = await db.from('sports').select('id,name,formats');
  if (listError) throw dbError(listError);
  const sports = (existing ?? []) as { id: string; name: string; formats?: string[] | null }[];
  const hit = sports.find((s) => normaliseDisciplineName(s.name) === wanted);
  if (hit) return { state: 'exists', sport: hit };
  const asFormat = sports.find((s) => (s.formats ?? []).some((f) => normaliseDisciplineName(f) === wanted));
  if (asFormat) return { state: 'exists', sport: asFormat, format: (asFormat.formats ?? []).find((f) => normaliseDisciplineName(f) === wanted) };
  try {
    const { data: admins } = await createServiceClient().from('platform_admins').select('user_id');
    await notifyUsers(((admins ?? []) as { user_id: string }[]).map((a) => a.user_id), 'sport_requested', { name: input.name.trim(), by: userId });
  } catch {
    // Best effort: the player is still told it was noted.
  }
  return { state: 'requested', name: input.name.trim(), note: 'Chabuka does not list this sport yet. The team has been asked to add it.' };
}

// Platform invite links (Amendment 4, section 2): any member can generate
// one; a team link also joins the claimer to that team.
function mintInviteCode(): string {
  return `CHB-${crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`;
}

export async function createInviteLink(
  db: SupabaseClient,
  userId: string,
  input: CreateInviteLinkInput,
): Promise<unknown> {
  if (input.teamId) {
    await loadTeam(db, input.teamId);
    await requireTeamMember(db, input.teamId, userId);
    if (await isYouthSide(privilegedClient(db), input.teamId)) throw new ActionError(403, YOUTH_NO_LINK);
    if (feesFrom()) await requireActiveTeam(privilegedClient(db), input.teamId, 'invite people');
  }
  const expires_at =
    input.expiresInHours != null
      ? new Date(Date.now() + input.expiresInHours * 3600_000).toISOString()
      : null;
  const { data, error } = await db
    .from('invite_links')
    .insert({ code: mintInviteCode(), created_by: userId, team_id: input.teamId ?? null, expires_at })
    .select('code,team_id,expires_at')
    .single();
  if (error) throw dbError(error);
  return { invite: data };
}

export async function revokeInviteLink(
  db: SupabaseClient,
  userId: string,
  code: string,
): Promise<unknown> {
  const { data, error } = await db
    .from('invite_links')
    .update({ revoked_at: new Date().toISOString() })
    .eq('code', code)
    .eq('created_by', userId)
    .is('revoked_at', null)
    .select('code')
    .maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new ActionError(404, 'Invite link not found.');
  return { state: 'revoked', code };
}

export async function claimInviteLink(
  db: SupabaseClient,
  userId: string,
  code: string,
): Promise<unknown> {
  const { data: link, error } = await db.from('invite_links').select('*').eq('code', code).maybeSingle();
  if (error) throw dbError(error);
  const row = link as {
    code: string;
    team_id: string | null;
    expires_at: string | null;
    revoked_at: string | null;
    claimed_by: string | null;
  } | null;
  if (!row) throw new ActionError(404, 'Invite link not found.');
  if (row.revoked_at) throw new ActionError(410, 'This invite link was revoked.');
  if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
    throw new ActionError(410, 'This invite link expired.');
  }
  if (row.claimed_by) throw new ActionError(409, 'This invite link was already used.');
  if (row.team_id) await invites.refuseIfRemoved(privilegedClient(db), row.team_id, userId, link as { created_by?: string; created_at?: string });
  const { error: claimError } = await db
    .from('invite_links')
    .update({ claimed_by: userId, claimed_at: new Date().toISOString() })
    .eq('code', code);
  if (claimError) throw dbError(claimError);
  if (row.team_id) {
    const { error: joinError } = await privilegedClient(db)
      .from('team_members')
      .upsert({ team_id: row.team_id, user_id: userId, role: 'player' }, { onConflict: 'team_id,user_id' });
    if (joinError) throw dbError(joinError);
    await (await import('./circles.js')).syncNewTeamMember(privilegedClient(db), row.team_id, userId);
  }
  return { state: 'claimed', teamId: row.team_id };
}

// Safety basics (Amendment 4, section 4): one-tap report and block.
export async function reportUser(
  db: SupabaseClient,
  userId: string,
  input: ReportUserInput,
): Promise<unknown> {
  if (input.userId === userId) throw new ActionError(400, 'You cannot report yourself.');
  const { data: target } = await db.from('public_profiles').select('id').eq('id', input.userId).maybeSingle();
  if (!target) throw new ActionError(404, 'Profile not found.');
  const { data, error } = await db
    .from('reports')
    .insert({ reporter_id: userId, target_user_id: input.userId, reason: input.reason })
    .select('id')
    .single();
  if (error) throw dbError(error);
  return { state: 'reported', reportId: (data as { id: string }).id };
}

export async function reportTeam(
  db: SupabaseClient,
  userId: string,
  input: ReportTeamInput,
): Promise<unknown> {
  await loadTeam(db, input.teamId);
  const { data, error } = await db
    .from('reports')
    .insert({ reporter_id: userId, target_team_id: input.teamId, reason: input.reason })
    .select('id')
    .single();
  if (error) throw dbError(error);
  return { state: 'reported', reportId: (data as { id: string }).id };
}

export async function blockUser(
  db: SupabaseClient,
  userId: string,
  input: BlockUserInput,
): Promise<unknown> {
  if (input.userId === userId) throw new ActionError(400, 'You cannot block yourself.');
  const { error } = await db
    .from('blocks')
    .upsert({ blocker_id: userId, blocked_user_id: input.userId }, { onConflict: 'blocker_id,blocked_user_id' });
  if (error) throw dbError(error);
  return { state: 'blocked' };
}

export async function unblockUser(
  db: SupabaseClient,
  userId: string,
  input: BlockUserInput,
): Promise<unknown> {
  const { error } = await db
    .from('blocks')
    .delete()
    .eq('blocker_id', userId)
    .eq('blocked_user_id', input.userId);
  if (error) throw dbError(error);
  return { state: 'unblocked' };
}

// HTTP entry points: parse once with the shared schema, then dispatch.
// Notifications land with the Day 5 board; the matches migrations have
// no notifications table yet, so no notification rows are written here.
export async function runAction(
  db: SupabaseClient,
  userId: string,
  name: string,
  body: unknown,
): Promise<unknown> {
  switch (name) {
    case 'create_match': {
      const input = createMatchSchema.parse(body);
      refusePast(input.startsAt, 'a game');
      return createMatch(db, userId, input);
    }
    case 'join_match':
      return joinMatch(db, userId, matchIdSchema.parse(body).matchId);
    case 'withdraw_match':
      return withdrawMatch(db, userId, matchIdSchema.parse(body).matchId);
    case 'create_team':
      return createTeam(db, userId, createTeamSchema.parse(body));
    case 'post_challenge': {
      const input = postChallengeSchema.parse(body);
      return postChallenge(db, userId, input);
    }
    case 'accept_challenge': {
      const input = acceptChallengeSchema.parse(body);
      return acceptChallenge(db, userId, input.challengeId, input.opponentTeamId, input.startsAt);
    }
    case 'decline_challenge':
      return declineChallenge(db, userId, challengeIdSchema.parse(body).challengeId);
    case 'propose_time': {
      const input = proposeTimeSchema.parse(body);
      return proposeTime(db, userId, input.challengeId, input.opponentTeamId, input.proposedStartsAt);
    }
    case 'create_venue':
      return createVenue(db, userId, createVenueSchema.parse(body));
    case 'create_venue_slot':
      return createVenueSlot(db, userId, createVenueSlotSchema.parse(body));
    case 'update_venue':
      return updateVenue(db, userId, updateVenueSchema.parse(body));
    case 'update_venue_slot':
      return updateVenueSlot(db, userId, updateVenueSlotSchema.parse(body));
    case 'delete_venue_slot':
      return deleteVenueSlot(db, userId, deleteVenueSlotSchema.parse(body));
    case 'claim_venue':
      return claimVenue(db, userId, claimVenueSchema.parse(body));
    case 'request_booking':
      return requestBooking(db, userId, requestBookingSchema.parse(body));
    case 'respond_booking': {
      const input = respondBookingSchema.parse(body);
      return respondBooking(db, userId, input.bookingId, input.decision);
    }
    case 'cancel_booking':
      return cancelBooking(db, userId, bookingIdSchema.parse(body).bookingId);
    case 'check_in_ticket':
      return checkInTicket(db, userId, ticketIdSchema.parse(body).ticketId);
    // Venue spaces (Phase 4): one model for Chabuka-only and WaitApp-linked venues (see venueBooking.ts).
    case 'upsert_space':
      return vb.upsertSpace(privilegedClient(db), userId, body);
    case 'delete_space':
      return vb.deleteSpace(privilegedClient(db), userId, body);
    case 'set_hours':
      return vb.setHours(privilegedClient(db), userId, body);
    case 'add_closure':
      return vb.addClosure(privilegedClient(db), userId, body);
    case 'remove_closure':
      return vb.removeClosure(privilegedClient(db), userId, body);
    case 'walk_in_booking':
      return vb.walkInBooking(privilegedClient(db), userId, body);
    case 'hold_bookings':
      return vb.holdBookings(privilegedClient(db), userId, body);
    case 'request_space':
      return vb.requestSpace(privilegedClient(db), userId, body);
    case 'respond_space_booking':
      return vb.respondSpaceBooking(privilegedClient(db), userId, body);
    case 'cancel_space_booking':
      return vb.cancelSpaceBooking(privilegedClient(db), userId, body);
    case 'check_in_space_booking':
      return vb.checkInSpaceBooking(privilegedClient(db), userId, body);
    case 'add_venue_staff':
      return vb.addStaff(privilegedClient(db), userId, body);
    case 'remove_venue_staff':
      return vb.removeStaff(privilegedClient(db), userId, body);
    // Race events (marathons, fun runs): see races.ts.
    case 'create_race':
      refusePast((body as { startsOn?: unknown } | null)?.startsOn, 'a race');
      return races.createRace(privilegedClient(db), userId, body);
    case 'update_race':
      return races.updateRace(privilegedClient(db), userId, body);
    case 'delete_route':
      return races.deleteRoute(privilegedClient(db), userId, body);
    case 'update_race_settings':
      return races.updateRaceSettings(privilegedClient(db), userId, body);
    case 'upsert_distance':
      return races.upsertDistance(privilegedClient(db), userId, body);
    case 'remove_distance':
      return races.removeDistance(privilegedClient(db), userId, body);
    case 'save_route':
      return races.saveRoute(privilegedClient(db), userId, body);
    case 'snap_route':
      return races.snapRoute(privilegedClient(db), userId, body);
    case 'publish_race':
      return races.publishRace(privilegedClient(db), userId, body);
    case 'unpublish_race':
      return races.unpublishRace(privilegedClient(db), userId, body);
    case 'set_race_map_centre':
      return races.setRaceMapCentre(privilegedClient(db), userId, body);
    case 'open_race_entries':
      return races.openRaceEntries(privilegedClient(db), userId, body);
    case 'enter_race':
      return races.enterRace(privilegedClient(db), userId, body);
    case 'cancel_race_entry':
      return races.cancelRaceEntry(privilegedClient(db), userId, body);
    case 'move_race_entry':
      return races.moveRaceEntry(privilegedClient(db), userId, body);
    case 'check_in_runner':
      return races.checkInRunner(privilegedClient(db), userId, body);
    case 'self_start_race':
      return races.selfStart(privilegedClient(db), userId, body);
    case 'start_gun':
      return races.startGun(privilegedClient(db), userId, body);
    case 'save_broadcast':
      return saveBroadcast(privilegedClient(db), userId, body);
    case 'create_score_link':
      return createScoreLink(privilegedClient(db), userId, body);
    case 'revoke_score_link':
      return revokeScoreLink(privilegedClient(db), userId, body);
    case 'split_mark':
      return splitMark(privilegedClient(db), userId, body);
    case 'void_split':
      return voidSplit(privilegedClient(db), userId, body);
    case 'finish_mark':
      return races.finishMark(privilegedClient(db), userId, body);
    case 'void_mark':
      return races.voidMark(privilegedClient(db), userId, body);
    case 'resolve_mark':
      return races.resolveMark(privilegedClient(db), userId, body);
    case 'import_results':
      return races.importResults(privilegedClient(db), userId, body);
    case 'set_result':
      return races.setResult(privilegedClient(db), userId, body);
    case 'publish_results':
      return races.publishResults(privilegedClient(db), userId, body);
    case 'appoint_race_official':
      return races.appointRaceOfficial(privilegedClient(db), userId, body);
    // Phase 5: channels, creators, following, privacy (social.ts).
    case 'post_to_circle':
      return social.postToCircle(privilegedClient(db), userId, body);
    case 'edit_circle_post':
      return social.editCirclePost(privilegedClient(db), userId, body);
    case 'delete_circle_post':
      return social.deleteCirclePost(privilegedClient(db), userId, body);
    case 'pin_circle_post':
      return social.pinCirclePost(privilegedClient(db), userId, body);
    case 'react':
      return social.react(privilegedClient(db), userId, body);
    case 'vote_poll':
      return social.votePoll(privilegedClient(db), userId, body);
    case 'set_circle_notify':
      return social.setCircleNotify(privilegedClient(db), userId, body);
    case 'mark_circle_read':
      return social.markCircleRead(privilegedClient(db), userId, body);
    case 'add_circle_admin':
      return social.addCircleAdmin(privilegedClient(db), userId, body);
    case 'remove_circle_admin':
      return social.removeCircleAdmin(privilegedClient(db), userId, body);
    case 'remove_circle_member':
      return social.removeCircleMember(privilegedClient(db), userId, body);
    case 'transfer_circle_ownership':
      return social.transferCircleOwnership(privilegedClient(db), userId, body);
    case 'publish_to_circle':
      return social.publishToCircle(privilegedClient(db), userId, body);
    case 'apply_creator':
      return social.applyCreator(privilegedClient(db), userId, body);
    case 'review_creator':
      return social.reviewCreator(privilegedClient(db), userId, body);
    case 'update_creator_profile':
      return social.updateCreatorProfile(privilegedClient(db), userId, body);
    case 'save_creator_post':
      return social.saveCreatorPost(privilegedClient(db), userId, body);
    case 'delete_creator_post':
      return social.deleteCreatorPost(privilegedClient(db), userId, body);
    case 'follow':
      return social.follow(privilegedClient(db), userId, body);
    case 'unfollow':
      return social.unfollow(privilegedClient(db), userId, body);
    case 'set_visibility':
      return social.setVisibility(privilegedClient(db), userId, body);
    case 'set_my_week':
      return records.setMyWeek(privilegedClient(db), userId, body);
    case 'notify_free_players':
      return records.notifyFreePlayers(privilegedClient(db), userId, body);
    case 'create_competition':
      return createCompetitionV2(privilegedClient(db), userId, createCompetitionV2Schema.parse(body));
    case 'register_entry':
      return registerEntry(db, userId, registerEntrySchema.parse(body));
    case 'close_registration':
    case 'generate_fixtures':
      return generateFixtures(privilegedClient(db), userId, competitionIdSchema.parse(body).competitionId);
    case 'preview_draw':
      return previewDraw(privilegedClient(db), userId, competitionIdSchema.parse(body).competitionId);
    case 'set_seeds':
      return setSeeds(privilegedClient(db), userId, z.object({ competitionId: z.string().uuid(), order: z.array(z.string().uuid()).max(64) }).parse(body)).then(() => ({ state: 'saved' }));
    case 'start_knockout':
      return startKnockout(privilegedClient(db), userId, competitionIdSchema.parse(body).competitionId);
    case 'update_competition':
      return updateCompetition(privilegedClient(db), userId, updateCompetitionSchema.parse(body)).then(() => ({ state: 'updated' }));
    case 'upsert_sponsor':
      return upsertSponsor(privilegedClient(db), userId, sponsorInputSchema.parse(body));
    case 'remove_sponsor':
      return removeSponsor(privilegedClient(db), userId, removeSponsorSchema.parse(body)).then(() => ({ state: 'removed' }));
    case 'register_team':
      return registerTeam(privilegedClient(db), userId, registerTeamSchema.parse(body));
    case 'review_entry':
      return reviewEntry(privilegedClient(db), userId, reviewEntrySchema.parse(body));
    case 'withdraw_entry':
      return withdrawEntry(privilegedClient(db), userId, withdrawEntrySchema.parse(body)).then(() => ({ state: 'withdrawn' }));
    case 'schedule_fixture':
      return scheduleFixture(privilegedClient(db), userId, scheduleFixtureSchema.parse(body)).then(() => ({ state: 'scheduled' }));
    case 'report_result':
      return reportResult(privilegedClient(db), userId, reportResultSchema.parse(body));
    case 'confirm_result':
      return confirmResult(privilegedClient(db), userId, fixtureIdSchema.parse(body).fixtureId);
    case 'withdraw_result':
      return withdrawResult(privilegedClient(db), userId, fixtureIdSchema.parse(body).fixtureId);
    case 'cancel_competition':
      return cancelCompetition(privilegedClient(db), userId, competitionIdSchema.parse(body).competitionId).then(() => ({ state: 'cancelled' }));
    case 'create_series':
      return createSeries(privilegedClient(db), userId, createSeriesSchema.parse(body));
    case 'end_series':
      return endSeries(privilegedClient(db), userId, endSeriesSchema.parse(body).seriesId, endSeriesSchema.parse(body).cancelGames).then((r) => ({ state: 'ended', ...r }));
    case 'skip_occurrence':
      return skipOccurrence(privilegedClient(db), userId, skipOccurrenceSchema.parse(body)).then(() => ({ state: 'skipped' }));
    case 'join_series':
      return joinSeries(privilegedClient(db), userId, seriesIdSchema.parse(body).seriesId);
    case 'leave_series':
      return leaveSeries(privilegedClient(db), userId, seriesIdSchema.parse(body).seriesId).then(() => ({ state: 'left' }));
    case 'post_result':
      return postResult(db, userId, postResultSchema.parse(body));
    case 'report_score':
      return reportScore(db, userId, reportScoreSchema.parse(body));
    case 'update_match':
      return updateMatch(db, userId, updateMatchSchema.parse(body));
    case 'create_poll':
      return createPoll(db, userId, createPollSchema.parse(body));
    case 'answer_poll':
      return answerPoll(db, userId, answerPollSchema.parse(body));
    case 'post_announcement':
      return postAnnouncement(db, userId, postAnnouncementSchema.parse(body));
    case 'follow_competition':
      return followCompetition(db, userId, competitionIdSchema.parse(body).competitionId);
    case 'create_circle':
      return createCircle(db, userId, createCircleSchema.parse(body));
    case 'join_circle': {
      const input = joinCircleSchema.parse(body);
      return joinCircle(db, userId, input.circleId, 'self', { ageConfirmed: input.ageConfirmed });
    }
    case 'leave_circle':
      return leaveCircle(db, userId, circleIdSchema.parse(body).circleId);
    case 'update_circle':
      return updateCircle(db, userId, updateCircleSchema.parse(body));
    case 'update_profile':
      return updateProfile(db, userId, updateProfileSchema.parse(body));
    case 'set_sports':
      return setSports(db, userId, setSportsSchema.parse(body));
    case 'set_availability':
      return setAvailability(db, userId, setAvailabilitySchema.parse(body));
    case 'add_place':
      return addPlace(db, userId, addPlaceSchema.parse(body));
    case 'remove_place':
      return removePlace(db, userId, z.object({ placeId: z.string().uuid() }).parse(body).placeId);
    case 'set_game_types':
      return setGameTypes(db, userId, setGameTypesSchema.parse(body));
    case 'set_position':
      return setPosition(db, userId, setPositionSchema.parse(body));
    case 'add_discipline':
      return addDiscipline(db, userId, addDisciplineSchema.parse(body));
    case 'create_invite_link':
      return createInviteLink(db, userId, createInviteLinkSchema.parse(body));
    case 'revoke_invite_link':
      return revokeInviteLink(db, userId, inviteCodeSchema.parse(body).code);
    case 'claim_invite_link':
      // Service client: the link row belongs to its creator under RLS, so the claimer's own client can't mark it used.
      return invites.claimInvite(privilegedClient(db), userId, body);
    case 'share_link':
      return invites.shareLink(privilegedClient(db), userId, body);
    case 'invite_to_match':
      return invites.inviteToMatch(privilegedClient(db), userId, body);
    case 'group_invite_link':
      // One reusable link per person for a team, a club or a competition.
      return invites.groupInviteLink(privilegedClient(db), userId, body);
    case 'revoke_team_links':
      return invites.revokeTeamLinks(privilegedClient(db), userId, body);
    case 'add_entry_team':
      return addEntryTeam(privilegedClient(db), userId, addEntryTeamSchema.parse(body));
    case 'captain_links':
      return captainLinks(privilegedClient(db), userId, competitionIdSchema.parse(body).competitionId);
    case 'enter_golf_day':
      return golfDays.enterGolfDay(privilegedClient(db), userId, body);
    case 'log_round':
      return golf.logRound(privilegedClient(db), userId, body);
    case 'report_user':
      return reportUser(db, userId, reportUserSchema.parse(body));
    case 'report_team':
      return reportTeam(db, userId, reportTeamSchema.parse(body));
    case 'block_user':
      return blockUser(db, userId, blockUserSchema.parse(body));
    case 'unblock_user':
      return unblockUser(db, userId, blockUserSchema.parse(body));
    case 'update_team':
      return updateTeam(db, userId, updateTeamSchema.parse(body));
    case 'delete_team':
      return deleteTeam(db, userId, teamIdSchema.parse(body).teamId);
    case 'remove_member':
      return removeMember(db, userId, removeMemberSchema.parse(body));
    case 'set_role':
      return setRole(db, userId, setRoleSchema.parse(body));
    default:
      throw new ActionError(404, 'Unknown action.');
  }
}

export function toHttpError(err: unknown): { status: number; message: string } {
  if (err instanceof ActionError) {
    if (err.status >= 500) Sentry.captureException(err);
    return { status: err.status, message: err.message };
  }
  if (err instanceof StaleError) return { status: 409, message: 'Someone else changed this at the same moment. Check it and try again.' };
  if (err instanceof MoveError) return { status: 409, message: 'That is not possible any more. Refresh to see what changed.' };
  if (err instanceof z.ZodError) {
    return { status: 400, message: err.issues[0]?.message ?? 'Check the input and try again.' };
  }
  Sentry.captureException(err);
  return { status: 500, message: 'Something went wrong.' };
}
