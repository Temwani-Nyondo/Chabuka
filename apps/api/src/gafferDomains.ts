import type OpenAI from 'openai';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ACTIVITY_TYPES, BETWEEN } from '@chabuka/shared';
import { ActionError } from './actions.js';
import * as billing from './billing.js';
import * as guardians from './guardians.js';
import * as orgs from './orgs.js';
import * as pool from './pool.js';
import * as poolRankings from './poolRankings.js';
import { refusePast } from './pastDates.js';
import * as seasons from './seasons.js';
import * as donations from './donations.js';
import * as activities from './activities.js';
import * as eventVenue from './eventVenue.js';
import * as leagues from './leagues.js';
import * as orgGroups from './orgGroups.js';
import * as impact from './impact.js';
import * as publicEvents from './publicEvents.js';
import * as spectators from './spectators.js';
import * as sponsorship from './sponsorship.js';
import * as circleTools from './circles.js';
import * as invites from './invites.js';
import * as social from './social.js';

// Gaffer's grouped tools (the hybrid plan): one tool per area, each taking { action, fields }. Today's single-purpose
// tools stay as they are; these add families, schools and clubs, seasons, pool and running tournaments. Every action
// calls the same code as the app, as the signed-in person, so it can never do more than they can. Reads run straight
// away; anything that changes something needs the person's yes first (confirmed: true after they agreed).
//
// Kept out on purpose: money games (stakes), payouts and anything that moves money. Pay links are fine: they only open
// WaitApp's checkout, where the person pays themselves. Opening ticket sales, donations or sponsor packages only puts
// them on sale on WaitApp; people still pay there themselves.

type Fields = Record<string, unknown>;
export type DomainCtx = {
  svc: SupabaseClient;
  userId: string;
  /** Runs one of the app's actions as the signed-in person (runAction with their own client). */
  execute: (name: string, body: unknown) => Promise<unknown>;
  runAs: (db: SupabaseClient, actingId: string, name: string, body: unknown) => Promise<unknown>;
};
type Action = { read?: boolean; fields: string; run: (ctx: DomainCtx, f: Fields) => Promise<unknown> };
type Domain = { description: string; actions: Record<string, Action> };

const str = (f: Fields, k: string): string => {
  const v = f[k];
  if (typeof v !== 'string' || !v.trim()) throw new ActionError(400, `${k} is required.`);
  return v.trim();
};

export const DOMAINS: Record<string, Domain> = {
  family: {
    description: "A parent or guardian's children: their week, teams, entries, passes and privacy. Children under 16 have no login.",
    actions: {
      list: { read: true, fields: '{}', run: (c) => guardians.listChildren(c.svc, c.userId) },
      child_week: { read: true, fields: '{childId}', run: (c, f) => guardians.childDashboardFor(c.svc, c.userId, str(f, 'childId')) },
      add_child: { fields: '{name, birthDate YYYY-MM-DD, sex male|female, relationship?}', run: (c, f) => guardians.addChild(c.svc, c.userId, f) },
      update_child: { fields: '{childId, name?, birthDate?, sex?, consentPublicName?, consentPhotos?, consentPublicResults?}', run: (c, f) => guardians.updateChild(c.svc, c.userId, f) },
      make_pass: { fields: "{childId, kind device|calendar, pin? 4 digits, canSetAvailability?}", run: (c, f) => guardians.createPass(c.svc, c.userId, f) },
      invite_guardian: { fields: '{childId}', run: (c, f) => guardians.inviteGuardian(c.svc, c.userId, f) },
      act_for_child: {
        fields: '{childId, name: one of claim_invite_link|set_sports|set_availability|set_position|answer_poll|enter_race|cancel_race_entry|enter_golf_day|register_entry|withdraw_entry|withdraw_match|follow_competition, body: that action\'s fields}',
        run: (c, f) => guardians.actForChild(c.svc, c.userId, str(f, 'childId'), str(f, 'name'), f['body'] ?? {}, c.runAs),
      },
    },
  },
  school: {
    description: 'Schools, clubs and academies the person helps run: roster, parent links, teams, squads and staff.',
    actions: {
      my_orgs: { read: true, fields: '{}', run: (c) => orgs.myOrgs(c.svc, c.userId) },
      view: { read: true, fields: '{orgId}', run: (c, f) => orgs.orgView(c.svc, c.userId, str(f, 'orgId')) },
      create: { fields: '{kind school|club|academy|association|ngo|corporate|faith|community, name, area?}', run: (c, f) => orgs.createOrg(c.svc, c.userId, f) },
      invite_staff: { fields: '{orgId, role director|coach|admin}', run: (c, f) => orgs.inviteStaff(c.svc, c.userId, f) },
      create_team: { fields: '{orgId, name, sportId, categoryLabel?}', run: (c, f) => orgs.createOrgTeam(c.svc, c.userId, f) },
      set_squad: { fields: '{teamId, add?: playerIds[], remove?: playerIds[]}', run: (c, f) => orgs.setSquad(c.svc, c.userId, f) },
      new_parent_link: { fields: '{orgId, playerId}', run: (c, f) => orgs.renewClaim(c.svc, c.userId, f) },
    },
  },
  season: {
    description: "Associations' seasons: zones, schools taking part, competitions with the organiser's own rules, qualifiers, season fees.",
    actions: {
      list: { read: true, fields: '{}', run: (c) => seasons.listSeasons(c.svc) },
      view: { read: true, fields: '{seasonId}', run: (c, f) => seasons.seasonView(c.svc, c.userId, str(f, 'seasonId')) },
      eligibility: { read: true, fields: '{competitionId, teamId}', run: (c, f) => seasons.eligibilityReport(c.svc, c.userId, f) },
      pay_link: { read: true, fields: '{seasonId, orgId}', run: (c, f) => billing.seasonPayLink(c.svc, c.userId, f) },
      team_pay_link: { read: true, fields: '{competitionId, teamId}', run: (c, f) => billing.teamPayLink(c.svc, c.userId, f) },
      create: { fields: '{orgId, name, startsOn?, endsOn?, requiresApproval?, registrationFee?, periods?: [{name}], zones?: [{name, parent?, levelLabel?}]}', run: (c, f) => seasons.createSeason(c.svc, c.userId, f) },
      register: { fields: '{seasonId, orgId, zoneId?}', run: (c, f) => seasons.registerForSeason(c.svc, c.userId, f) },
      decide: { fields: '{seasonId, orgId, decision approve|reject, zoneId?}', run: (c, f) => seasons.decideMember(c.svc, c.userId, f) },
      create_competition: {
        fields: '{seasonId, periodId?, zoneId?, levelLabel?, rules?, competition: {name, sportId, kind tournament|league, format round_robin|double_round_robin|knockout, area, startsOn, maxEntries}}',
        run: (c, f) => seasons.createSeasonCompetition(c.svc, c.userId, f),
      },
      set_rules: { fields: '{competitionId, rules?: {bornOnOrAfter?, bornOnOrBefore?, sex?, seasonMembersOnly?, sameZone?, maxTeamsPerPlayer?, minSquad?, maxSquad?, squadLockAt?}, progression?: {toCompetitionId, mode top_n|manual, topN?}}', run: (c, f) => seasons.setCompetitionRules(c.svc, c.userId, f) },
      move_qualifiers: { fields: '{competitionId, teamIds?}', run: (c, f) => seasons.progressQualifiers(c.svc, c.userId, f) },
      open_payments: { fields: '{seasonId}', run: (c, f) => billing.openSeasonPayments(c.svc, c.userId, f) },
    },
  },
  league: {
    description:
      "Leagues that carry on season after season: tables, fixtures, teams, points changes. Each division of a season is a competition (competitionId). Look at mine or find to get ids. Before adding teams use match_teams, so an existing team is not copied. Pages: /leagues/<leagueId>.",
    actions: {
      mine: { read: true, fields: '{}', run: (c) => leagues.myLeagues(c.svc, c.userId) },
      find: { read: true, fields: '{search?, sportId?}', run: (c, f) => leagues.browseLeagues(c.svc, c.userId, f) },
      view: { read: true, fields: '{leagueId, seasonId?}: tables, fixtures, teams, past champions', run: (c, f) => leagues.leagueView(c.svc, c.userId, str(f, 'leagueId'), typeof f['seasonId'] === 'string' ? f['seasonId'] : null) },
      all_time: { read: true, fields: '{leagueId}', run: (c, f) => leagues.allTimeTable(c.svc, c.userId, str(f, 'leagueId')) },
      organiser_view: { read: true, fields: '{leagueId, seasonId?}: what needs the organiser (scores to confirm, games without a date, unclaimed teams)', run: (c, f) => leagues.leagueDesk(c.svc, c.userId, str(f, 'leagueId'), typeof f['seasonId'] === 'string' ? f['seasonId'] : null) },
      match_teams: { read: true, fields: '{sportId, names: string[]}', run: (c, f) => leagues.matchTeams(c.svc, c.userId, f) },
      create: { fields: '{name, sportId, area?, description?, orgId?, visibility? public|private, season: {label, startsOn YYYY-MM-DD, endsOn?}, legs? 1|2, pointsWin?, pointsDraw?, pointsLoss?, divisions: [{name? (needed if more than one), teams: [{name, teamId?}]}]}', run: (c, f) => leagues.createLeague(c.svc, c.userId, f) },
      update: { fields: '{leagueId, name?, area?, description?, visibility?}', run: (c, f) => leagues.updateLeague(c.svc, c.userId, f) },
      add_team: { fields: '{competitionId, name, teamId?, makeFixtures? true|false}', run: (c, f) => leagues.addLeagueTeam(c.svc, c.userId, f) },
      make_fixtures: { fields: '{competitionId}: the games not yet arranged', run: (c, f) => leagues.fillFixtures(c.svc, c.userId, f) },
      add_games: { fields: '{competitionId, games: [{homeTeamId, awayTeamId, homeScore?, awayScore?, startsAt? ISO with offset, round?}]}: fixtures, or results already played', run: (c, f) => leagues.addGames(c.svc, c.userId, f) },
      remove_team: { fields: '{competitionId, teamId, mode void (cancel its results)|walkover, walkoverScore?}', run: (c, f) => leagues.leaveLeague(c.svc, c.userId, f) },
      adjust_points: { fields: '{competitionId, teamId, points (+ or -), reason}', run: (c, f) => leagues.adjustPoints(c.svc, c.userId, f) },
      award_result: { fields: '{fixtureId, kind walkover|abandoned|awarded, homeScore, awayScore, note?}', run: (c, f) => leagues.awardResult(c.svc, c.userId, f) },
    },
  },
  school_groups: {
    description: "A school or organisation's houses, grades and classes, and its home view. Head counts only; never ask for or record pupils' names here.",
    actions: {
      home: { read: true, fields: '{orgId}', run: (c, f) => orgGroups.orgHome(c.svc, c.userId, str(f, 'orgId')) },
      view: { read: true, fields: '{orgId}', run: (c, f) => orgGroups.groupsView(c.svc, c.userId, str(f, 'orgId')) },
      set_sports: { fields: '{orgId, sportIds: []} (replaces the list)', run: (c, f) => orgGroups.setOrgSports(c.svc, c.userId, f) },
      create_grouping: { fields: '{orgId, name, kind houses|grades|classes|other, groups: [{name, headCount?, colour? #rrggbb}]}', run: (c, f) => orgGroups.createGroupSet(c.svc, c.userId, f) },
      save_group: { fields: '{orgId, setId, groupId? (omit to add), name, headCount?, colour?}', run: (c, f) => orgGroups.saveGroup(c.svc, c.userId, f) },
    },
  },
  activities: {
    description: "School activities with a points table: inter-house days, athletics or swimming days, inter-school tournaments, term leagues, shared-house cups. Placed events are scored by house or school, with bib or lane numbers only, never pupils' names. Page: /seasons/<seasonId>.",
    actions: {
      list: { read: true, fields: '{orgId}', run: (c, f) => activities.orgActivities(c.svc, c.userId, str(f, 'orgId')) },
      view: { read: true, fields: '{seasonId}: events, units (with unitId), and the School, House and Shared-house tables, which are never added together', run: (c, f) => activities.activityView(c.svc, c.userId, str(f, 'seasonId')) },
      create: { fields: `{orgId, type ${ACTIVITY_TYPES.join('|')}, between ${BETWEEN.join('|')}, name, date YYYY-MM-DD, setId? (the grouping)}`, run: (c, f) => activities.createActivity(c.svc, c.userId, f) },
      publish: { fields: '{seasonId, publish true, isPublic?}', run: (c, f) => activities.updateActivity(c.svc, c.userId, f) },
      add_event: { fields: '{seasonId, name, relay?, bornFrom? year, bornTo? year, sex? male|female|mixed}', run: (c, f) => activities.addEvent(c.svc, c.userId, f) },
      record_places: { fields: '{eventId, places: [{place, unitId, bib? digits}]} (replaces the places for that event)', run: (c, f) => activities.recordPlaces(c.svc, c.userId, f) },
    },
  },
  pool: {
    description: 'Pool, snooker and billiards: the person\'s rating and challenges, rankings, tournaments, frame results.',
    actions: {
      me: { read: true, fields: '{}', run: (c) => pool.myPool(c.svc, c.userId) },
      rankings: { read: true, fields: '{game? 8-ball|9-ball|10-ball|blackball|snooker|billiards, town?}', run: (c, f) => poolRankings.poolLeaderboard(c.svc, c.userId, { ...(typeof f['game'] === 'string' ? { game: f['game'] } : {}), ...(typeof f['town'] === 'string' ? { town: f['town'] } : {}) }) },
      view: { read: true, fields: '{competitionId}', run: (c, f) => pool.poolView(c.svc, c.userId, str(f, 'competitionId')) },
      create_tournament: {
        fields: '{name, area, location?, settings: {game 8-ball|9-ball|10-ball|blackball|snooker|billiards, play singles|doubles, format knockout|double_elimination|second_chance|round_robin|groups_knockout, raceTo, startsAt ISO with offset, entryFee?, prizes?, fieldLimit?, adultsOnly?}}',
        run: (c, f) => {
          refusePast((f as { settings?: { startsAt?: unknown } }).settings?.startsAt, 'a pool tournament');
          return pool.createPoolEvent(c.svc, c.userId, f);
        },
      },
      enter: { fields: '{competitionId, playerName, partnerName? (doubles)}', run: (c, f) => pool.enterPool(c.svc, c.userId, f) },
      draw: { fields: '{competitionId}', run: (c, f) => pool.drawPool(c.svc, c.userId, f) },
      report_frames: { fields: '{matchId, framesA, framesB}', run: (c, f) => pool.reportFrames(c.svc, c.userId, f) },
      confirm_result: { fields: '{matchId}', run: (c, f) => pool.confirmFrames(c.svc, c.userId, f) },
      dispute_result: { fields: '{matchId}', run: (c, f) => pool.disputeFrames(c.svc, c.userId, f) },
      challenge: { fields: '{opponentId, game?, raceTo?, startsAt?}', run: (c, f) => pool.challengePlayer(c.svc, c.userId, f) },
      answer_challenge: { fields: '{matchId, accept true|false}', run: (c, f) => pool.respondChallenge(c.svc, c.userId, f) },
    },
  },
  circles: {
    description: "The person's circles (sport communities): the invite link to share on WhatsApp, members, results, bringing their team in, and posting a game into a circle. Circle page: /circles/<circleId>.",
    actions: {
      view: { read: true, fields: '{circleId}: members, teams, upcoming games, results', run: (c, f) => social.getCircle(c.svc, c.userId, str(f, 'circleId')) },
      my_circles: { read: true, fields: '{}', run: (c) => circleTools.myCirclesForSharing(c.svc, c.userId) },
      invite_link: { read: true, fields: '{circleId}: the link and a ready WhatsApp message', run: (c, f) => invites.circleInviteLink(c.svc, c.userId, f) },
      join_as_team: { fields: '{circleId, teamId}', run: (c, f) => circleTools.joinCircleAsTeam(c.svc, c.userId, f) },
      publish_game: { fields: '{matchId, circleId}', run: (c, f) => circleTools.publishGameToCircle(c.svc, c.userId, f) },
    },
  },
  cause_events: {
    description:
      "An organisation's event for a cause: public page, spectator tickets, donations (verified charities only), sponsor packages, booking the venue for the event, impact numbers, the impact report and match write-ups. Links: public page /e/<competitionId>, impact report /e/<competitionId>/report, poster /e/<competitionId>/poster, organisation page /o/<orgId>.",
    actions: {
      impact: { read: true, fields: '{competitionId}', run: (c, f) => impact.eventImpact(c.svc, str(f, 'competitionId'), c.userId) },
      fundraising: { read: true, fields: '{competitionId}', run: (c, f) => donations.fundraisingSummary(c.svc, str(f, 'competitionId')) },
      sponsorship: { read: true, fields: '{competitionId}', run: (c, f) => sponsorship.sponsorshipView(c.svc, c.userId, str(f, 'competitionId')) },
      ticket_sales: { read: true, fields: '{competitionId}', run: (c, f) => spectators.spectatorSummary(c.svc, str(f, 'competitionId')) },
      org_page: { read: true, fields: '{orgId}', run: (c, f) => publicEvents.getPublicOrg(c.svc, str(f, 'orgId')) },
      draft_match_report: { read: true, fields: '{fixtureId}: a draft only; post it with tournaments.post_update after the person approves the text', run: (c, f) => impact.draftMatchReport(c.svc, c.userId, f) },
      set_visibility: { fields: '{competitionId, visibility public|private}', run: (c, f) => c.execute('update_competition', { competitionId: str(f, 'competitionId'), visibility: f['visibility'] }) },
      open_spectator_tickets: { fields: '{competitionId, tiers: [{name, price (0 = free)}] up to 4}', run: (c, f) => spectators.openSpectatorTickets(c.svc, c.userId, f) },
      open_donations: { fields: '{competitionId, goal?, min?, suggested?: number[] up to 4}', run: (c, f) => donations.openDonations(c.svc, c.userId, f) },
      sponsor_package: { fields: '{competitionId, tier title|gold|partner|supporter, name, price, benefits?, slots?}', run: (c, f) => sponsorship.savePackage(c.svc, c.userId, f) },
      open_sponsor_sales: { fields: '{competitionId}', run: (c, f) => sponsorship.openSponsorSales(c.svc, c.userId, f) },
      set_impact_numbers: { fields: '{competitionId, metrics: [{label, value}] up to 8 (replaces the list)}', run: (c, f) => impact.setImpactMetrics(c.svc, c.userId, f) },
      book_venue: { fields: '{competitionId, venueId, spaceIds[], dates YYYY-MM-DD[] up to 5, startTime HH:MM, hours, name?, phone? (linked venues)}', run: (c, f) => eventVenue.bookEventVenue(c.svc, c.userId, f) },
    },
  },
  tournaments: {
    description: 'Running team tournaments and leagues: create one, edit it, entries, fixtures, the knockout. Team entry fees.',
    actions: {
      create: {
        fields: '{name, sportId, kind tournament|league, format round_robin|double_round_robin|knockout|groups_knockout|double_elimination|second_chance (losers get one more life), seedingMethod? random|rating|manual, thirdPlace? boolean, area, startsOn YYYY-MM-DD, maxEntries, groupCount? (groups_knockout), endsOn?, location?, description?, category? community|competitive|charity|corporate|school|social, causeName?, causeDescription?, orgId? (host it as one of my organisations)}',
        run: (c, f) => c.execute('create_competition', f),
      },
      edit: { fields: '{competitionId, ...fields to change}', run: (c, f) => c.execute('update_competition', f) },
      enter_team: { fields: '{competitionId, teamId, contactName, contactPhone, squadSize?, answers?: []}', run: (c, f) => c.execute('register_team', { answers: [], ...f }) },
      review_entry: { fields: '{competitionId, teamId, decision approve|reject, note?}', run: (c, f) => c.execute('review_entry', f) },
      close_registration: { fields: '{competitionId}', run: (c, f) => c.execute('close_registration', f) },
      generate_fixtures: { fields: '{competitionId}', run: (c, f) => c.execute('generate_fixtures', f) },
      start_knockout: { fields: '{competitionId}', run: (c, f) => c.execute('start_knockout', f) },
      schedule_fixture: { fields: '{fixtureId, startsAt ISO with offset, venueName?}', run: (c, f) => c.execute('schedule_fixture', f) },
      cancel: { fields: '{competitionId}', run: (c, f) => c.execute('cancel_competition', f) },
      post_update: { fields: "{competitionId, text, type update|report}", run: (c, f) => c.execute('post_announcement', { type: 'update', ...f }) },
      set_team_fee: { fields: '{competitionId, fee}', run: (c, f) => billing.setTeamEntryFee(c.svc, c.userId, f) },
      open_team_payments: { fields: '{competitionId}', run: (c, f) => billing.openTeamEntryPayments(c.svc, c.userId, f) },
    },
  },
};

export const DOMAIN_NAMES = new Set(Object.keys(DOMAINS));

/** The tool definitions the model sees: one per area, the action list with each action's fields in the description. */
export const DOMAIN_TOOL_DEFS: OpenAI.Chat.ChatCompletionTool[] = Object.entries(DOMAINS).map(([name, d]) => ({
  type: 'function',
  function: {
    name,
    description: `${d.description} Actions (fields): ${Object.entries(d.actions)
      .map(([a, x]) => `${a} ${x.fields}${x.read ? ' [read]' : ''}`)
      .join('; ')}. Anything not marked [read] needs the person's yes first: then call again with confirmed: true.`,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: Object.keys(d.actions) },
        fields: { type: 'object', description: "The action's fields, as listed.", additionalProperties: true },
        confirmed: { type: 'boolean', description: "true only after the person's latest message plainly agreed." },
      },
      required: ['action'],
    },
  },
}));

export function domainAction(tool: string, action: unknown): { action: string; spec: Action } {
  const d = DOMAINS[tool];
  if (!d) throw new ActionError(404, 'Unknown tool.');
  if (typeof action !== 'string' || !d.actions[action]) throw new ActionError(400, `Pick one of: ${Object.keys(d.actions).join(', ')}.`);
  return { action, spec: d.actions[action]! };
}
