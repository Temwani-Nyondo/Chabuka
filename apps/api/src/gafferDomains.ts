import type OpenAI from 'openai';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ActionError } from './actions.js';
import * as billing from './billing.js';
import * as guardians from './guardians.js';
import * as orgs from './orgs.js';
import * as pool from './pool.js';
import * as seasons from './seasons.js';

// Gaffer's grouped tools (the hybrid plan): one tool per area, each taking { action, fields }. Today's single-purpose
// tools stay as they are; these add families, schools and clubs, seasons, pool and running tournaments. Every action
// calls the same code as the app, as the signed-in person, so it can never do more than they can. Reads run straight
// away; anything that changes something needs the person's yes first (confirmed: true after they agreed).
//
// Kept out on purpose: money games (stakes), payouts and anything that moves money. Pay links are fine: they only open
// WaitApp's checkout, where the person pays themselves.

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
      create: { fields: '{kind school|club|academy|association, name, area?}', run: (c, f) => orgs.createOrg(c.svc, c.userId, f) },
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
  pool: {
    description: 'Pool, snooker and billiards: the person\'s rating and challenges, rankings, tournaments, frame results.',
    actions: {
      me: { read: true, fields: '{}', run: (c) => pool.myPool(c.svc, c.userId) },
      rankings: { read: true, fields: '{}', run: (c) => pool.poolLeaderboard(c.svc) },
      view: { read: true, fields: '{competitionId}', run: (c, f) => pool.poolView(c.svc, c.userId, str(f, 'competitionId')) },
      create_tournament: {
        fields: '{name, area, location?, settings: {game 8-ball|9-ball|10-ball|blackball|snooker|billiards, play singles|doubles, format knockout|round_robin|groups_knockout, raceTo, startsAt ISO with +02:00, entryFee?, prizes?, fieldLimit?, adultsOnly?}}',
        run: (c, f) => pool.createPoolEvent(c.svc, c.userId, f),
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
  tournaments: {
    description: 'Running team tournaments and leagues: create one, edit it, entries, fixtures, the knockout. Team entry fees.',
    actions: {
      create: {
        fields: '{name, sportId, kind tournament|league, format round_robin|double_round_robin|knockout|groups_knockout, area, startsOn YYYY-MM-DD, maxEntries, groupCount? (groups_knockout), endsOn?, location?, description?}',
        run: (c, f) => c.execute('create_competition', f),
      },
      edit: { fields: '{competitionId, ...fields to change}', run: (c, f) => c.execute('update_competition', f) },
      enter_team: { fields: '{competitionId, teamId, contactName, contactPhone, squadSize?, answers?: []}', run: (c, f) => c.execute('register_team', { answers: [], ...f }) },
      review_entry: { fields: '{competitionId, teamId, decision approve|reject, note?}', run: (c, f) => c.execute('review_entry', f) },
      close_registration: { fields: '{competitionId}', run: (c, f) => c.execute('close_registration', f) },
      generate_fixtures: { fields: '{competitionId}', run: (c, f) => c.execute('generate_fixtures', f) },
      start_knockout: { fields: '{competitionId}', run: (c, f) => c.execute('start_knockout', f) },
      schedule_fixture: { fields: '{fixtureId, startsAt ISO with +02:00, venueName?}', run: (c, f) => c.execute('schedule_fixture', f) },
      cancel: { fields: '{competitionId}', run: (c, f) => c.execute('cancel_competition', f) },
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
