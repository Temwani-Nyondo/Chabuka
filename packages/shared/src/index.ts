import { z } from 'zod';
import { moveRequestSchema } from './ties.js';

// Fixed value sets (brief section 6). Defined once here, reused by the web
// app, API, helper, and MCP server.
export const LEVELS = ['recreational', 'intermediate', 'competitive'] as const;
export const levelSchema = z.enum(LEVELS);
export type Level = z.infer<typeof levelSchema>;

export const LEVEL_LABELS: Record<Level, string> = {
  recreational: 'Recreational',
  intermediate: 'Intermediate',
  competitive: 'Competitive',
};

export const sportSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  formats: z.array(z.string()),
});
export type Sport = z.infer<typeof sportSchema>;

export const sportListSchema = z.array(sportSchema);

export const profileSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(80).nullable(),
  photo_url: z.string().url().nullable().optional(),
  cover_url: z.string().url().nullable().optional(),
  country: z.string().max(80).nullable().optional(),
  city: z.string().max(80).nullable().optional(),
  area: z.string().min(1).max(80).nullable(),
  lat: z.number().nullable().optional(),
  lng: z.number().nullable().optional(),
  bio: z.string().max(280).nullable().optional(),
  // Optional, banded in UI: exact age is never displayed anywhere.
  birth_year: z.number().int().min(1930).max(2025).nullable().optional(),
  gender: z.string().max(40).nullable().optional(),
  /** Two-letter country and IANA time zone (plan Part B, phase 5). */
  country_code: z.string().max(2).nullable().optional(),
  time_zone: z.string().max(60).nullable().optional(),
});
export type Profile = z.infer<typeof profileSchema>;

export const AGE_BANDS = ['Under 18', '18–24', '25–34', '35–44', '45+'] as const;
export type AgeBand = (typeof AGE_BANDS)[number];

export function ageBand(birthYear: number | null | undefined, now = new Date()): AgeBand | null {
  if (!birthYear) return null;
  const age = now.getFullYear() - birthYear;
  if (age < 18) return 'Under 18';
  if (age <= 24) return '18–24';
  if (age <= 34) return '25–34';
  if (age <= 44) return '35–44';
  return '45+';
}

// Day 1 onboarding: name, photo (optional), area, sports + one level for all.
export const onboardingSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80),
  area: z.string().trim().min(1, 'Area is required').max(80),
  photoUrl: z.string().url().optional(),
  // Optional since setup takes just a name and an area (sports are picked later, or come from the invite).
  sportIds: z.array(z.string().uuid()).max(20).default([]),
  level: levelSchema,
  town: z.string().trim().max(80).optional(),
  birthYear: z.number().int().min(1930).max(2025).optional(),
  gender: z.string().trim().max(40).optional(),
});
export type OnboardingInput = z.infer<typeof onboardingSchema>;

export const userSportSchema = z.object({
  user_id: z.string().uuid(),
  sport_id: z.string().uuid(),
  level: levelSchema,
});
export type UserSport = z.infer<typeof userSportSchema>;

// --- Matches (brief sections 5-7): one action layer, shared by web, API,
// helper and MCP. Status transitions live in the API action layer, never
// in the database or the UI.
export const MATCH_STATUSES = [
  'open',
  'full',
  'game_on',
  'postponed',
  'cancelled',
  'finished',
  // Closed with no score: it counts for nothing, and a score can still be added.
  'no_result',
] as const;
export const matchStatusSchema = z.enum(MATCH_STATUSES);
export type MatchStatus = z.infer<typeof matchStatusSchema>;

export const MATCH_KINDS = ['players', 'team-vs-team'] as const;
export const matchKindSchema = z.enum(MATCH_KINDS);
export type MatchKind = z.infer<typeof matchKindSchema>;

export const VISIBILITIES = ['public', 'private'] as const;
export const visibilitySchema = z.enum(VISIBILITIES);
export type Visibility = z.infer<typeof visibilitySchema>;

export const matchSchema = z.object({
  id: z.string().uuid(),
  organiser_id: z.string().uuid(),
  sport_id: z.string().uuid(),
  title: z.string().min(1).max(80),
  starts_at: z.string(),
  venue_id: z.string().uuid().nullable().optional(),
  place_id: z.string().nullable().optional(),
  venue_name: z.string().nullable().optional(),
  lat: z.number().nullable().optional(),
  lng: z.number().nullable().optional(),
  area: z.string().nullable().optional(),
  format: z.string().nullable().optional(),
  /** The most who can play; null where there is no limit (a run, a ride). */
  capacity: z.number().int().positive().nullable(),
  level: levelSchema.nullable().optional(),
  kind: matchKindSchema,
  visibility: visibilitySchema,
  crowd: z.enum(['adults', 'women', 'men']).optional(),
  status: matchStatusSchema,
  notes: z.string().nullable().optional(),
  circle_id: z.string().uuid().nullable().optional(),
  /** A team's own session or match, made from a booking. */
  team_id: z.string().uuid().nullable().optional(),
  /** The venue's clock: a game shows in the time where it is played. */
  time_zone: z.string().nullable().optional(),
  home_score: z.number().int().nullable().optional(),
  away_score: z.number().int().nullable().optional(),
  series_id: z.string().uuid().nullable().optional(),
  /** 'auto': nobody answered, so the scoreboard's last score stands until someone confirms it. */
  result_source: z.enum(['manual', 'scoreboard', 'auto']).nullable().optional(),
  result_confirmed: z.boolean().optional(),
});
export type Match = z.infer<typeof matchSchema>;

export const participantSchema = z.object({
  match_id: z.string().uuid(),
  user_id: z.string().uuid(),
  status: z.enum(['joined', 'withdrawn']),
});
export type Participant = z.infer<typeof participantSchema>;

// Action inputs. The same schema validates in the web form, the API and
// the MCP tools, so each rule is written once.
export const CROWDS = ['adults', 'women', 'men'] as const;
export type Crowd = (typeof CROWDS)[number];
export const CROWD_LABELS: Record<Crowd, string> = { adults: 'Any adult', women: 'Women only', men: 'Men only' };

export const createMatchSchema = z.object({
  sportId: z.string().uuid(),
  title: z.string().trim().min(1, 'Title is required').max(80),
  startsAt: z.iso.datetime({ offset: true }),
  venueId: z.string().uuid().optional(),
  placeId: z.string().trim().max(300).optional(),
  venueName: z.string().trim().max(120).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  area: z.string().trim().min(1, 'Area is required').max(80),
  format: z.string().trim().max(40).optional(),
  capacity: z.number().int().min(2).max(1000).nullable().optional(),
  level: levelSchema,
  visibility: visibilitySchema.default('public'),
  /** Who it is for. Every open game is for adults; it may be for women or men only. */
  crowd: z.enum(CROWDS).optional(),
  notes: z.string().trim().max(500).optional(),
  circleId: z.string().uuid().optional(),
  // Book this venue slot for the game: the venue sees the request tied to the game.
  slotId: z.string().uuid().optional(),
});
export type CreateMatchInput = z.infer<typeof createMatchSchema>;

export const matchIdSchema = z.object({
  matchId: z.string().uuid(),
});
export type MatchIdInput = z.infer<typeof matchIdSchema>;

// Organiser edits to a game: details, a new time, cancel, or close it out.
// Only the fields given change. 'finished' is refused before kick-off.
export const updateMatchSchema = z.object({
  matchId: z.string().uuid(),
  title: z.string().trim().min(1, 'Title is required').max(80).optional(),
  startsAt: z.iso.datetime({ offset: true }).optional(),
  /** null takes the limit off. */
  capacity: z.number().int().min(2).max(1000).nullable().optional(),
  level: levelSchema.optional(),
  notes: z.string().trim().max(500).optional(),
  status: z.enum(['open', 'postponed', 'cancelled', 'finished', 'no_result']).optional(),
  reason: z.string().trim().max(200).optional(),
});
export type UpdateMatchInput = z.infer<typeof updateMatchSchema>;

// --- Venues (brief section 7): listed places to play, picked from the map
// or a listing; a dropped pin on a match is venue_id-less lat/lng. ---
export const venueSchema = z.object({
  id: z.string().uuid(),
  owner_id: z.string().uuid().nullable().optional(),
  google_place_id: z.string().nullable().optional(),
  name: z.string().min(1).max(80),
  area: z.string().nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  sports: z.array(z.string()).default([]),
  facility_types: z.array(z.string()).default([]),
  price_note: z.string().nullable().optional(),
  contact: z.string().nullable().optional(),
  hours: z.string().nullable().optional(),
  // The WaitApp bookable-venue account that holds this venue's spaces and calendar (null: not linked, free request flow).
  waitapp_restaurant_id: z.string().nullable().optional(),
  photos: z.array(z.string()).default([]),
  // Approval state. Defaults to approved so rows read before the column existed still parse.
  status: z.enum(['pending', 'approved', 'rejected']).default('approved'),
  review_note: z.string().nullable().optional(),
});
export type Venue = z.infer<typeof venueSchema>;
export type VenueStatus = Venue['status'];

export const venueListSchema = z.array(venueSchema);

// Lusaka centre: the map opens here until a venue or pin says otherwise.
export const DEFAULT_MAP_CENTER = { lat: -15.3875, lng: 28.3228 } as const;

// --- Venue system (Amendment 3): profiles, dashboard, free bookings ---
// Every booking and ticket is free in the MVP; there is no price or payment
// field anywhere in these schemas on purpose.
export const createVenueSchema = z.object({
  name: z.string().trim().min(1, 'Venue name is required').max(80),
  area: z.string().trim().min(1, 'Area is required').max(80),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  googlePlaceId: z.string().trim().max(300).optional(),
  sports: z.array(z.string().trim().min(1).max(40)).default([]),
  facilityTypes: z.array(z.string().trim().min(1).max(60)).default([]),
  priceNote: z.string().trim().max(120).optional(),
  contact: z.string().trim().max(120).optional(),
});
export type CreateVenueInput = z.infer<typeof createVenueSchema>;

export const venueSlotSchema = z.object({
  id: z.string().uuid(),
  venue_id: z.string().uuid(),
  starts_at: z.string(),
  ends_at: z.string(),
  capacity: z.number().int().positive(),
  // Null or absent means a free slot.
  price: z.coerce.number().nonnegative().nullable().optional(),
  currency: z.string().nullable().optional(),
});
export type VenueSlot = z.infer<typeof venueSlotSchema>;

export const createVenueSlotSchema = z.object({
  venueId: z.string().uuid(),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }),
  capacity: z.number().int().min(1).max(50).default(1),
  price: z.number().min(0).max(1_000_000).optional(),
  currency: z.string().trim().length(3).optional(),
  // Repeat the same window weekly, e.g. 8 = this week plus the next seven.
  repeatWeeks: z.number().int().min(1).max(12).default(1),
});
export type CreateVenueSlotInput = z.infer<typeof createVenueSlotSchema>;

// Owner edits. Changing the name or the pin sends an approved venue back to review.
export const updateVenueSchema = z.object({
  venueId: z.string().uuid(),
  name: z.string().trim().min(1).max(80).optional(),
  area: z.string().trim().min(1).max(80).optional(),
  sports: z.array(z.string().trim().min(1).max(40)).optional(),
  facilityTypes: z.array(z.string().trim().min(1).max(60)).optional(),
  priceNote: z.string().trim().max(120).optional(),
  contact: z.string().trim().max(120).optional(),
  hours: z.string().trim().max(200).optional(),
  photos: z.array(z.string().url().max(500)).max(8).optional(),
});
export type UpdateVenueInput = z.infer<typeof updateVenueSchema>;

export const updateVenueSlotSchema = z.object({
  slotId: z.string().uuid(),
  startsAt: z.iso.datetime({ offset: true }).optional(),
  endsAt: z.iso.datetime({ offset: true }).optional(),
  capacity: z.number().int().min(1).max(50).optional(),
  price: z.number().min(0).max(1_000_000).nullable().optional(),
  currency: z.string().trim().length(3).optional(),
});
export type UpdateVenueSlotInput = z.infer<typeof updateVenueSlotSchema>;

export const deleteVenueSlotSchema = z.object({ slotId: z.string().uuid() });
export type DeleteVenueSlotInput = z.infer<typeof deleteVenueSlotSchema>;

// A person says "this venue is mine"; a platform admin decides.
export const claimVenueSchema = z.object({
  venueId: z.string().uuid(),
  message: z.string().trim().min(5, 'Tell us how you are connected to this venue').max(500),
});
export type ClaimVenueInput = z.infer<typeof claimVenueSchema>;

export const reviewClaimSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(300).optional(),
});
export type ReviewClaimInput = z.infer<typeof reviewClaimSchema>;

// Admin pre-lists a real venue so its owner can claim it.
export const adminAddVenueSchema = createVenueSchema.extend({
  ownerEmail: z.string().trim().email().optional(),
});
export type AdminAddVenueInput = z.infer<typeof adminAddVenueSchema>;

export const reviewVenueSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(300).optional(),
});
export type ReviewVenueInput = z.infer<typeof reviewVenueSchema>;

export const BOOKING_STATUSES = ['requested', 'confirmed', 'declined', 'cancelled'] as const;
export const bookingStatusSchema = z.enum(BOOKING_STATUSES);
export type BookingStatus = z.infer<typeof bookingStatusSchema>;

export const bookingSchema = z.object({
  id: z.string().uuid(),
  venue_id: z.string().uuid(),
  slot_id: z.string().uuid().nullable().optional(),
  match_id: z.string().uuid().nullable().optional(),
  requester_id: z.string().uuid(),
  requested_starts_at: z.string().nullable().optional(),
  status: bookingStatusSchema,
});
export type Booking = z.infer<typeof bookingSchema>;

export const requestBookingSchema = z
  .object({
    venueId: z.string().uuid(),
    slotId: z.string().uuid().optional(),
    matchId: z.string().uuid().optional(),
    requestedStartsAt: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((v) => Boolean(v.slotId || v.requestedStartsAt), {
    message: 'Pick a listed slot or request a time.',
  });
export type RequestBookingInput = z.infer<typeof requestBookingSchema>;

export const respondBookingSchema = z.object({
  bookingId: z.string().uuid(),
  decision: z.enum(['confirm', 'decline']),
});
export type RespondBookingInput = z.infer<typeof respondBookingSchema>;

export const bookingIdSchema = z.object({ bookingId: z.string().uuid() });
export type BookingIdInput = z.infer<typeof bookingIdSchema>;

export const TICKET_STATUSES = ['issued', 'used', 'cancelled'] as const;
export const ticketStatusSchema = z.enum(TICKET_STATUSES);
export type TicketStatus = z.infer<typeof ticketStatusSchema>;

export const ticketSchema = z.object({
  id: z.string().uuid(),
  booking_id: z.string().uuid(),
  user_id: z.string().uuid(),
  code: z.string().min(1),
  status: ticketStatusSchema,
});
export type Ticket = z.infer<typeof ticketSchema>;

export const ticketIdSchema = z.object({ ticketId: z.string().uuid() });
export type TicketIdInput = z.infer<typeof ticketIdSchema>;

// --- Teams + challenges (brief sections 6-7) ---
export const TEAM_CATEGORIES = [
  'corporate',
  'neighbourhood',
  'recreational',
  'competitive',
  'veterans',
  'alumni',
  'social',
  'club',
] as const;
export const teamCategorySchema = z.enum(TEAM_CATEGORIES);
export type TeamCategory = z.infer<typeof teamCategorySchema>;
/**
 * Kinds a new team can pick. 'club' stays readable on old rows only: a team that belongs to a club, school or
 * academy says so through its organisation (teams.org_id), not through a category.
 */
export const NEW_TEAM_CATEGORIES = TEAM_CATEGORIES.filter((c) => c !== 'club') as Exclude<TeamCategory, 'club'>[];

export const TEAM_CATEGORY_LABELS: Record<TeamCategory, string> = {
  corporate: 'Corporate',
  neighbourhood: 'Neighbourhood',
  recreational: 'Recreational',
  competitive: 'Competitive',
  veterans: 'Veterans',
  alumni: 'Alumni',
  social: 'Social',
  club: 'Club',
};

export const TEAM_ROLES = ['owner', 'captain', 'player'] as const;
export const teamRoleSchema = z.enum(TEAM_ROLES);
export type TeamRole = z.infer<typeof teamRoleSchema>;

export const teamSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(80),
  logo_url: z.string().url().nullable().optional(),
  cover_url: z.string().url().nullable().optional(),
  sport_id: z.string().uuid(),
  category: teamCategorySchema,
  city: z.string().nullable().optional(),
  area: z.string().nullable().optional(),
  lat: z.number().nullable().optional(),
  lng: z.number().nullable().optional(),
  verified: z.boolean().optional(),
  created_by: z.string().uuid(),
  join_policy: z.enum(['invite', 'request', 'open']).optional(),
  kit_colour: z.string().nullable().optional(),
  // Set when an organiser listed the team before it joined Chabuka, and when its captain took it over.
  listed_at: z.string().nullable().optional(),
  claimed_at: z.string().nullable().optional(),
});
export type Team = z.infer<typeof teamSchema>;

export const CHALLENGE_STATUSES = [
  'open',
  'accepted',
  'reschedule_proposed',
  'declined',
  'expired',
] as const;
export const challengeStatusSchema = z.enum(CHALLENGE_STATUSES);
export type ChallengeStatus = z.infer<typeof challengeStatusSchema>;

export const challengeSchema = z.object({
  id: z.string().uuid(),
  team_id: z.string().uuid(),
  sport_id: z.string().uuid(),
  format: z.string().nullable().optional(),
  level: levelSchema.nullable().optional(),
  window_start: z.string(),
  window_end: z.string(),
  area: z.string().nullable().optional(),
  lat: z.number().nullable().optional(),
  lng: z.number().nullable().optional(),
  radius_km: z.number().nullable().optional(),
  status: challengeStatusSchema,
  opponent_team_id: z.string().uuid().nullable().optional(),
  proposed_starts_at: z.string().nullable().optional(),
  match_id: z.string().uuid().nullable().optional(),
  /** Sent to one team (from a booked match): only it can take it up. */
  target_team_id: z.string().uuid().nullable().optional(),
  /** Made inside a circle: only that circle's teams can take it up. */
  circle_id: z.string().uuid().nullable().optional(),
  created_by: z.string().uuid(),
});
export type Challenge = z.infer<typeof challengeSchema>;

/** A name somebody can read: not spaces or invisible characters alone. */
const teamName = z.string().trim().min(1, 'Team name is required').max(80, 'Keep the team name under 80 characters').refine((v) => /[\p{L}\p{N}]/u.test(v), 'Team name is required');
/** Pictures are web addresses: never a script or a data address. */
const pictureUrl = z.string().url('That picture link is not valid.').max(2000).regex(/^https?:\/\//i, 'That picture link is not valid.');

export const createTeamSchema = z.object({
  name: teamName,
  sportId: z.string().uuid(),
  category: teamCategorySchema.refine((c) => c !== 'club', 'A club team is made from the club\'s page').default('recreational'),
  city: z.string().trim().max(80).optional(),
  area: z.string().trim().min(1, 'Area is required').max(80),
  logoUrl: pictureUrl.optional(),
});
export type CreateTeamInput = z.infer<typeof createTeamSchema>;

export const postChallengeSchema = z.object({
  teamId: z.string().uuid(),
  /** A named opponent: only they see it and can take it. Left out, any team nearby can. */
  opponentTeamId: z.string().uuid().optional(),
  format: z.string().trim().max(40).optional(),
  level: levelSchema,
  windowStart: z.iso.datetime({ offset: true }),
  windowEnd: z.iso.datetime({ offset: true }),
  area: z.string().trim().min(1, 'Area is required').max(80),
  radiusKm: z.number().min(1).max(100).default(10),
  /** Post it inside a circle the team is in. */
  circleId: z.string().uuid().optional(),
});
export type PostChallengeInput = z.infer<typeof postChallengeSchema>;

export const challengeIdSchema = z.object({
  challengeId: z.string().uuid(),
});
export type ChallengeIdInput = z.infer<typeof challengeIdSchema>;

export const acceptChallengeSchema = z.object({
  challengeId: z.string().uuid(),
  opponentTeamId: z.string().uuid(),
  startsAt: z.iso.datetime({ offset: true }).optional(),
});
export type AcceptChallengeInput = z.infer<typeof acceptChallengeSchema>;

export const proposeTimeSchema = z.object({
  challengeId: z.string().uuid(),
  opponentTeamId: z.string().uuid(),
  proposedStartsAt: z.iso.datetime({ offset: true }),
});
export type ProposeTimeInput = z.infer<typeof proposeTimeSchema>;

// --- Team availability polls: captains ask "who's in?", members answer. ---
export const pollResponseSchema = z.enum(['in', 'out', 'maybe']);
export type PollResponse = z.infer<typeof pollResponseSchema>;

export const pollSchema = z.object({
  id: z.string().uuid(),
  team_id: z.string().uuid(),
  created_by: z.string().uuid(),
  question: z.string(),
  closes_at: z.string().nullable().optional(),
  status: z.enum(['open', 'closed']),
});
export type Poll = z.infer<typeof pollSchema>;

/** A poll closes by hand or when its time comes, whichever is first. */
export const pollIsOpen = (p: { status: string; closes_at?: string | null | undefined }, now: number = Date.now()): boolean =>
  p.status === 'open' && (!p.closes_at || new Date(p.closes_at).getTime() > now);

export const createPollSchema = z.object({
  teamId: z.string().uuid(),
  question: z.string().trim().min(1, 'Question is required').max(200),
  closesAt: z.iso.datetime({ offset: true }).optional(),
});
export type CreatePollInput = z.infer<typeof createPollSchema>;

export const answerPollSchema = z.object({
  pollId: z.string().uuid(),
  response: pollResponseSchema,
});
export type AnswerPollInput = z.infer<typeof answerPollSchema>;

// --- Post-game scores on casual matches (tournaments use post_result). ---
export const reportScoreSchema = z.object({
  matchId: z.string().uuid(),
  homeScore: z.number().int().min(0).max(999),
  awayScore: z.number().int().min(0).max(999),
  /** Set only after showing the person the score this replaces. */
  replace: z.boolean().optional(),
  /** Set only after showing the person the running scoreboard this ends. */
  endBoard: z.boolean().optional(),
});
export type ReportScoreInput = z.infer<typeof reportScoreSchema>;

// Actions a viewer gets on a challenge. Captains/owners act for their team.
export function availableChallengeActions(input: {
  status: ChallengeStatus;
  isPosterTeamMember: boolean;
  isCaptainOrOwner: boolean;
}): string[] {
  if (!input.isCaptainOrOwner) return [];
  if (input.status === 'open') {
    // Saying no to an open challenge is just not taking it: only the team that posted it can call it off.
    return input.isPosterTeamMember ? ['decline_challenge'] : ['accept_challenge', 'propose_time'];
  }
  if (input.status === 'reschedule_proposed') {
    return input.isPosterTeamMember ? ['accept_challenge', 'decline_challenge'] : [];
  }
  return [];
}

// --- Tournaments (Day 5 board, brief sections 6-7) ---
// Round robin only. Standings are calculated from finished fixtures, never
// stored by hand: played, won, drawn, lost, GF, GA, GD, points (3 W / 1 D).
export const COMPETITION_STATUSES = ['registration', 'live', 'finished', 'cancelled'] as const;
export const competitionStatusSchema = z.enum(COMPETITION_STATUSES);
export type CompetitionStatus = z.infer<typeof competitionStatusSchema>;

export const COMPETITION_STATUS_LABELS: Record<CompetitionStatus, string> = {
  registration: 'Open for teams',
  live: 'Live',
  finished: 'Finished',
  cancelled: 'Cancelled',
};

/** A price as players read it: Kwacha as "K150" (as on WaitApp), anything else as "USD 12.50". */
export function formatMoney(amount: number | string | null | undefined, currency?: string | null): string {
  const n = Number(amount ?? 0);
  const v = Number.isInteger(n) ? String(n) : n.toFixed(2);
  const c = (currency ?? 'ZMW').toUpperCase();
  return c === 'ZMW' ? `K${v}` : `${c} ${v}`;
}

/** The status as players should read it: a competition with its fixtures out but not yet started is not "Live". */
export function competitionStatusLabel(status: CompetitionStatus, startsOn?: string | null, now = new Date(), kind?: string): string {
  // People enter a race or a golf day themselves; "teams" would be wrong there.
  if (status === 'registration' && (kind === 'race' || kind === 'golf_day')) return 'Open for entries';
  if (status === 'live' && startsOn && startsOn.slice(0, 10) > now.toISOString().slice(0, 10)) return 'Fixtures out';
  return COMPETITION_STATUS_LABELS[status];
}

export const FIXTURE_STATUSES = ['scheduled', 'finished', 'postponed', 'disputed', 'cancelled'] as const;
export const fixtureStatusSchema = z.enum(FIXTURE_STATUSES);
export type FixtureStatus = z.infer<typeof fixtureStatusSchema>;

export const competitionSchema = z.object({
  id: z.string().uuid(),
  visibility: z.enum(['public', 'private']).catch('public').optional(),
  org_id: z.string().uuid().nullable().optional(),
  organiser_id: z.string().uuid(),
  sport_id: z.string().uuid(),
  name: z.string().min(1).max(80),
  kind: z.enum(['tournament', 'league', 'race', 'golf_day']),
  format: z.enum(['round_robin', 'double_round_robin', 'knockout', 'groups_knockout', 'double_elimination', 'second_chance', 'race', 'golf']),
  area: z.string().nullable().optional(),
  starts_on: z.string(),
  ends_on: z.string().nullable().optional(),
  max_entries: z.number().int().positive(),
  status: competitionStatusSchema,
  // Eligibility rules, read and checked by the API (seasons.ts, leagues.ts).
  rules: z.unknown().optional(),
  // One division of a league's season.
  league_id: z.string().uuid().nullable().optional(),
  league_season_id: z.string().uuid().nullable().optional(),
  division_name: z.string().nullable().optional(),
  division_rank: z.number().int().nullable().optional(),
  // Event details (Phase 3). Optional so rows read before the columns existed parse.
  category: z.enum(['community', 'competitive', 'charity', 'corporate', 'school', 'social']).default('community'),
  description: z.string().nullable().optional(),
  banner_url: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  location_lat: z.number().nullable().optional(),
  location_lng: z.number().nullable().optional(),
  venue_id: z.string().uuid().nullable().optional(),
  // The circle the event is published in (Phase 5), if any.
  circle_id: z.string().uuid().nullable().optional(),
  host_name: z.string().nullable().optional(),
  host_logo_url: z.string().nullable().optional(),
  host_contact: z.string().nullable().optional(),
  host_website: z.string().nullable().optional(),
  cause_name: z.string().nullable().optional(),
  cause_description: z.string().nullable().optional(),
  cause_url: z.string().nullable().optional(),
  fundraising_note: z.string().nullable().optional(),
  entry_fee_note: z.string().nullable().optional(),
  registration_closes_at: z.string().nullable().optional(),
  requires_approval: z.boolean().default(true),
  team_size_min: z.number().int().nullable().optional(),
  team_size_max: z.number().int().nullable().optional(),
  registration_questions: z.array(z.object({ label: z.string(), required: z.boolean().default(false) })).default([]),
  points_win: z.number().int().default(3),
  points_draw: z.number().int().default(1),
  points_loss: z.number().int().default(0),
  group_count: z.number().int().nullable().optional(),
  advance_per_group: z.number().int().nullable().optional(),
  seeding_method: z.enum(['random', 'rating', 'manual']).catch('random').default('random'),
  protected_seeds: z.number().int().default(0),
  third_place: z.boolean().default(false),
  second_chance_until: z.number().int().nullable().optional(),
  tiebreak_order: z.array(z.string()).nullable().optional(),
  ties: z.unknown().nullable().optional(),
  // How a match made of games is won (ties.ts), and points beyond win, draw and loss (competitions.ts).
  tie_rules: z.unknown().nullable().optional(),
  points_extra: z.unknown().nullable().optional(),
});
export type Competition = z.infer<typeof competitionSchema>;

export const competitionEntrySchema = z.object({
  competition_id: z.string().uuid(),
  team_id: z.string().uuid(),
  // 'registered' is the pre-Phase 3 value and means approved.
  status: z.enum(['pending', 'approved', 'rejected', 'withdrawn', 'registered']).transform((v) => (v === 'registered' ? 'approved' : v)),
  group_label: z.string().nullable().optional(),
  seed: z.number().int().nullable().optional(),
});
export type CompetitionEntry = z.infer<typeof competitionEntrySchema>;

export const fixtureSchema = z.object({
  id: z.string().uuid(),
  competition_id: z.string().uuid(),
  // Knockout slots wait for winners: null until the earlier round is played.
  home_team_id: z.string().uuid().nullable(),
  away_team_id: z.string().uuid().nullable(),
  starts_at: z.string().nullable().optional(),
  venue_id: z.string().uuid().nullable().optional(),
  venue_name: z.string().nullable().optional(),
  home_score: z.number().int().nonnegative().nullable().optional(),
  away_score: z.number().int().nonnegative().nullable().optional(),
  status: fixtureStatusSchema,
  stage: z.enum(['league', 'group', 'knockout']).default('league'),
  round: z.number().int().nullable().optional(),
  leg: z.number().int().nullable().optional(),
  group_label: z.string().nullable().optional(),
  bracket_slot: z.number().int().nullable().optional(),
  winner_team_id: z.string().uuid().nullable().optional(),
  reported_by: z.string().uuid().nullable().optional(),
  reported_side: z.enum(['home', 'away']).nullable().optional(),
  reported_home: z.number().int().nullable().optional(),
  reported_away: z.number().int().nullable().optional(),
  reported_winner: z.string().uuid().nullable().optional(),
  // The draw plan (event-day tools): match number, bracket, label and where winner and loser go.
  match_no: z.number().int().nullable().optional(),
  bracket: z.enum(['main', 'losers', 'final', 'third']).nullable().optional(),
  round_label: z.string().nullable().optional(),
  winner_to: z.object({ matchNo: z.number().int(), side: z.enum(['a', 'b']) }).nullable().optional(),
  loser_to: z.object({ matchNo: z.number().int(), side: z.enum(['a', 'b']) }).nullable().optional(),
  court_id: z.string().uuid().nullable().optional(),
  called_at: z.string().nullable().optional(),
  started_at: z.string().nullable().optional(),
  // How the result came about, when it wasn't simply played.
  result_kind: z.enum(['played', 'walkover', 'abandoned', 'awarded']).catch('played').optional(),
  result_note: z.string().nullable().optional(),
  // A new date one captain has asked the other for.
  move_request: moveRequestSchema.nullable().catch(null).optional(),
});
export type Fixture = z.infer<typeof fixtureSchema>;

export const announcementSchema = z.object({
  id: z.string().uuid(),
  competition_id: z.string().uuid(),
  match_id: z.string().uuid().nullable().optional(),
  author_id: z.string().uuid(),
  type: z.string().min(1).max(40),
  text: z.string().min(1).max(500),
});
export type Announcement = z.infer<typeof announcementSchema>;

export const createCompetitionSchema = z.object({
  name: z.string().trim().min(1, 'Tournament name is required').max(80),
  sportId: z.string().uuid(),
  area: z.string().trim().min(1, 'Area is required').max(80),
  startsOn: z.string().min(4, 'Start date is required').max(20),
  endsOn: z.string().max(20).optional(),
  maxEntries: z.number().int().min(2, 'Needs at least 2 teams').max(16),
});
export type CreateCompetitionInput = z.infer<typeof createCompetitionSchema>;

export const competitionIdSchema = z.object({ competitionId: z.string().uuid() });
export type CompetitionIdInput = z.infer<typeof competitionIdSchema>;

export const registerEntrySchema = z.object({
  competitionId: z.string().uuid(),
  teamId: z.string().uuid(),
});
export type RegisterEntryInput = z.infer<typeof registerEntrySchema>;

export const fixtureIdSchema = z.object({ fixtureId: z.string().uuid() });
export type FixtureIdInput = z.infer<typeof fixtureIdSchema>;

export const postResultSchema = z.object({
  fixtureId: z.string().uuid(),
  homeScore: z.number().int().min(0).max(999),
  awayScore: z.number().int().min(0).max(999),
});
export type PostResultInput = z.infer<typeof postResultSchema>;

export const postAnnouncementSchema = z.object({
  competitionId: z.string().uuid(),
  // Updates are short; a match report (type 'report') can run longer.
  text: z.string().trim().min(1, 'Announcement text is required').max(1500),
  type: z.string().trim().min(1).max(40).default('update'),
});
export type PostAnnouncementInput = z.infer<typeof postAnnouncementSchema>;

export interface StandingRow {
  teamId: string;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  goalsFor: number;
  goalsAgainst: number;
  goalDifference: number;
  points: number;
}

// Sorted by points, then GD, then GF, then teamId so order is stable.
export function computeStandings(
  teamIds: string[],
  fixtures: Pick<Fixture, 'home_team_id' | 'away_team_id' | 'home_score' | 'away_score' | 'status'>[],
): StandingRow[] {
  const rows = new Map<string, StandingRow>();
  for (const teamId of teamIds) {
    rows.set(teamId, {
      teamId,
      played: 0,
      won: 0,
      drawn: 0,
      lost: 0,
      goalsFor: 0,
      goalsAgainst: 0,
      goalDifference: 0,
      points: 0,
    });
  }
  for (const f of fixtures) {
    if (f.status !== 'finished' || f.home_score == null || f.away_score == null) continue;
    if (!f.home_team_id || !f.away_team_id) continue;
    const home = rows.get(f.home_team_id);
    const away = rows.get(f.away_team_id);
    if (!home || !away) continue;
    home.played += 1;
    away.played += 1;
    home.goalsFor += f.home_score;
    home.goalsAgainst += f.away_score;
    away.goalsFor += f.away_score;
    away.goalsAgainst += f.home_score;
    if (f.home_score > f.away_score) {
      home.won += 1;
      away.lost += 1;
      home.points += 3;
    } else if (f.home_score < f.away_score) {
      away.won += 1;
      home.lost += 1;
      away.points += 3;
    } else {
      home.drawn += 1;
      away.drawn += 1;
      home.points += 1;
      away.points += 1;
    }
    home.goalDifference = home.goalsFor - home.goalsAgainst;
    away.goalDifference = away.goalsFor - away.goalsAgainst;
  }
  return [...rows.values()].sort(
    (a, b) =>
      b.points - a.points ||
      b.goalDifference - a.goalDifference ||
      b.goalsFor - a.goalsFor ||
      a.teamId.localeCompare(b.teamId),
  );
}

// Unordered unique pairings for a single round robin; a null is the bye
// slot for odd-sized entry lists.
export function roundRobinPairings(teamIds: string[]): [string, string][] {
  const teams: (string | null)[] = [...teamIds];
  if (teams.length % 2 === 1) teams.push(null);
  const rounds = teams.length - 1;
  const pairings: [string, string][] = [];
  let current = [...teams];
  for (let round = 0; round < rounds; round += 1) {
    for (let i = 0; i < current.length / 2; i += 1) {
      const home = current[i] ?? null;
      const away = current[current.length - 1 - i] ?? null;
      if (home && away) pairings.push([home, away]);
    }
    current = [current[0] as string, current[current.length - 1] as string, ...current.slice(1, -1)];
  }
  return pairings;
}

// --- Circles: interest groups with prerequisites. Events can sit in a
// circle so subscribers hear about them. Empty prerequisite lists = open. ---
export const circleSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(80),
  sport_id: z.string().uuid().nullable().optional(),
  also_sport_ids: z.array(z.string()).optional(),
  area: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  age_bands: z.array(z.string()).default([]),
  genders: z.array(z.string()).default([]),
  levels: z.array(levelSchema).default([]),
  photo_url: z.string().url().nullable().optional(),
  cover_url: z.string().url().nullable().optional(),
  created_by: z.string().uuid(),
  archived_at: z.string().nullable().optional(),
  whatsapp_url: z.string().nullable().optional(),
  privacy: z.enum(['public', 'private', 'invite_only']).default('public').optional(),
  rules: z.array(z.string()).default([]).optional(),
  welcome: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
});
export type Circle = z.infer<typeof circleSchema>;

/** Who can join: anyone (public), by request (private), or only with an invite or invite link (invite_only). */
export const CIRCLE_PRIVACY = ['public', 'private', 'invite_only'] as const;
export type CirclePrivacy = (typeof CIRCLE_PRIVACY)[number];
export const CIRCLE_PRIVACY_LABEL: Record<CirclePrivacy, string> = {
  public: 'Public: anyone can join',
  private: 'Private: people ask, admins let them in',
  invite_only: 'Invite only: by invite or invite link',
};
/**
 * A circle's focus. The sport says what it is about; the focus says what kind of community it is. Deliberately not
 * sports (Running) or team kinds (Workplace, Neighbourhood): those belong to the circle's sport and to teams.
 */
export const CIRCLE_CATEGORIES = ['Social games', 'Training', 'Competitive', 'Beginners welcome'] as const;
/** Rules a creator can tap to add. */
export const SUGGESTED_CIRCLE_RULES = [
  'Be respectful on and off the pitch.',
  'Show up when you say you will, or drop out early.',
  'No hate speech, harassment or bullying.',
  'Keep posts about the sport and the circle.',
  'No selling or spam.',
  'Pay your share of pitch costs on time.',
] as const;

const circleRulesSchema = z.array(z.string().trim().min(1).max(200)).max(10);
const circleWelcomeSchema = z.string().trim().max(500);
const circleCategorySchema = z.enum(CIRCLE_CATEGORIES);

export const createCircleSchema = z.object({
  name: z.string().trim().min(1, 'Circle name is required').max(80),
  /** The main sport: how people find the circles they can join. */
  sportId: z.string({ message: 'Pick the sport' }).uuid('Pick the sport'),
  /** Other sports the circle also does. */
  alsoSportIds: z.array(z.string().uuid()).max(10).optional(),
  area: z.string().trim().min(1, 'Area is required').max(80),
  description: z.string().trim().max(500).optional(),
  ageBands: z.array(z.string().trim().min(1).max(20)).max(5).default([]),
  genders: z.array(z.string().trim().min(1).max(40)).max(6).default([]),
  levels: z.array(levelSchema).max(3).default([]),
  photoUrl: z.string().url().max(2000).nullable().optional(),
  coverUrl: z.string().url().max(2000).nullable().optional(),
  privacy: z.enum(CIRCLE_PRIVACY).default('public'),
  rules: circleRulesSchema.default([]),
  welcome: circleWelcomeSchema.optional(),
  category: circleCategorySchema.optional(),
});
export type CreateCircleInput = z.infer<typeof createCircleSchema>;

export const updateCircleSchema = z.object({
  circleId: z.string().uuid(),
  name: z.string().trim().min(1).max(80).optional(),
  sportId: z.string().uuid().optional(),
  alsoSportIds: z.array(z.string().uuid()).max(10).optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  area: z.string().trim().max(80).optional(),
  photoUrl: z.string().url().max(2000).nullable().optional(),
  coverUrl: z.string().url().max(2000).nullable().optional(),
  /** The circle's WhatsApp community or group link, where its conversation happens. Members only see it. */
  whatsappUrl: z
    .string()
    .trim()
    .regex(/^https:\/\/(chat\.whatsapp\.com|wa\.me|whatsapp\.com\/channel)\//, 'Paste the WhatsApp invite link (https://chat.whatsapp.com/...)')
    .max(300)
    .nullable()
    .optional(),
  privacy: z.enum(CIRCLE_PRIVACY).optional(),
  rules: circleRulesSchema.optional(),
  welcome: circleWelcomeSchema.nullable().optional(),
  category: circleCategorySchema.nullable().optional(),
});
export type UpdateCircleInput = z.infer<typeof updateCircleSchema>;

export const circleIdSchema = z.object({ circleId: z.string().uuid() });
export type CircleIdInput = z.infer<typeof circleIdSchema>;
/** Joining: `ageConfirmed` = they confirmed they are in the circle's age range (asked only when it has one). */
export const joinCircleSchema = circleIdSchema.extend({ ageConfirmed: z.boolean().optional() });

// Returns null when eligible, else the plain reason for the join refusal.
export function circleEligibility(input: {
  birthYear: number | null | undefined;
  gender: string | null | undefined;
  ageBands: string[];
  genders: string[];
  ageConfirmed?: boolean;
}): string | null {
  if (input.ageBands.length > 0) {
    // No date of birth is asked: people confirm the range. A birth year already on the profile still counts.
    const band = ageBand(input.birthYear);
    if (band && !input.ageBands.includes(band)) return `This circle is for ${input.ageBands.join(', ')}.`;
    if (!band && !input.ageConfirmed) return `This circle is for ${input.ageBands.join(', ')}. Confirm you are in that age range to join.`;
  }
  if (input.genders.length > 0) {
    if (!input.gender) return 'Add your gender to join this circle.';
    // Self-described free text vs circle wording: treat common variants as
    // the same group (woman/women/female, man/men/male).
    const norm = (g: string) => {
      const v = g.trim().toLowerCase();
      if (v === 'woman' || v === 'women' || v === 'female') return 'women';
      if (v === 'man' || v === 'men' || v === 'male') return 'men';
      return v;
    };
    const wanted = input.genders.map(norm);
    if (!wanted.includes(norm(input.gender))) {
      return `This circle is for ${input.genders.join(', ')}.`;
    }
  }
  return null;
}

// A venue hosts only what its courts support: its declared sports list is
// the capability, matched loosely (case-insensitive) everywhere.
export function venueSupportsSport(venueSports: string[], sportName: string): boolean {
  const wanted = sportName.trim().toLowerCase();
  return venueSports.some((s) => s.trim().toLowerCase() === wanted);
}

// Calendar export (user decision: ICS + Google link first, no OAuth sync).
// Pure helpers so web, API and MCP produce identical output.
export function buildIcs(input: {
  id: string;
  title: string;
  startsAt: string;
  location?: string | null;
  description?: string | null;
}): string {
  const dt = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const end = new Date(new Date(input.startsAt).getTime() + 2 * 3600 * 1000);
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Chabuka//Game//EN',
    'BEGIN:VEVENT',
    `UID:${input.id}@chabuka`,
    `DTSTAMP:${dt(new Date().toISOString())}`,
    `DTSTART:${dt(input.startsAt)}`,
    `DTEND:${dt(end.toISOString())}`,
    `SUMMARY:${esc(input.title)}`,
    input.location ? `LOCATION:${esc(input.location)}` : '',
    input.description ? `DESCRIPTION:${esc(input.description)}` : '',
    'END:VEVENT',
    'END:VCALENDAR',
  ]
    .filter(Boolean)
    .join('\r\n');
}

// One shared event-location format so every calendar surface (ICS,
// Google link, MCP) carries a map-usable place: name, area, coordinates.
export function formatEventLocation(input: {
  name?: string | null;
  area?: string | null;
  lat?: number | null;
  lng?: number | null;
}): string | null {
  const parts: string[] = [];
  if (input.name?.trim()) parts.push(input.name.trim());
  if (input.area?.trim() && input.area.trim() !== input.name?.trim()) parts.push(input.area.trim());
  if (typeof input.lat === 'number' && typeof input.lng === 'number') {
    parts.push(`${input.lat.toFixed(5)}, ${input.lng.toFixed(5)}`);
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

export function googleCalendarUrl(input: {
  title: string;
  startsAt: string;
  location?: string | null;
  details?: string | null;
}): string {
  const dt = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const end = new Date(new Date(input.startsAt).getTime() + 2 * 3600 * 1000);
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: input.title,
    dates: `${dt(input.startsAt)}/${dt(end.toISOString())}`,
    ...(input.location ? { location: input.location } : {}),
    ...(input.details ? { details: input.details } : {}),
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

// Action names. The API contract returns the new state plus the
// actions now available, e.g. { state: 'joined', actions: ['withdraw'] },
// and the web renders its buttons straight from that list.
export const ACTION_NAMES = [
  'create_match',
  'join_match',
  'withdraw_match',
  'create_team',
  'post_challenge',
  'accept_challenge',
  'decline_challenge',
  'propose_time',
  'create_venue',
  'create_venue_slot',
  'update_venue',
  'update_venue_slot',
  'delete_venue_slot',
  'claim_venue',
  'request_booking',
  'respond_booking',
  'cancel_booking',
  'check_in_ticket',
  'create_competition',
  'register_entry',
  'close_registration',
  'post_result',
  'report_score',
  'update_match',
  'update_competition',
  'upsert_sponsor',
  'remove_sponsor',
  'register_team',
  'review_entry',
  'withdraw_entry',
  'generate_fixtures',
  'start_knockout',
  'preview_draw',
  'set_seeds',
  'schedule_fixture',
  'report_result',
  'confirm_result',
  'withdraw_result',
  'cancel_competition',
  'create_series',
  'end_series',
  'skip_occurrence',
  'join_series',
  'leave_series',
  'upsert_space',
  'delete_space',
  'set_hours',
  'add_closure',
  'remove_closure',
  'walk_in_booking',
  'hold_bookings',
  'request_space',
  'respond_space_booking',
  'cancel_space_booking',
  'check_in_space_booking',
  'add_venue_staff',
  'remove_venue_staff',
  'create_race',
  'update_race_settings',
  'upsert_distance',
  'remove_distance',
  'save_route',
  'delete_route',
  'update_race',
  'open_race_entries',
  'snap_route',
  'publish_race',
  'unpublish_race',
  'set_race_map_centre',
  'enter_race',
  'cancel_race_entry',
  'move_race_entry',
  'check_in_runner',
  'self_start_race',
  'save_broadcast',
  'create_score_link',
  'revoke_score_link',
  'split_mark',
  'void_split',
  'start_gun',
  'finish_mark',
  'void_mark',
  'resolve_mark',
  'import_results',
  'set_result',
  'publish_results',
  'appoint_race_official',
  'post_to_circle',
  'edit_circle_post',
  'delete_circle_post',
  'pin_circle_post',
  'react',
  'vote_poll',
  'set_circle_notify',
  'mark_circle_read',
  'add_circle_admin',
  'remove_circle_admin',
  'remove_circle_member',
  'transfer_circle_ownership',
  'publish_to_circle',
  'apply_creator',
  'review_creator',
  'update_creator_profile',
  'save_creator_post',
  'delete_creator_post',
  'follow',
  'unfollow',
  'set_visibility',
  'set_my_week',
  'notify_free_players',
  'create_poll',
  'answer_poll',
  'post_announcement',
  'follow_competition',
  'create_circle',
  'join_circle',
  'leave_circle',
  'update_circle',
  'update_profile',
  'set_sports',
  'update_team',
  'delete_team',
  'remove_member',
  'set_role',
  'set_availability',
  'add_place',
  'remove_place',
  'set_game_types',
  'set_position',
  'add_discipline',
  'create_invite_link',
  'revoke_invite_link',
  'claim_invite_link',
  'report_user',
  'report_team',
  'block_user',
  'unblock_user',
  // Share links (invites.ts) and golf actions Gaffer can take.
  'share_link',
  'invite_to_match',
  'group_invite_link',
  'revoke_team_links',
  'add_entry_team',
  'captain_links',
  'enter_golf_day',
  'log_round',
] as const;
export const actionNameSchema = z.enum(ACTION_NAMES);
export type ActionName = z.infer<typeof actionNameSchema>;

// --- Onboarding wizard (Amendment 3): one shared profile, every step
// skippable. Game types filter and rank suggestions; they never hide a
// directly searched game. Availability and exact free days stay private. ---
export const GAME_TYPES = [
  'corporate',
  'charitable',
  'awareness',
  'neighbourhood',
  'skill_based',
  'reunion',
  'routine',
] as const;
export const gameTypeSchema = z.enum(GAME_TYPES);
export type GameType = z.infer<typeof gameTypeSchema>;

export const TIME_BANDS = ['morning', 'afternoon', 'evening'] as const;
export const timeBandSchema = z.enum(TIME_BANDS);
export type TimeBand = z.infer<typeof timeBandSchema>;

export const WEEK_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

// Weekly availability grid (Amendment 3): day + time band. Game suggestions
// use it to filter and rank; a directly searched game is never hidden.
export function timeBandForHour(hour: number): TimeBand {
  if (hour < 5) return 'evening';
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

export function matchSlot(d: Date): { day: number; timeBand: TimeBand } {
  return { day: d.getDay(), timeBand: timeBandForHour(d.getHours()) };
}

export function slotKey(day: number, timeBand: TimeBand): string {
  return `${day}-${timeBand}`;
}

// For-you rank: own sport counts most, then a free slot, then home area.
export function forYouScore(input: { sportMatch: boolean; slotMatch: boolean; areaMatch: boolean }): number {
  return (input.sportMatch ? 2 : 0) + (input.slotMatch ? 2 : 0) + (input.areaMatch ? 1 : 0);
}

// What the onboarding chat has saved so far. The server computes it from the
// database after every turn so the page can show a checklist and enable
// "Go to Home" the moment the essentials are in.
export interface OnboardingProgress {
  name: boolean;
  area: boolean;
  sports: boolean;
  age: boolean;
  travel: boolean;
  availability: boolean;
  gameTypes: boolean;
  essentialsComplete: boolean;
}

export const updateProfileSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  area: z.string().trim().min(1).max(80).optional(),
  city: z.string().trim().max(80).nullable().optional(),
  birthYear: z.number().int().min(1900).max(2100).nullable().optional(),
  gender: z.string().trim().max(40).nullable().optional(),
  photoUrl: z.string().url().max(2000).nullable().optional(),
  coverUrl: z.string().url().max(2000).nullable().optional(),
  travelKm: z.number().int().min(1).max(200).nullable().optional(),
  countryCode: z.string().trim().regex(/^[A-Za-z]{2}$/).transform((c) => c.toUpperCase()).optional(),
  timeZone: z.string().trim().max(60).optional(),
  termsAcceptedAt: z.iso.datetime({ offset: true }).optional(),
});
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

// Chat-led setup: Gaffer collects sports conversationally and writes
// them with one level, same as the wizard's sports step.
export const setSportsSchema = z.object({
  sportIds: z.array(z.string().uuid()).min(1).max(12),
  level: levelSchema,
});
export type SetSportsInput = z.infer<typeof setSportsSchema>;

export const setAvailabilitySchema = z.object({
  slots: z
    .array(z.object({ day: z.number().int().min(0).max(6), timeBand: timeBandSchema }))
    .max(21),
});
export type SetAvailabilityInput = z.infer<typeof setAvailabilitySchema>;

export const addPlaceSchema = z.object({
  label: z.string().trim().min(1).max(80),
  area: z.string().trim().max(80).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  venueId: z.string().uuid().optional(),
});
export type AddPlaceInput = z.infer<typeof addPlaceSchema>;

export const setGameTypesSchema = z.object({
  gameTypes: z.array(gameTypeSchema).max(GAME_TYPES.length),
});
export type SetGameTypesInput = z.infer<typeof setGameTypesSchema>;

export const setPositionSchema = z.object({
  teamId: z.string().uuid(),
  position: z.string().trim().min(1).max(40),
  userId: z.string().uuid().optional(),
});
export type SetPositionInput = z.infer<typeof setPositionSchema>;

// Team management (Amendment 4, section 1): owners manage the team, captains
// and owners run matches and invites. Description lives behind migration
// 20261102000003 (nullable column, safe default).
export const updateTeamSchema = z.object({
  teamId: z.string().uuid(),
  name: teamName.optional(),
  area: z.string().trim().max(80).nullable().optional(),
  city: z.string().trim().max(80).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  logoUrl: pictureUrl.nullable().optional(),
  coverUrl: pictureUrl.nullable().optional(),
  sportId: z.string().uuid().optional(),
});
export type UpdateTeamInput = z.infer<typeof updateTeamSchema>;

export const teamIdSchema = z.object({
  teamId: z.string().uuid(),
});
export type TeamIdInput = z.infer<typeof teamIdSchema>;

export const removeMemberSchema = z.object({
  teamId: z.string().uuid(),
  userId: z.string().uuid(),
});
export type RemoveMemberInput = z.infer<typeof removeMemberSchema>;

export const setRoleSchema = z.object({
  teamId: z.string().uuid(),
  userId: z.string().uuid(),
  role: teamRoleSchema,
});
export type SetRoleInput = z.infer<typeof setRoleSchema>;

// Open-ended disciplines (Amendment 4, section 3): anyone can add one;
// names are normalised so "Hiking" and "hikes" share one row.
export function normaliseDisciplineName(name: string): string {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
  const stem = cleaned
    .split(' ')
    .map((w) =>
      w
        .replace(/(ies)$/, 'y')
        .replace(/(ing|ers|es|s)$/, '')
        .replace(/([^aeiou])\1$/, '$1'),
    )
    .join(' ');
  return stem.length > 0 ? stem : cleaned;
}

export const addDisciplineSchema = z.object({
  name: z.string().trim().min(1).max(80),
});
export type AddDisciplineInput = z.infer<typeof addDisciplineSchema>;

// Platform invite links (Amendment 4, section 2): invite someone onto
// Chabuka itself, optionally into a team. Revocable, expirable.
export const createInviteLinkSchema = z.object({
  teamId: z.string().uuid().optional(),
  expiresInHours: z.number().int().min(1).max(24 * 30).optional(),
});
export type CreateInviteLinkInput = z.infer<typeof createInviteLinkSchema>;

export const inviteCodeSchema = z.object({
  code: z.string().trim().min(4).max(64),
});
export type InviteCodeInput = z.infer<typeof inviteCodeSchema>;

/** A reusable invite link for one team, club (optionally into one of its teams) or competition. Exactly one target. */
export const groupLinkSchema = z
  .object({
    teamId: z.string().uuid().optional(),
    orgId: z.string().uuid().optional(),
    orgTeamId: z.string().uuid().optional(),
    competitionId: z.string().uuid().optional(),
  })
  .refine((v) => (v.teamId ? 1 : 0) + (v.orgId ? 1 : 0) + (v.competitionId ? 1 : 0) === 1, { message: 'Pick one team, club or competition.' })
  .refine((v) => !v.orgTeamId || !!v.orgId, { message: 'A club team link needs the club.' });
export type GroupLinkInput = z.infer<typeof groupLinkSchema>;

/** An organiser adds a team to their competition themselves; its captain takes it over later through a link. */
export const addEntryTeamSchema = z.object({
  competitionId: z.string().uuid(),
  name: z.string().trim().min(2, 'Name the team.').max(80),
  area: z.string().trim().max(80).optional(),
});
export type AddEntryTeamInput = z.infer<typeof addEntryTeamSchema>;

/** A reusable share link: for one game (matchId), or the player's personal "join Chabuka" link (no matchId). */
export const shareLinkSchema = z.object({
  matchId: z.string().uuid().optional(),
});
export type ShareLinkInput = z.infer<typeof shareLinkSchema>;

/** Nudge one of the player's circles or teams about a game they are in (exactly one of circleId / teamId). */
export const inviteToMatchSchema = z
  .object({
    matchId: z.string().uuid(),
    circleId: z.string().uuid().optional(),
    teamId: z.string().uuid().optional(),
  })
  .refine((v) => (v.circleId ? 1 : 0) + (v.teamId ? 1 : 0) === 1, { message: 'Pick one circle or one team to invite.' });
export type InviteToMatchInput = z.infer<typeof inviteToMatchSchema>;

/** What a share link shows before anyone signs in (GET /api/public/invite/:code). */
export interface InvitePreview {
  code: string;
  valid: boolean;
  /** Why it can't be used: revoked, expired, used, or not_found. */
  reason?: 'revoked' | 'expired' | 'used' | 'not_found';
  kind: 'platform' | 'team' | 'match' | 'circle' | 'club' | 'competition';
  inviter: { firstName: string; avatarUrl: string | null } | null;
  /** The sport the link is about (game, circle, team, club team or competition), so setup can pre-pick it. */
  sportId?: string | null;
  /** The area the link is about, so setup can suggest it. */
  area?: string | null;
  team?: {
    id: string;
    name: string;
    sport?: string | null;
    kitColour?: string | null;
    logoUrl?: string | null;
    members?: number;
    captain?: string | null;
    /** A hand-over link: the organiser added this team to a competition and the person becomes its captain. */
    captainClaim?: boolean;
    competition?: { id: string; name: string } | null;
  } | null;
  club?: {
    id: string;
    name: string;
    kind: string;
    area: string | null;
    logoUrl: string | null;
    /** Not yet checked by Chabuka. */
    pending: boolean;
    team: { id: string; name: string } | null;
  } | null;
  competition?: {
    id: string;
    name: string;
    sport: string | null;
    kind: string;
    startsOn: string | null;
    endsOn: string | null;
    area: string | null;
    entryFee: number | null;
    feeCurrency: string | null;
    spotsLeft: number;
    maxEntries: number;
  } | null;
  circle?: { id: string; name: string; description: string | null; sport: string | null; area: string | null; photoUrl: string | null; members: number; upcomingGames: number } | null;
  game?: {
    id: string;
    title: string;
    sport: string | null;
    startsAt: string;
    area: string | null;
    venueName: string | null;
    format: string | null;
    level: string | null;
    joined: number;
    capacity: number | null;
    status: string;
  } | null;
}

// Safety basics (Amendment 4, section 4): one-tap report and block.
export const reportUserSchema = z.object({
  userId: z.string().uuid(),
  reason: z.string().trim().min(1).max(500),
});
export type ReportUserInput = z.infer<typeof reportUserSchema>;

export const reportTeamSchema = z.object({
  teamId: z.string().uuid(),
  reason: z.string().trim().min(1).max(500),
});
export type ReportTeamInput = z.infer<typeof reportTeamSchema>;

export const blockUserSchema = z.object({
  userId: z.string().uuid(),
});
export type BlockUserInput = z.infer<typeof blockUserSchema>;

export const CTA_LABELS: Record<string, string> = {
  join: 'Join',
  withdraw: 'Withdraw',
  directions: 'Directions',
  accept_challenge: 'Accept',
  decline_challenge: 'Decline',
  propose_time: 'Propose another time',
  request_booking: 'Book free',
  confirm_booking: 'Confirm',
  decline_booking: 'Decline',
  cancel_booking: 'Cancel booking',
  check_in_ticket: 'Check in',
  create_competition: 'Create tournament',
  register_entry: 'Enter team',
  close_registration: 'Start tournament',
  post_result: 'Post result',
  post_announcement: 'Announce',
  follow_competition: 'Follow',
};

export const actionResultSchema = z.object({
  state: z.string(),
  actions: z.array(z.string()),
  joinedCount: z.number().int().nonnegative(),
  capacity: z.number().int().positive().nullable(),
});
export type ActionResult = z.infer<typeof actionResultSchema>;

// Available actions for a match, given the viewer's relationship to it.
// The API returns this on every action; Day 2 covers join/withdraw only.
// Team-vs-team games never offer join: the server only seats sides through
// challenges, so the card must not offer a button the API rejects (409).
export function availableActions(input: {
  status: MatchStatus;
  kind: MatchKind;
  isOrganiser: boolean;
  isParticipant: boolean;
  joinedCount: number;
  capacity: number | null;
}): string[] {
  if (input.status !== 'open' && input.status !== 'full') return [];
  const isFull = input.capacity != null && input.joinedCount >= input.capacity;
  if (input.isParticipant) return ['withdraw', 'directions'];
  if (input.isOrganiser) return ['directions'];
  if (input.kind !== 'players') return [];
  if (!isFull) return ['join'];
  return [];
}

// Match Found moment: a join fills the last open seat. The caller passes the
// count it saw before joining and the count the server returned after.
export function didFillMatch(before: number, after: number, capacity: number | null): boolean {
  return capacity != null && before < capacity && after >= capacity;
}

// --- Speaking Gaffer's reactions ---------------------------------------------
// A reply may open with a short human reaction ("Hmm,", "Ohhh,", "Wow,",
// "Haha,"). Browser voices read those flat, so the reaction is spoken as its
// own short utterance with its own pitch, speed and a small pause, then the
// rest of the reply follows. The text on screen is never changed.
export interface SpeechSegment {
  text: string;
  pitch: number;
  rate: number;
  pauseAfterMs: number;
}

const REACTIONS: { pattern: RegExp; speak: (match: string) => string; pitch: number; rate: number; pauseAfterMs: number }[] = [
  { pattern: /^(h+m+)\b/i, speak: () => 'Hmm', pitch: 0.85, rate: 0.7, pauseAfterMs: 380 },
  { pattern: /^(o+h+)\b/i, speak: () => 'Ohhh', pitch: 1.3, rate: 0.75, pauseAfterMs: 220 },
  { pattern: /^(a+h+)\b/i, speak: () => 'Ahh', pitch: 1.25, rate: 0.8, pauseAfterMs: 200 },
  { pattern: /^(w+o+w+)\b/i, speak: () => 'Wow', pitch: 1.35, rate: 0.95, pauseAfterMs: 180 },
  { pattern: /^(w+o+a+h+|w+h+o+a+)\b/i, speak: () => 'Whoa', pitch: 1.35, rate: 0.95, pauseAfterMs: 180 },
  { pattern: /^((?:ha){2,}h?|(?:ha ){1,}ha)\b/i, speak: () => 'Ha ha ha', pitch: 1.3, rate: 1.15, pauseAfterMs: 180 },
];

/** Splits a reply into a leading reaction (if any) and the rest. */
export function speechSegments(reply: string, base: { pitch: number; rate: number }): SpeechSegment[] {
  const text = reply.trim();
  if (!text) return [];
  for (const r of REACTIONS) {
    const m = r.pattern.exec(text);
    if (!m) continue;
    const rest = text.slice(m[0].length).replace(/^[\s,.!?…\-—]+/, '').trim();
    const out: SpeechSegment[] = [
      { text: r.speak(m[0]), pitch: r.pitch, rate: r.rate, pauseAfterMs: rest ? r.pauseAfterMs : 0 },
    ];
    if (rest) out.push({ text: rest, pitch: base.pitch, rate: base.rate, pauseAfterMs: 0 });
    return out;
  }
  return [{ text, pitch: base.pitch, rate: base.rate, pauseAfterMs: 0 }];
}

// --- Streaming speech: cut a growing reply into sentences ----------------------
// While Gaffer's reply streams in, each finished sentence can be spoken at once
// instead of waiting for the whole reply. A sentence is finished when
// punctuation is followed by whitespace (so "3.5" and "e.g.x" do not split), or
// at a line break. Whatever is left over is still being written.
export function splitSentences(buffer: string): { complete: string[]; rest: string } {
  const complete: string[] = [];
  const boundary = /([.!?\u2026]+["')\]]*)(\s+)|(\n+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = boundary.exec(buffer)) !== null) {
    const end = m.index + (m[1]?.length ?? 0);
    const sentence = buffer.slice(last, end).trim();
    if (sentence) complete.push(sentence);
    last = m.index + m[0].length;
  }
  return { complete, rest: buffer.slice(last) };
}

// --- Knowing when the player has finished speaking ---------------------------------
// A fixed pause (the old 1.4 seconds) is wrong both ways: too slow after "competitive",
// too quick after "and then...". The browser's live transcript tells us which one we
// are in, so the silence we wait for is chosen from what was just said.
export const ENDPOINT_MS = { complete: 600, answer: 800, unknown: 1200, trailing: 2000 } as const;

const TRAILING_WORDS = new Set([
  'and', 'but', 'so', 'because', 'cause', 'or', 'then', 'um', 'uh', 'umm', 'er', 'erm', 'like', 'well',
  'the', 'a', 'an', 'to', 'of', 'with', 'for', 'in', 'on', 'at', 'my', 'is', 'are', 'was', 'if', 'that',
  'which', 'who', 'when', 'as', 'also', 'plus', 'about', 'from', 'by', 'i', 'its', 'im', 'ill', 'maybe',
]);

/** How long a silence to wait for before treating the player's turn as finished. */
export function endpointDelay(liveTranscript: string): number {
  const text = liveTranscript.trim();
  // No live transcript (browser without speech recognition): a middle-of-the-road pause.
  if (!text) return ENDPOINT_MS.unknown;
  // Trailing off: a comma, dash or ellipsis, or a word that cannot end a thought.
  if (/[,\u2026\-\u2014]$/.test(text)) return ENDPOINT_MS.trailing;
  const words = text.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
  const last = (words[words.length - 1] ?? '').replace(/'/g, '');
  if (TRAILING_WORDS.has(last)) return ENDPOINT_MS.trailing;
  if (/[.?!]$/.test(text)) return ENDPOINT_MS.complete;
  // A short answer ("competitive", "Kabulonga") or a full statement ending on a real word.
  return ENDPOINT_MS.answer;
}

// --- Ending the conversation -------------------------------------------------------
// "hard": clearly goodbye ("bye", "see you later"): end at once, no need to ask the model.
// "soft": "that's all" and friends: let Gaffer answer in context, then close the session.
// The whole utterance has to be the ender, so "I gotta go play football" does not count.
export type ConversationEnder = 'hard' | 'soft' | null;

const FILLERS = '(?:ok|okay|alright|right|cool|great|thanks|thank you|cheers|well|so|yeah|yes|no|nah|nope|cool|alrighty)';
const POLITE = '(?:thanks|thank you|cheers|mate|man|please|gaffer|now|then)';
const HARD = '(?:bye+|goodbye|good bye|see (?:you|ya)(?: later| soon| tomorrow| around)?|talk (?:to you )?(?:later|soon)|catch (?:you|ya) later|ttyl|gotta go|got to go|have to go|hang up|end (?:the )?(?:call|chat|conversation)|stop listening|speak soon|later gaffer)';
const SOFT = '(?:thats all|thats it|thats everything|im good|im done|im all set|im finished|were done|were good|were all set|nothing else|nothing more|all good|no thats all|no thats it)';
const HARD_RE = new RegExp(`^(?:${FILLERS} )*${HARD}(?: (?:${HARD}|${POLITE}))*$`);
const SOFT_RE = new RegExp(`^(?:${FILLERS} )*${SOFT}(?: (?:${SOFT}|${POLITE}))*$`);

export function classifyEnder(utterance: string): ConversationEnder {
  const text = utterance
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || text.split(' ').length > 9) return null;
  if (HARD_RE.test(text)) return 'hard';
  if (SOFT_RE.test(text)) return 'soft';
  return null;
}

export * from './scoreboard.js';
export * from './teamAdmin.js';
export * from './competitions.js';
export * from './standings.js';
export * from './leagues.js';
export * from './streams.js';
export * from './ties.js';
export * from './venueSpaces.js';
export * from './venueHolds.js';
export * from './races.js';
export * from './broadcast.js';
export * from './social.js';
export * from './errorScrub.js';
export * from './records.js';
export * from './golf.js';
export * from './pool.js';
export * from './poolRankings.js';
export * from './display.js';
export * from './courts.js';
export * from './draw.js';
export * from './notificationText.js';
export * from './lifecycle.js';
export * from './sheets.js';
export * from './activities.js';
export * from './places.js';
export * from './fees.js';
export * from './plans.js';

/** What people call getting together for this sport: a run is not a "game". */
export function activityNoun(sport: string | null | undefined): 'run' | 'walk' | 'hike' | 'ride' | 'swim' | 'session' | 'game' {
  const n = (sport ?? '').toLowerCase();
  if (/run|marathon/.test(n)) return 'run';
  if (/walk/.test(n)) return 'walk';
  if (/hik|trail/.test(n)) return 'hike';
  if (/cycl|bike|ride/.test(n)) return 'ride';
  if (/swim/.test(n)) return 'swim';
  if (/athlet|yoga|fitness|gym/.test(n)) return 'session';
  return 'game';
}

/** Sides, line-ups and a score: true for a game, false for a run, walk, hike, ride, swim or gym session. */
export function hasSides(sport: string | null | undefined): boolean {
  return activityNoun(sport) === 'game';
}

/**
 * The WaitApp activity kind a ticketed outing starts as, or null for sport that is not an outing (a match, a gym session).
 * An outing's buyers are asked for what WaitApp requires of that kind; the organiser may pick the other one.
 */
export function outingType(sport: string | null | undefined): 'outdoor_adventure' | 'wellness' | null {
  const noun = activityNoun(sport);
  if (noun === 'hike' || noun === 'ride') return 'outdoor_adventure';
  if (noun === 'run' || noun === 'walk' || noun === 'swim') return 'wellness';
  return null;
}

/** "4/10 in · 6 spots left", or just "4 going" where there is no limit. */
export function turnout(joined: number, capacity: number | null): { count: string; left: string | null } {
  if (capacity == null) return { count: `${joined} going`, left: null };
  const left = Math.max(0, capacity - joined);
  return { count: `${joined}/${capacity} in`, left: left > 0 ? `${left} spot${left === 1 ? '' : 's'} left` : 'full' };
}

/** The Terms and Privacy pages people accept. Change it when either changes in a way they should agree to again. */
export const POLICY_VERSION = '2027-01';

/** The parent consent notice and form. Recorded with each consent. */
export const CONSENT_NOTICE_VERSION = '2027-01';
