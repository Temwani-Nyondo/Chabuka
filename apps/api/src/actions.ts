import * as vb from './venueBooking.js';
import { sendPush } from './push.js';
import * as races from './races.js';
import * as social from './social.js';
import * as records from './records.js';
import * as handshake from './venueHandshake.js';
import * as invites from './invites.js';
import * as golf from './golf.js';
import * as golfDays from './golfDays.js';
import {
  acceptChallengeSchema,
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
  registerTeamSchema,
  removeSponsorSchema,
  reportResultSchema,
  reviewEntrySchema,
  scheduleFixtureSchema,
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
  roundRobinPairings,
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
  advanceKnockout,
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
  captainLinks,
  removeSponsor,
  reportResult,
  reviewEntry,
  scheduleFixture,
  skipOccurrence,
  startKnockout,
  topUpSeries,
  updateCompetition,
  upsertSponsor,
  withdrawEntry,
} from './competitions.js';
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
import { availableActions, availableChallengeActions } from '@chabuka/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServiceClient } from './supabase.js';
import { guardiansFor, refuseIfMinor } from './guardians.js';
import { z } from 'zod';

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

async function participantStatus(
  db: SupabaseClient,
  matchId: string,
  userId: string,
): Promise<'joined' | 'withdrawn' | null> {
  const { data, error } = await db
    .from('match_participants')
    .select('status')
    .eq('match_id', matchId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw dbError(error);
  const status = (data as { status?: unknown } | null)?.status;
  return status === 'joined' || status === 'withdrawn' ? status : null;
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

// The organiser counts as the first player, so fill counts are real from
// the start and one person can host and play at once.
export async function createMatch(
  db: SupabaseClient,
  userId: string,
  input: CreateMatchInput,
): Promise<ActionResult & { matchId: string }> {
  // Sharing a new game to a circle: only into a circle you are in, and not an archived one.
  if (input.circleId) {
    const { data: cm } = await privilegedClient(db).from('circle_members').select('removed_at').eq('circle_id', input.circleId).eq('user_id', userId).maybeSingle();
    if (!cm || (cm as { removed_at: string | null }).removed_at) throw new ActionError(403, 'You can only share a game to a circle you are in.');
    const { data: cc } = await privilegedClient(db).from('circles').select('archived_at').eq('id', input.circleId).maybeSingle();
    if ((cc as { archived_at?: string | null } | null)?.archived_at) throw new ActionError(409, 'That circle is archived.');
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
  const { data, error } = await db
    .from('matches')
    .insert({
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
      capacity: input.capacity,
      level: input.level,
      kind: 'players',
      visibility: input.visibility,
      status: 'open',
      notes: input.notes ?? null,
      circle_id: input.circleId ?? null,
    })
    .select('id')
    .single();
  if (error) throw dbError(error);
  const matchId = (data as { id: string }).id;

  const { error: joinErr } = await db
    .from('match_participants')
    .insert({ match_id: matchId, user_id: userId, status: 'joined' });
  if (joinErr) throw dbError(joinErr);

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
    const when = new Date(match.starts_at).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lusaka' });
    await social.autoPost(privilegedClient(db), input.circleId, 'game', { type: 'match', id: matchId }, `New game: ${input.title}, ${when}.`, userId);
  }
  // A public game at a venue: people who follow that venue hear about it (not the organiser).
  if (input.venueId && input.visibility === 'public') {
    const followers = await social.followersOf(privilegedClient(db), 'venue', input.venueId).catch(() => [] as string[]);
    await notifyUsers(followers.filter((id) => id !== userId), 'venue_new_game', {
      matchId,
      venueId: input.venueId,
      title: venueName ?? 'A venue you follow',
      game: input.title,
      startsAt: match.starts_at,
    });
  }
  return { matchId, ...resultFor(match, userId, true, count, 'organiser'), ...(booking ? { booking } : {}) };
}

// A game that sells tickets is joined by buying one and left by refunding it,
// both on WaitApp. Letting the free buttons through would either oversell the
// game or leave a paid-for spot with nobody on it.
async function refuseIfTicketed(db: SupabaseClient, matchId: string, what: 'join' | 'withdraw'): Promise<void> {
  const { data } = await db.from('match_ticketing').select('match_id').eq('match_id', matchId).maybeSingle();
  if (!data) return;
  throw new ActionError(
    409,
    what === 'join'
      ? 'This game sells tickets. Buy a ticket to join.'
      : 'This game sells tickets. Ask for a refund through WaitApp to give up your spot.',
  );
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
    throw new ActionError(409, 'This game has already started or finished.');
  }
  await refuseIfTicketed(db, matchId, 'join');
  await refuseIfMinor(privilegedClient(db), userId, "Under-18s don't join open pickup games on Chabuka. They play through their team, school or club.");
  const existing = await participantStatus(db, matchId, userId);
  const before = await joinedCount(db, matchId);
  if (existing === 'joined') {
    // Already in (the organiser always is): a clear state, so Gaffer and the app don't report a fresh join.
    return resultFor(match, userId, true, before, match.organiser_id === userId ? 'already_organiser' : 'already_joined');
  }
  if (before >= match.capacity) {
    throw new ActionError(409, 'This match is full.');
  }
  const { error } = await db
    .from('match_participants')
    .upsert({ match_id: matchId, user_id: userId, status: 'joined' }, { onConflict: 'match_id,user_id' });
  if (error) throw dbError(error);
  if (match.organiser_id !== userId) {
    // The joiner's first name, so the organiser reads "Mutale joined" (they see the same name on the roster).
    const playerName = await firstNameOf(db, userId);
    await notifyUsers([match.organiser_id], 'player_joined', { matchId, title: match.title, ...(playerName ? { playerName } : {}) });
  }
  const after = await joinedCount(db, matchId);
  return resultFor(match, userId, true, after, 'joined');
}

export async function withdrawMatch(
  db: SupabaseClient,
  userId: string,
  matchId: string,
): Promise<ActionResult> {
  const match = await loadMatch(db, matchId);
  await refuseIfTicketed(db, matchId, 'withdraw');
  const existing = await participantStatus(db, matchId, userId);
  if (existing !== 'joined') {
    const count = await joinedCount(db, matchId);
    const state = match.organiser_id === userId ? 'organiser' : 'not_joined';
    return resultFor(match, userId, false, count, state);
  }
  const { error } = await db
    .from('match_participants')
    .update({ status: 'withdrawn' })
    .eq('match_id', matchId)
    .eq('user_id', userId);
  if (error) throw dbError(error);
  const count = await joinedCount(db, matchId);
  const state = match.organiser_id === userId ? 'organiser' : 'not_joined';
  return resultFor(match, userId, false, count, state);
}

// --- Teams + challenges ---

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
  if (role !== 'owner' && role !== 'captain') {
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
  if (new Date(input.windowEnd).getTime() <= new Date(input.windowStart).getTime()) {
    throw new ActionError(400, 'The window must end after it starts.');
  }
  const { data, error } = await db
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
    })
    .select('id')
    .single();
  if (error) throw dbError(error);
  const challenge = await loadChallenge(db, (data as { id: string }).id);
  return challengeResult(challenge, []);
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

export async function acceptChallenge(
  db: SupabaseClient,
  userId: string,
  challengeId: string,
  opponentTeamId: string,
  startsAt?: string,
): Promise<unknown> {
  const challenge = await loadChallenge(db, challengeId);
  const acceptingOwnProposal = challenge.status === 'reschedule_proposed';
  if (challenge.status !== 'open' && !acceptingOwnProposal) {
    throw new ActionError(409, 'This challenge is no longer open.');
  }
  // Open: the opponent captain accepts. Reschedule proposed: the posting
  // captain accepts the proposed time.
  const actingTeamId = acceptingOwnProposal ? challenge.team_id : opponentTeamId;
  const opponentId = acceptingOwnProposal ? challenge.opponent_team_id : opponentTeamId;
  if (!opponentId) throw new ActionError(409, 'No opponent team on this challenge.');
  if (!acceptingOwnProposal && opponentId === challenge.team_id) {
    throw new ActionError(409, 'A team cannot accept its own challenge.');
  }
  await requireCaptain(db, actingTeamId, userId);
  const home = await loadTeam(db, challenge.team_id);
  const away = await loadTeam(db, opponentId);
  const starts = challenge.proposed_starts_at ?? startsAt ?? challenge.window_start;
  // Both writes land on rows the accepter does not own (the poster's match
  // and challenge), so RLS would refuse them on the caller's client. The
  // authorization above already ran — captains on the acting side only —
  // so the service client finishes the agreed writes, same as notifications.
  const service = privilegedClient(db);
  const { data: matchRow, error: matchErr } = await service
    .from('matches')
    .insert({
      organiser_id: challenge.created_by,
      sport_id: challenge.sport_id,
      title: `${home.name} vs ${away.name}`,
      starts_at: starts,
      area: challenge.area,
      format: challenge.format,
      capacity: 22,
      level: challenge.level,
      kind: 'team-vs-team',
      visibility: 'public',
      status: 'open',
    })
    .select('id')
    .single();
  if (matchErr) throw dbError(matchErr);
  const matchId = (matchRow as { id: string }).id;
  const { error: updErr } = await service
    .from('challenges')
    .update({ status: 'accepted', opponent_team_id: opponentId, match_id: matchId })
    .eq('id', challenge.id);
  if (updErr) throw dbError(updErr);
  const updated = await loadChallenge(db, challenge.id);
  return { state: 'accepted', actions: ['directions'], challenge: updated, matchId };
}

export async function declineChallenge(
  db: SupabaseClient,
  userId: string,
  challengeId: string,
  opponentTeamId?: string,
): Promise<unknown> {
  const challenge = await loadChallenge(db, challengeId);
  if (challenge.status !== 'open' && challenge.status !== 'reschedule_proposed') {
    throw new ActionError(409, 'This challenge is no longer open.');
  }
  // Either side can end it: posting captain withdraws, opponent declines.
  const asPoster = await myTeamRole(db, challenge.team_id, userId);
  if (asPoster !== 'owner' && asPoster !== 'captain') {
    if (!opponentTeamId) throw new ActionError(403, 'Only a team captain or owner can do that.');
    await requireCaptain(db, opponentTeamId, userId);
  }
  // An opponent's decline touches the poster's row; the caller checks above
  // already ran, so the service client applies the agreed update.
  const { error } = await privilegedClient(db).from('challenges').update({ status: 'declined' }).eq('id', challenge.id);
  if (error) throw dbError(error);
  const updated = await loadChallenge(db, challenge.id);
  return challengeResult(updated, []);
}

export async function proposeTime(
  db: SupabaseClient,
  userId: string,
  challengeId: string,
  opponentTeamId: string,
  proposedStartsAt: string,
): Promise<unknown> {
  const challenge = await loadChallenge(db, challengeId);
  if (challenge.status !== 'open') {
    throw new ActionError(409, 'This challenge is no longer open.');
  }
  if (opponentTeamId === challenge.team_id) {
    throw new ActionError(409, 'A team cannot propose a time on its own challenge.');
  }
  await requireCaptain(db, opponentTeamId, userId);
  // Same ownership problem as accept/decline: the service client applies it
  // after the captain check above.
  const { error } = await privilegedClient(db)
    .from('challenges')
    .update({
      status: 'reschedule_proposed',
      opponent_team_id: opponentTeamId,
      proposed_starts_at: proposedStartsAt,
    })
    .eq('id', challenge.id);
  if (error) throw dbError(error);
  const updated = await loadChallenge(db, challenge.id);
  return challengeResult(updated, availableChallengeActions({
    status: updated.status,
    isPosterTeamMember: false,
    isCaptainOrOwner: true,
  }));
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
  if (poll.status !== 'open') {
    throw new ActionError(409, 'This poll is closed.');
  }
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
  if (match.organiser_id !== userId) {
    throw new ActionError(403, 'Only the organiser can report the score.');
  }
  // A score on a game that has kicked off closes it out, so it counts in
  // everyone's record. A score typed in early is kept but the game stays open.
  const kickedOff = new Date(match.starts_at).getTime() <= Date.now();
  const closes = kickedOff && match.status !== 'cancelled';
  const patch: Record<string, unknown> = { home_score: input.homeScore, away_score: input.awayScore };
  if (closes) patch['status'] = 'finished';
  const { error } = await db.from('matches').update(patch).eq('id', match.id);
  if (error) throw dbError(error);
  return {
    state: 'reported',
    actions: [],
    match: { ...match, ...patch },
  };
}

// --- Organiser game management: edit, move, cancel, close out. ---
export async function updateMatch(
  db: SupabaseClient,
  userId: string,
  input: UpdateMatchInput,
): Promise<unknown> {
  const match = await loadMatch(db, input.matchId);
  if (match.organiser_id !== userId) {
    throw new ActionError(403, 'Only the organiser can change this game.');
  }
  if (match.status === 'cancelled') {
    throw new ActionError(409, 'This game was cancelled. Create a new one instead.');
  }
  if (match.status === 'finished' && input.status !== 'finished') {
    throw new ActionError(409, 'This game is finished. Only its score can change now.');
  }
  const moving = input.startsAt !== undefined && input.startsAt !== match.starts_at;
  const cancelling = input.status === 'cancelled';
  const { data: ticketing } = await db.from('match_ticketing').select('match_id').eq('match_id', match.id).maybeSingle();
  if (ticketing && (moving || cancelling || input.status === 'postponed')) {
    throw new ActionError(
      409,
      'This game sells tickets through WaitApp. Cancel or move it there so ticket holders are refunded or told.',
    );
  }
  if (moving && new Date(input.startsAt as string).getTime() < Date.now()) {
    throw new ActionError(409, 'Pick a time in the future.');
  }
  if (input.status === 'finished' && new Date(match.starts_at).getTime() > Date.now()) {
    throw new ActionError(409, 'A game can only be finished after it kicks off.');
  }
  const joined = await joinedCount(db, match.id);
  if (input.capacity !== undefined && input.capacity < joined) {
    throw new ActionError(409, `${joined} players are already in, so the game needs at least ${joined} spots.`);
  }

  const patch: Record<string, unknown> = {};
  if (input.title !== undefined) patch['title'] = input.title;
  if (input.startsAt !== undefined) patch['starts_at'] = input.startsAt;
  if (input.capacity !== undefined) patch['capacity'] = input.capacity;
  if (input.level !== undefined) patch['level'] = input.level;
  if (input.notes !== undefined) patch['notes'] = input.notes || null;
  if (input.status !== undefined) {
    patch['status'] = input.status;
  } else if (moving && match.status === 'postponed') {
    // A new time brings a postponed game back.
    patch['status'] = 'open';
  }
  // Keep open/full honest after a capacity change.
  const capacity = (patch['capacity'] as number | undefined) ?? match.capacity;
  const status = (patch['status'] as string | undefined) ?? match.status;
  if (status === 'full' && joined < capacity) patch['status'] = 'open';
  if (status === 'open' && joined >= capacity && match.kind === 'players') patch['status'] = 'full';
  if (Object.keys(patch).length === 0) {
    return { state: 'unchanged', actions: [], match };
  }

  const { error } = await db.from('matches').update(patch).eq('id', match.id);
  if (error) throw dbError(error);
  const updated = await loadMatch(db, match.id);

  // Tell the players who are in. Best-effort, never fails the edit.
  const { data: parts } = await db
    .from('match_participants')
    .select('user_id')
    .eq('match_id', match.id)
    .eq('status', 'joined');
  const others = ((parts ?? []) as { user_id: string }[]).map((p) => p.user_id).filter((id) => id !== userId);
  if (cancelling) {
    await notifyUsers(others, 'game_cancelled', { matchId: match.id, title: updated.title, reason: input.reason ?? '' });
  } else if (moving || input.status === 'postponed') {
    await notifyUsers(others, 'game_postponed', {
      matchId: match.id,
      title: updated.title,
      newDate: moving ? updated.starts_at : '',
      reason: input.reason ?? '',
    });
  }
  return { state: 'updated', actions: [], match: updated };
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
  // Block publishing a window that overlaps an existing slot: the usual mistake with
  // weekly repeats, and the calendar would otherwise show two slots for one time.
  const firstStart = new Date(input.startsAt).getTime();
  const lastEnd = new Date(input.endsAt).getTime() + (input.repeatWeeks - 1) * weekMs;
  const { data: existing, error: existingErr } = await db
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
    venue_id: input.venueId,
    starts_at: new Date(new Date(input.startsAt).getTime() + i * weekMs).toISOString(),
    ends_at: new Date(new Date(input.endsAt).getTime() + i * weekMs).toISOString(),
    capacity: input.capacity,
    price: input.price ?? null,
    currency: input.price !== undefined ? (input.currency ?? null) : null,
  }));
  const { data, error } = await db.from('venue_slots').insert(rows).select('id');
  if (error) throw dbError(error);
  const ids = (data as { id: string }[]) ?? [];
  const slot = await loadSlot(db, ids[0]?.id ?? '');
  return { state: 'created', actions: ['request_booking'], slot, created: ids.length };
}

export async function requestBooking(
  db: SupabaseClient,
  userId: string,
  input: RequestBookingInput,
): Promise<unknown> {
  const venue = await loadVenue(db, input.venueId);
  if (venue.status !== 'approved') {
    throw new ActionError(409, 'This venue is waiting for approval and cannot take bookings yet.');
  }
  let startsAt = input.requestedStartsAt ?? null;
  if (input.slotId) {
    const slot = await loadSlot(db, input.slotId);
    if (slot.venue_id !== venue.id) throw new ActionError(400, 'That slot is for another venue.');
    // Paid slots are collected through WaitApp, which is not switched on yet:
    // refuse rather than quietly book a priced slot for free.
    if (slot.price != null && slot.price > 0) {
      throw new ActionError(409, 'This slot is paid. Paid booking is not available yet.');
    }
    startsAt = slot.starts_at;
    const { data: mine } = await db
      .from('bookings')
      .select('id')
      .eq('slot_id', slot.id)
      .eq('requester_id', userId)
      .eq('status', 'confirmed');
    const { data: requested } = await db
      .from('bookings')
      .select('id')
      .eq('slot_id', slot.id)
      .eq('requester_id', userId)
      .eq('status', 'requested');
    if (((mine as unknown[]) ?? []).length > 0 || ((requested as unknown[]) ?? []).length > 0) {
      throw new ActionError(409, 'You already have a booking for this slot.');
    }
  }
  const { data, error } = await db
    .from('bookings')
    .insert({
      venue_id: venue.id,
      slot_id: input.slotId ?? null,
      match_id: input.matchId ?? null,
      requester_id: userId,
      requested_starts_at: startsAt,
      status: 'requested',
    })
    .select('id')
    .single();
  if (error) throw dbError(error);
  const booking = await loadBooking(db, (data as { id: string }).id);
  if (venue.owner_id && venue.owner_id !== userId) {
    await notifyUsers([venue.owner_id], 'booking_requested', {
      bookingId: booking.id,
      venueId: venue.id,
      title: venue.name,
      startsAt,
      matchId: input.matchId ?? null,
    });
  }
  return { state: booking.status, actions: ['cancel_booking'], booking };
}

export async function respondBooking(
  db: SupabaseClient,
  userId: string,
  bookingId: string,
  decision: 'confirm' | 'decline',
): Promise<unknown> {
  const booking = await loadBooking(db, bookingId);
  await requireVenueOwner(db, booking.venue_id, userId);
  if (booking.status !== 'requested') {
    throw new ActionError(409, 'This booking has already been answered.');
  }
  if (decision === 'decline') {
    const { error } = await db.from('bookings').update({ status: 'declined' }).eq('id', booking.id);
    if (error) throw dbError(error);
    await notifyUsers([booking.requester_id], 'booking_answered', {
    bookingId: booking.id,
    venueId: booking.venue_id,
    decision,
  });
    return { state: 'declined', actions: [], booking: await loadBooking(db, booking.id) };
  }
  let capacity = 1;
  if (booking.slot_id) {
    const slot = await loadSlot(db, booking.slot_id);
    capacity = slot.capacity;
    const confirmed = await confirmedForSlot(db, slot.id);
    if (confirmed >= capacity) {
      throw new ActionError(409, 'This slot is fully booked.');
    }
  }
  const { error } = await db.from('bookings').update({ status: 'confirmed' }).eq('id', booking.id);
  if (error) throw dbError(error);
  await notifyUsers([booking.requester_id], 'booking_answered', {
    bookingId: booking.id,
    venueId: booking.venue_id,
    decision,
  });
  const code = `CHB-${crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`;
  const { data: ticketRow, error: ticketErr } = await db
    .from('tickets')
    .insert({ booking_id: booking.id, user_id: booking.requester_id, code, status: 'issued' })
    .select('id')
    .single();
  if (ticketErr) throw dbError(ticketErr);
  const { data: ticketData } = await db
    .from('tickets')
    .select('*')
    .eq('id', (ticketRow as { id: string }).id)
    .maybeSingle();
  const ticket = ticketData ? ticketSchema.parse(ticketData) : null;
  return { state: 'confirmed', actions: ['check_in_ticket'], booking: await loadBooking(db, booking.id), ticket };
}

export async function cancelBooking(
  db: SupabaseClient,
  userId: string,
  bookingId: string,
): Promise<unknown> {
  const booking = await loadBooking(db, bookingId);
  if (booking.requester_id !== userId) {
    throw new ActionError(403, 'Only the person who booked can cancel it.');
  }
  if (booking.status !== 'requested' && booking.status !== 'confirmed') {
    throw new ActionError(409, 'This booking is already closed.');
  }
  const { error } = await db.from('bookings').update({ status: 'cancelled' }).eq('id', booking.id);
  if (error) throw dbError(error);
  const { error: ticketErr } = await db
    .from('tickets')
    .update({ status: 'cancelled' })
    .eq('booking_id', booking.id)
    .eq('status', 'issued');
  if (ticketErr) throw dbError(ticketErr);
  return { state: 'cancelled', actions: [], booking: await loadBooking(db, booking.id) };
}

export async function checkInTicket(
  db: SupabaseClient,
  userId: string,
  ticketId: string,
): Promise<unknown> {
  const { data, error } = await db.from('tickets').select('*').eq('id', ticketId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new ActionError(404, 'Ticket not found.');
  const ticket: Ticket = ticketSchema.parse(data);
  const booking = await loadBooking(db, ticket.booking_id);
  await requireVenueOwner(db, booking.venue_id, userId);
  if (ticket.status !== 'issued') {
    throw new ActionError(409, 'This ticket has already been used or cancelled.');
  }
  const { error: updErr } = await db.from('tickets').update({ status: 'used' }).eq('id', ticket.id);
  if (updErr) throw dbError(updErr);
  const { data: updated } = await db.from('tickets').select('*').eq('id', ticket.id).maybeSingle();
  return { state: 'used', actions: [], ticket: updated ? ticketSchema.parse(updated) : null };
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
  const slot = await loadSlotForOwner(db, input.slotId, userId);
  const startsAt = input.startsAt ?? slot.starts_at;
  const endsAt = input.endsAt ?? slot.ends_at;
  if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
    throw new ActionError(400, 'The slot must end after it starts.');
  }
  const confirmed = await confirmedForSlot(db, slot.id);
  if (input.capacity !== undefined && input.capacity < confirmed) {
    throw new ActionError(409, `${confirmed} bookings are already confirmed. Capacity cannot go below that.`);
  }
  const timeChanged =
    new Date(startsAt).getTime() !== new Date(slot.starts_at).getTime() ||
    new Date(endsAt).getTime() !== new Date(slot.ends_at).getTime();
  if (timeChanged && confirmed > 0) {
    throw new ActionError(
      409,
      'People already hold confirmed bookings for this time. Cancel them first, or add a new slot.',
    );
  }
  const patch: Record<string, unknown> = { starts_at: startsAt, ends_at: endsAt };
  if (input.capacity !== undefined) patch['capacity'] = input.capacity;
  if (input.price !== undefined) {
    patch['price'] = input.price;
    patch['currency'] = input.price === null ? null : (input.currency ?? slot.currency ?? 'ZMW');
  }
  const { error } = await db.from('venue_slots').update(patch).eq('id', slot.id);
  if (error) throw dbError(error);
  return { state: 'saved', actions: [], slot: await loadSlot(db, slot.id) };
}

export async function deleteVenueSlot(
  db: SupabaseClient,
  userId: string,
  input: DeleteVenueSlotInput,
): Promise<unknown> {
  const slot = await loadSlotForOwner(db, input.slotId, userId);
  if ((await confirmedForSlot(db, slot.id)) > 0) {
    throw new ActionError(409, 'People hold confirmed bookings for this slot. Decline or cancel them first.');
  }
  // Pending requests for a deleted slot are declined, and their requesters told.
  const { data: pending } = await db
    .from('bookings')
    .select('id,requester_id')
    .eq('slot_id', slot.id)
    .eq('status', 'requested');
  const open = (pending ?? []) as { id: string; requester_id: string }[];
  if (open.length > 0) {
    const { error: declineErr } = await db
      .from('bookings')
      .update({ status: 'declined' })
      .in(
        'id',
        open.map((b) => b.id),
      );
    if (declineErr) throw dbError(declineErr);
    await notifyUsers(
      open.map((b) => b.requester_id),
      'booking_answered',
      { venueId: slot.venue_id, decision: 'decline' },
    );
  }
  const { error } = await db.from('venue_slots').delete().eq('id', slot.id);
  if (error) throw dbError(error);
  return { state: 'deleted', actions: [], declined: open.length };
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
  const competition = await loadCompetition(db, input.competitionId);
  if (competition.status !== 'registration') {
    throw new ActionError(409, 'Entries are closed for this tournament.');
  }
  if (competition.registration_closes_at && new Date(competition.registration_closes_at).getTime() < Date.now()) {
    throw new ActionError(409, 'Registration has closed.');
  }
  if (competition.registration_questions.some((q) => q.required)) {
    throw new ActionError(409, 'This competition has entry questions. Enter from the competition page in the app.');
  }
  await requireCaptain(db, input.teamId, userId);
  const team = await loadTeam(db, input.teamId);
  if (team.sport_id !== competition.sport_id) {
    throw new ActionError(409, 'That team plays a different sport.');
  }
  const entries = await loadEntries(db, competition.id);
  if (entries.includes(team.id)) {
    return { state: competition.status, actions: [], competition, entries };
  }
  if (entries.length >= competition.max_entries) {
    throw new ActionError(409, 'This tournament is full.');
  }
  const status = competition.requires_approval ? 'pending' : 'approved';
  const { error } = await db
    .from('competition_entries')
    .insert({ competition_id: competition.id, team_id: team.id, status });
  if (error) throw dbError(error);
  if (competition.organiser_id !== userId) {
    await notifyUsers([competition.organiser_id], 'entry_received', { competitionId: competition.id, name: competition.name, teamName: team.name, status });
  }
  return { state: status, actions: [], competition, entries: status === 'approved' ? [...entries, team.id] : entries };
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
  const entries = await loadEntries(db, competition.id);
  if (entries.length < 2) {
    throw new ActionError(409, 'At least 2 teams must enter before fixtures can be made.');
  }
  const pairings = roundRobinPairings(entries);
  for (const [homeTeamId, awayTeamId] of pairings) {
    const { error } = await db.from('fixtures').insert({
      competition_id: competition.id,
      home_team_id: homeTeamId,
      away_team_id: awayTeamId,
      status: 'scheduled',
    });
    if (error) throw dbError(error);
  }
  const { error: updErr } = await db
    .from('competitions')
    .update({ status: 'live' })
    .eq('id', competition.id);
  if (updErr) throw dbError(updErr);
  const fixtures = await loadFixtures(db, competition.id);
  return { state: 'live', actions: ['post_result'], competition: { ...competition, status: 'live' as const }, fixtures };
}

// Writes a fixture's final score, tells followers, and finishes the tournament when
// every fixture is in. Shared by the organiser typing a result and by a finished
// scoreboard, so both land in the standings the same way.
export async function recordFixtureResult(
  db: SupabaseClient,
  fixtureId: string,
  homeScore: number,
  awayScore: number,
  actorId: string,
  winnerTeamId?: string,
): Promise<{ competition: Competition; fixtures: Fixture[]; standings: unknown; finished: boolean }> {
  const fixture = await loadFixture(db, fixtureId);
  const competition = await loadCompetition(db, fixture.competition_id);
  const { error } = await db
    .from('fixtures')
    .update({ status: 'finished', home_score: homeScore, away_score: awayScore, winner_team_id: winnerTeamId ?? null })
    .eq('id', fixture.id);
  if (error) throw dbError(error);
  // Knockout: the winner moves into the next round's slot.
  const { champion } = fixture.stage === 'knockout' ? await advanceKnockout(db, fixture.id) : { champion: null };
  const entries = await loadEntries(db, competition.id);
  const fixtures = await loadFixtures(db, competition.id);
  const standings = leagueTable(entries, fixtures.filter((f) => f.stage !== 'knockout'), {
    win: competition.points_win,
    draw: competition.points_draw,
    loss: competition.points_loss,
  });
  const followerIds = await social.competitionFollowers(privilegedClient(db), competition.id);
  await notifyUsers(
    followerIds.filter((id) => id !== actorId),
    'result_posted',
    { competitionId: competition.id, fixtureId: fixture.id },
  );
  const hasKnockout = fixtures.some((f) => f.stage === 'knockout');
  const finished = hasKnockout
    ? champion !== null
    : competition.format !== 'groups_knockout' && fixtures.every((f) => f.status === 'finished' || f.status === 'cancelled');
  if (champion) {
    const { data: membersRows } = await db.from('team_members').select('user_id').eq('team_id', champion);
    await notifyUsers(((membersRows ?? []) as { user_id: string }[]).map((r) => r.user_id), 'competition_won', {
      competitionId: competition.id,
      name: competition.name,
    });
  }
  await records.onGameFinished(privilegedClient(db), 'fixture', fixture.id);
  if (finished) await social.eventNewsToCircle(privilegedClient(db), competition.id, `${competition.name} is over. See the final table and results.`);
  if (finished) {
    const { error: finishErr } = await db.from('competitions').update({ status: 'finished' }).eq('id', competition.id);
    if (finishErr) throw dbError(finishErr);
    return { competition: { ...competition, status: 'finished' as const }, fixtures, standings, finished };
  }
  return { competition, fixtures, standings, finished };
}

// Undo of a posted result (a scoreboard reopened after full time): the fixture goes
// back to scheduled, and a finished tournament is live again.
export async function clearFixtureResult(db: SupabaseClient, fixtureId: string): Promise<void> {
  const fixture = await loadFixture(db, fixtureId);
  const { error } = await db
    .from('fixtures')
    .update({ status: 'scheduled', home_score: null, away_score: null })
    .eq('id', fixture.id);
  if (error) throw dbError(error);
  const { error: compErr } = await db
    .from('competitions')
    .update({ status: 'live' })
    .eq('id', fixture.competition_id)
    .eq('status', 'finished');
  if (compErr) throw dbError(compErr);
}

export async function postResult(
  db: SupabaseClient,
  userId: string,
  input: PostResultInput,
): Promise<unknown> {
  const fixture = await loadFixture(db, input.fixtureId);
  const competition = await loadCompetition(db, fixture.competition_id);
  if (competition.organiser_id !== userId) {
    throw new ActionError(403, 'Only the tournament organiser can post results.');
  }
  if (competition.status !== 'live') {
    throw new ActionError(409, 'This tournament is not live.');
  }
  if (fixture.status === 'finished' || fixture.status === 'cancelled') {
    throw new ActionError(409, 'This result is already in.');
  }
  if (fixture.stage === 'knockout' && input.homeScore === input.awayScore) {
    throw new ActionError(400, 'A knockout game needs a winner. Use Report result and pick who won on penalties.');
  }
  const result = await recordFixtureResult(db, fixture.id, input.homeScore, input.awayScore, userId);
  if (result.finished) {
    return { state: 'finished', actions: [], competition: result.competition, fixtures: result.fixtures, standings: result.standings };
  }
  return { state: competition.status, actions: ['post_result'], competition, fixtures: result.fixtures, standings: result.standings };
}

export async function postAnnouncement(
  db: SupabaseClient,
  userId: string,
  input: PostAnnouncementInput,
): Promise<unknown> {
  const competition = await loadCompetition(db, input.competitionId);
  if (competition.organiser_id !== userId) {
    throw new ActionError(403, 'Only the tournament organiser can announce.');
  }
  const { data, error } = await db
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
  const rows = ids.map((user_id) => ({ user_id, type, payload }));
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
          if (!ids.includes(guardianId)) rows.push({ user_id: guardianId, type, payload: { ...payload, childId, childName: nameOf.get(childId) } });
        }
      }
    }
  } catch {
    // Guardians are a bonus: the child's own notification still goes.
  }
  try {
    const { error } = await createServiceClient().from('notifications').insert(rows);
    if (error) console.error('notification failed', type, error.message);
    else await sendPush(createServiceClient(), rows);
  } catch (err) {
    console.error('notification failed', type, err instanceof Error ? err.message : 'unknown');
  }
}

export async function createCircle(
  db: SupabaseClient,
  userId: string,
  input: CreateCircleInput,
): Promise<unknown> {
  await refuseIfMinor(privilegedClient(db), userId, 'Circles are open communities for adults. Under-18s play through their team, school or club.');
  const { data, error } = await db
    .from('circles')
    .insert({
      name: input.name,
      sport_id: input.sportId,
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
  const { error: memberErr } = await db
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
  const { error } = await db.from('circle_members').insert({ circle_id: circle.id, user_id: userId });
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
  const { error } = await db
    .from('circle_members')
    .delete()
    .eq('circle_id', circle.id)
    .eq('user_id', userId);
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
  // Adds the player if they aren't in the team yet; an existing member keeps their role (an owner setting their own
  // position used to be demoted to player and lose the team).
  const { error: joinError } = await db
    .from('team_members')
    .upsert({ team_id: input.teamId, user_id: targetId, role: 'player' }, { onConflict: 'team_id,user_id', ignoreDuplicates: true });
  if (joinError) throw dbError(joinError);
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

export async function updateTeam(
  db: SupabaseClient,
  userId: string,
  input: UpdateTeamInput,
): Promise<unknown> {
  await loadTeam(db, input.teamId);
  await requireCaptain(db, input.teamId, userId);
  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.area !== undefined) patch.area = input.area;
  if (input.city !== undefined) patch.city = input.city;
  if (input.description !== undefined) patch.description = input.description;
  if (input.logoUrl !== undefined) patch.logo_url = input.logoUrl;
  if (input.coverUrl !== undefined) patch.cover_url = input.coverUrl;
  if (input.sportId !== undefined) patch.sport_id = input.sportId;
  if (Object.keys(patch).length === 0) throw new ActionError(400, 'Nothing to update.');
  const { data, error } = await db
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
  const { data: open, error: openError } = await db
    .from('challenges')
    .select('id')
    .eq('team_id', teamId)
    .in('status', ['open', 'reschedule_proposed'])
    .limit(1);
  if (openError) throw dbError(openError);
  if ((open ?? []).length > 0) {
    throw new ActionError(409, 'This team has open challenges. Close or finish them first.');
  }
  const { data: entries, error: entriesError } = await db
    .from('competition_entries')
    .select('id')
    .eq('team_id', teamId)
    .limit(1);
  if (entriesError) throw dbError(entriesError);
  if ((entries ?? []).length > 0) {
    throw new ActionError(409, 'This team has tournament history and cannot be deleted.');
  }
  const { error } = await db.from('teams').delete().eq('id', teamId);
  if (error) throw dbError(error);
  return { state: 'deleted', teamId };
}

export async function removeMember(
  db: SupabaseClient,
  userId: string,
  input: RemoveMemberInput,
): Promise<unknown> {
  await loadTeam(db, input.teamId);
  await requireCaptain(db, input.teamId, userId);
  const { data: target, error: targetError } = await db
    .from('team_members')
    .select('role')
    .eq('team_id', input.teamId)
    .eq('user_id', input.userId)
    .maybeSingle();
  if (targetError) throw dbError(targetError);
  if (!target) throw new ActionError(404, 'That player is not on this team.');
  if ((target as { role: string }).role === 'owner' && (await ownerCount(db, input.teamId)) <= 1) {
    throw new ActionError(409, 'You cannot remove the last owner. Hand over ownership first.');
  }
  const { error } = await db
    .from('team_members')
    .delete()
    .eq('team_id', input.teamId)
    .eq('user_id', input.userId);
  if (error) throw dbError(error);
  return { state: 'removed', teamId: input.teamId, userId: input.userId };
}

export async function setRole(
  db: SupabaseClient,
  userId: string,
  input: SetRoleInput,
): Promise<unknown> {
  await loadTeam(db, input.teamId);
  await requireOwner(db, input.teamId, userId);
  const { data: target, error: targetError } = await db
    .from('team_members')
    .select('role')
    .eq('team_id', input.teamId)
    .eq('user_id', input.userId)
    .maybeSingle();
  if (targetError) throw dbError(targetError);
  if (!target) throw new ActionError(404, 'That player is not on this team.');
  if (
    (target as { role: string }).role === 'owner' &&
    input.role !== 'owner' &&
    (await ownerCount(db, input.teamId)) <= 1
  ) {
    throw new ActionError(409, 'You cannot demote the last owner. Hand over ownership first.');
  }
  const { error } = await db
    .from('team_members')
    .update({ role: input.role })
    .eq('team_id', input.teamId)
    .eq('user_id', input.userId);
  if (error) throw dbError(error);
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
  const { error: claimError } = await db
    .from('invite_links')
    .update({ claimed_by: userId, claimed_at: new Date().toISOString() })
    .eq('code', code);
  if (claimError) throw dbError(claimError);
  if (row.team_id) {
    const { error: joinError } = await db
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

// A game in a weekly series changed state: keep the next four in place.
async function topUpAfter(db: SupabaseClient, matchId: string | undefined): Promise<void> {
  if (!matchId) return;
  try {
    const { data } = await db.from('matches').select('series_id').eq('id', matchId).maybeSingle();
    const seriesId = (data as { series_id?: string | null } | null)?.series_id;
    if (seriesId) await topUpSeries(privilegedClient(db), seriesId);
  } catch (err) {
    console.error('series top-up failed', err instanceof Error ? err.message : 'unknown');
  }
}

// HTTP entry points: parse once with the shared schema, then dispatch.
// Notifications land with the Day 5 board; the matches migrations have
// no notifications table yet, so no notification rows are written here.
/** A finished game in a circle gets a result post in that channel (once). */
async function resultToCircle(db: SupabaseClient, matchId: string | undefined): Promise<void> {
  if (!matchId) return;
  const svc = privilegedClient(db);
  const { data } = await svc.from('matches').select('id,title,circle_id,status,home_score,away_score').eq('id', matchId).maybeSingle();
  const m = data as { id: string; title: string; circle_id: string | null; status: string; home_score: number | null; away_score: number | null } | null;
  if (!m?.circle_id || m.status !== 'finished') return;
  const { data: already } = await svc.from('circle_posts').select('id').eq('circle_id', m.circle_id).eq('link_id', m.id).eq('kind', 'result').maybeSingle();
  if (already) return;
  const score = m.home_score != null && m.away_score != null ? ` ${m.home_score}-${m.away_score}` : '';
  await social.autoPost(svc, m.circle_id, 'result', { type: 'match', id: m.id }, `Final: ${m.title}${score}.`);
}

export async function runAction(
  db: SupabaseClient,
  userId: string,
  name: string,
  body: unknown,
): Promise<unknown> {
  switch (name) {
    case 'create_match':
      return createMatch(db, userId, createMatchSchema.parse(body));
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
      return races.createRace(privilegedClient(db), userId, body);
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
    case 'start_gun':
      return races.startGun(privilegedClient(db), userId, body);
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
    case 'set_free_tonight':
      return records.setFreeTonight(privilegedClient(db), userId, body);
    case 'clear_free_tonight':
      return records.clearFreeTonight(privilegedClient(db), userId);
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
    case 'cancel_competition':
      return cancelCompetition(privilegedClient(db), userId, competitionIdSchema.parse(body).competitionId).then(() => ({ state: 'cancelled' }));
    case 'create_series':
      return createSeries(privilegedClient(db), userId, createSeriesSchema.parse(body));
    case 'end_series':
      return endSeries(privilegedClient(db), userId, seriesIdSchema.parse(body).seriesId).then(() => ({ state: 'ended' }));
    case 'skip_occurrence':
      return skipOccurrence(privilegedClient(db), userId, skipOccurrenceSchema.parse(body)).then(() => ({ state: 'skipped' }));
    case 'join_series':
      return joinSeries(privilegedClient(db), userId, seriesIdSchema.parse(body).seriesId);
    case 'leave_series':
      return leaveSeries(privilegedClient(db), userId, seriesIdSchema.parse(body).seriesId).then(() => ({ state: 'left' }));
    case 'post_result':
      return postResult(db, userId, postResultSchema.parse(body));
    case 'report_score': {
      const out = await reportScore(db, userId, reportScoreSchema.parse(body));
      await topUpAfter(db, (body as { matchId?: string }).matchId);
      await resultToCircle(db, (body as { matchId?: string }).matchId);
      if ((body as { matchId?: string }).matchId) await records.onGameFinished(privilegedClient(db), 'match', (body as { matchId: string }).matchId);
      return out;
    }
    case 'update_match': {
      const out = await updateMatch(db, userId, updateMatchSchema.parse(body));
      await topUpAfter(db, (body as { matchId?: string }).matchId);
      // Finishing (or reopening) a game updates records and ratings; a cancelled game drops out of them.
      if ((body as { matchId?: string }).matchId) {
        await resultToCircle(db, (body as { matchId: string }).matchId);
        await records.onGameFinished(privilegedClient(db), 'match', (body as { matchId: string }).matchId);
      }
      return out;
    }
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
  if (err instanceof ActionError) return { status: err.status, message: err.message };
  if (err instanceof z.ZodError) {
    return { status: 400, message: err.issues[0]?.message ?? 'Check the input and try again.' };
  }
  return { status: 500, message: 'Something went wrong.' };
}
