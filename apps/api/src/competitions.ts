import { BOARD_EARLY_MS } from '@chabuka/shared';
import { isMinor, onlyThoseWhoFit, refuseUnlessCrowd } from './guardians.js';
import { dayIn } from '@chabuka/shared';
import { placeOf } from './place.js';
import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  competitionSchema,
  fixtureSchema,
  groupDraw,
  isDrawFormat,
  leagueRounds,
  leagueTable,
  pointsRuleOf,
  nextSeriesDates,
  qualifiersToSeeds,
  seedEntries,
} from '@chabuka/shared';
import type {
  DrawFormat,
  LeagueRole,
  TableAdjustment,
  AddEntryTeamInput,
  Competition,
  CreateCompetitionV2Input,
  CreateSeriesInput,
  Fixture,
  RegisterTeamInput,
  ReportResultInput,
  ScheduleFixtureInput,
  SponsorInput,
  UpdateCompetitionInput,
} from '@chabuka/shared';
import { ActionError, notifyUsers, updateMatch } from './actions.js';
import { closeSales, salesOf } from './sales.js';
import { changeFixture, closeMatchesOf, recordFixture, reopenFixture } from './fixtures.js';
import { boardInUse, moveGame, takePlace } from './games.js';
import { DbError, StaleError, applyChange, change, commit, follows, versionOf } from './lifecycle.js';
import { notes } from './notes.js';
import type { Write } from './lifecycle.js';
import { checkCompetitionRules } from './seasons.js';
import { planRows } from './drawStore.js';
import type { DrawConfig } from './drawStore.js';
import { feesFrom, requireCanEnter } from './fees.js';
import { fixPlaces, requireCanRun } from './plans.js';
import { personCannotRun } from '@chabuka/shared';

// Competitions v2 and recurring game series. Every function takes the service
// client and does its own permission checks first, like teamAdmin.ts.

type Role = 'owner' | 'captain' | 'player';

// --- Loading -----------------------------------------------------------------------

export async function loadCompetitionV2(service: SupabaseClient, id: string): Promise<Competition> {
  const { data } = await service.from('competitions').select('*').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Competition not found.');
  return competitionSchema.parse(data);
}

export async function loadFixtureV2(service: SupabaseClient, id: string): Promise<Fixture> {
  const { data } = await service.from('fixtures').select('*').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Fixture not found.');
  return fixtureSchema.parse(data);
}

export async function fixturesOf(service: SupabaseClient, competitionId: string): Promise<Fixture[]> {
  const { data } = await service.from('fixtures').select('*').eq('competition_id', competitionId);
  return ((data ?? []) as unknown[]).map((r) => fixtureSchema.parse(r));
}

interface EntryRow {
  competition_id: string;
  team_id: string;
  status: string;
  group_label: string | null;
  seed: number | null;
  created_at?: string;
}

export async function entriesOf(service: SupabaseClient, competitionId: string): Promise<EntryRow[]> {
  const { data } = await service.from('competition_entries').select('*').eq('competition_id', competitionId);
  return ((data ?? []) as EntryRow[]).map((e) => ({ ...e, status: e.status === 'registered' ? 'approved' : e.status }));
}

async function roleIn(service: SupabaseClient, teamId: string, userId: string): Promise<Role | null> {
  const { data } = await service.from('team_members').select('role').eq('team_id', teamId).eq('user_id', userId).maybeSingle();
  return ((data as { role: Role } | null)?.role ?? null) as Role | null;
}

const isLeader = (r: Role | null) => r === 'owner' || r === 'captain';

export async function leadersOf(service: SupabaseClient, teamIds: string[]): Promise<string[]> {
  if (teamIds.length === 0) return [];
  const { data } = await service.from('team_members').select('user_id,role').in('team_id', teamIds);
  return [...new Set(((data ?? []) as { user_id: string; role: Role }[]).filter((m) => isLeader(m.role)).map((m) => m.user_id))];
}

export async function membersOfTeams(service: SupabaseClient, teamIds: string[]): Promise<string[]> {
  if (teamIds.length === 0) return [];
  const { data } = await service.from('team_members').select('user_id').in('team_id', teamIds);
  return [...new Set(((data ?? []) as { user_id: string }[]).map((m) => m.user_id))];
}

/** This person's role in the league a competition belongs to, if any. */
export async function leagueRole(service: SupabaseClient, leagueId: string | null | undefined, userId: string): Promise<LeagueRole | null> {
  if (!leagueId) return null;
  const { data } = await service.from('league_admins').select('role').eq('league_id', leagueId).eq('user_id', userId).maybeSingle();
  return ((data as { role?: LeagueRole } | null)?.role ?? null) as LeagueRole | null;
}

/** Points given or taken, and totals carried over from before Chabuka, for one competition's table. */
export async function adjustmentsOf(service: SupabaseClient, competitionId: string): Promise<TableAdjustment[]> {
  const { data } = await service.from('table_adjustments').select('*').eq('competition_id', competitionId);
  return (data ?? []) as TableAdjustment[];
}

/**
 * Who runs an event: the person who created it, the organisers of the league it is a division of, and, for an event
 * hosted by an organisation, that organisation's directors and admins.
 */
export async function isEventAdmin(service: SupabaseClient, c: { organiser_id: string; org_id?: string | null; league_id?: string | null }, userId: string): Promise<boolean> {
  if (c.organiser_id === userId) return true;
  if ((await leagueRole(service, c.league_id, userId)) === 'organiser') return true;
  if (!c.org_id) return false;
  const { data } = await service.from('org_staff').select('role').eq('org_id', c.org_id).eq('user_id', userId).maybeSingle();
  const role = (data as { role?: string } | null)?.role;
  return role === 'director' || role === 'admin';
}

/** Everyone to tell when an event needs its organiser: who made it, and the league's organisers. */
export async function organisersOf(service: SupabaseClient, c: { organiser_id: string; org_id?: string | null; league_id?: string | null }): Promise<string[]> {
  if (!c.league_id) {
    if (!c.org_id) return [c.organiser_id];
    const { data } = await service.from('org_staff').select('user_id,role').eq('org_id', c.org_id).in('role', ['director', 'admin']);
    return [...new Set([c.organiser_id, ...((data ?? []) as { user_id: string }[]).map((r) => r.user_id)])];
  }
  const { data } = await service.from('league_admins').select('user_id').eq('league_id', c.league_id).eq('role', 'organiser');
  const ids = ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
  return ids.length ? ids : [c.organiser_id];
}

export async function requireOrganiser(service: SupabaseClient, c: Competition, userId: string): Promise<void> {
  if (!(await isEventAdmin(service, c, userId))) throw new ActionError(403, 'Only the organiser can do that.');
}

/** A fair random number in [0, 1) from the crypto source, for the draw. */
function fairRandom(): number {
  return crypto.randomInt(1_000_000_000) / 1_000_000_000;
}

/** Draw settings columns from create or update input (only the ones given). */
function drawColumns(input: { seedingMethod?: string; protectedSeeds?: number; thirdPlace?: boolean; secondChanceUntil?: number | null }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (input.seedingMethod !== undefined) out['seeding_method'] = input.seedingMethod;
  if (input.protectedSeeds !== undefined) out['protected_seeds'] = input.protectedSeeds;
  if (input.thirdPlace !== undefined) out['third_place'] = input.thirdPlace;
  if (input.secondChanceUntil !== undefined) out['second_chance_until'] = input.secondChanceUntil;
  return out;
}

/** The seed list for a competition, best first, by the organiser's seeding method. */
export async function seedTeams(service: SupabaseClient, c: Competition, entries: { team_id: string; seed?: number | null }[]): Promise<string[]> {
  const ids = entries.map((e) => e.team_id);
  const needRatings = ids.length > 0 && (c.seeding_method === 'rating' || (c.seeding_method !== 'manual' && (c.protected_seeds ?? 0) > 0));
  const { data } = needRatings ? await service.from('team_ratings').select('team_id,rating').eq('sport_id', c.sport_id).in('team_id', ids) : { data: [] };
  const ratings = new Map(((data ?? []) as { team_id: string; rating: number }[]).map((r) => [r.team_id, r.rating]));
  const manual = [...entries].filter((e) => e.seed != null).sort((a, b) => (a.seed ?? 0) - (b.seed ?? 0)).map((e) => e.team_id);
  return seedEntries(ids, c.seeding_method ?? 'random', { ratings, manual, protectedSeeds: c.protected_seeds ?? 0, random: fairRandom });
}

function drawConfigOf(c: Competition, format: DrawFormat): DrawConfig {
  return { format, thirdPlace: c.third_place ?? false, untilLast: c.second_chance_until ?? null };
}

// --- Create and edit -------------------------------------------------------------------

export function detailColumns(input: Partial<UpdateCompetitionInput>): Record<string, unknown> {
  const map: [keyof UpdateCompetitionInput, string][] = [
    ['description', 'description'],
    ['bannerUrl', 'banner_url'],
    ['location', 'location'],
    ['locationLat', 'location_lat'],
    ['locationLng', 'location_lng'],
    ['venueId', 'venue_id'],
    ['hostName', 'host_name'],
    ['hostLogoUrl', 'host_logo_url'],
    ['hostContact', 'host_contact'],
    ['hostWebsite', 'host_website'],
    ['causeName', 'cause_name'],
    ['causeDescription', 'cause_description'],
    ['causeUrl', 'cause_url'],
    ['fundraisingNote', 'fundraising_note'],
    ['entryFeeNote', 'entry_fee_note'],
    ['registrationClosesAt', 'registration_closes_at'],
    ['requiresApproval', 'requires_approval'],
    ['teamSizeMin', 'team_size_min'],
    ['teamSizeMax', 'team_size_max'],
    ['registrationQuestions', 'registration_questions'],
  ];
  const out: Record<string, unknown> = {};
  for (const [k, col] of map) {
    const v = input[k];
    if (v === undefined) continue;
    out[col] = typeof v === 'string' && v.trim() === '' ? null : v;
  }
  return out;
}

/** Dates are YYYY-MM-DD, so they compare as text. */
function refuseBackwards(startsOn?: string | null, endsOn?: string | null): void {
  if (startsOn && endsOn && endsOn < startsOn) throw new ActionError(400, 'It ends before it starts. Check the dates.');
}

export async function createCompetitionV2(service: SupabaseClient, userId: string, input: CreateCompetitionV2Input): Promise<{ competitionId: string }> {
  refuseBackwards(input.startsOn, input.endsOn);
  if (feesFrom() && !input.orgId) {
    const why = personCannotRun({ kind: input.kind, format: input.format, startsOn: input.startsOn, endsOn: input.endsOn });
    if (why) throw new ActionError(402, why);
  }
  if (input.orgId && input.kind === 'league') await requireCanRun(service, input.orgId, 'run a league');
  const id = crypto.randomUUID();
  // Hosted by an organisation: only its directors and admins, and only once Chabuka has approved it. The organisation
  // becomes the host shown on the event unless the form named another.
  let host: Record<string, unknown> = {};
  if (input.orgId) {
    const { data: staff } = await service.from('org_staff').select('role').eq('org_id', input.orgId).eq('user_id', userId).maybeSingle();
    const role = (staff as { role?: string } | null)?.role;
    if (role !== 'director' && role !== 'admin') throw new ActionError(403, 'Only directors and admins can create events for this organisation.');
    const { data: org } = await service.from('organisations').select('name,logo_url,website,review_status').eq('id', input.orgId).maybeSingle();
    const o = org as { name: string; logo_url: string | null; website: string | null; review_status: string } | null;
    if (!o) throw new ActionError(404, 'Organisation not found.');
    if (o.review_status !== 'approved') throw new ActionError(403, 'Chabuka is still checking this organisation. Its events open once it is approved.');
    host = { org_id: input.orgId, host_name: input.hostName ?? o.name, host_logo_url: input.hostLogoUrl ?? o.logo_url, host_website: input.hostWebsite ?? o.website };
  }
  const { error } = await service.from('competitions').insert({
    id,
    organiser_id: userId,
    sport_id: input.sportId,
    name: input.name,
    kind: input.kind,
    format: input.format,
    category: input.category,
    area: input.area,
    starts_on: input.startsOn,
    ends_on: input.endsOn ?? null,
    max_entries: input.maxEntries,
    status: 'registration',
    group_count: input.format === 'groups_knockout' ? (input.groupCount ?? 2) : null,
    advance_per_group: input.format === 'groups_knockout' ? (input.advancePerGroup ?? 2) : null,
    points_win: input.pointsWin ?? 3,
    points_draw: input.pointsDraw ?? 1,
    points_loss: input.pointsLoss ?? 0,
    ...drawColumns(input),
    requires_approval: input.requiresApproval ?? true,
    registration_questions: input.registrationQuestions ?? [],
    ...detailColumns(input),
    ...host,
  });
  if (error) throw new ActionError(500, 'Could not create the competition.');
  return { competitionId: id };
}

export async function updateCompetition(service: SupabaseClient, userId: string, input: UpdateCompetitionInput): Promise<void> {
  const c = await loadCompetitionV2(service, input.competitionId);
  await requireOrganiser(service, c, userId);
  if (c.status === 'cancelled') throw new ActionError(409, 'This competition was cancelled.');
  const patch: Record<string, unknown> = { ...detailColumns(input) };
  if (input.name !== undefined) patch['name'] = input.name;
  if (input.area !== undefined) patch['area'] = input.area;
  if (input.startsOn !== undefined) patch['starts_on'] = input.startsOn;
  if (input.endsOn !== undefined) patch['ends_on'] = input.endsOn;
  // A person's table event cannot be stretched into a league afterwards.
  if (feesFrom() && !c.org_id && !c.league_id && !(c as { season_id?: string | null }).season_id && (input.startsOn !== undefined || input.endsOn !== undefined)) {
    const why = personCannotRun({ kind: c.kind, format: c.format, startsOn: input.startsOn ?? c.starts_on, endsOn: input.endsOn !== undefined ? input.endsOn : c.ends_on });
    if (why) throw new ActionError(402, why);
  }
  refuseBackwards((patch['starts_on'] as string | undefined) ?? c.starts_on, 'ends_on' in patch ? (patch['ends_on'] as string | null) : c.ends_on);
  if (input.category !== undefined) patch['category'] = input.category;
  if (input.visibility !== undefined) patch['visibility'] = input.visibility;
  if (input.tiebreakOrder !== undefined) patch['tiebreak_order'] = input.tiebreakOrder;
  const draw = drawColumns(input);
  if (Object.keys(draw).length > 0) {
    if (c.status !== 'registration') throw new ActionError(409, 'The draw is made; seeding and draw settings are fixed.');
    Object.assign(patch, draw);
  }
  if (input.maxEntries !== undefined) {
    if (c.status !== 'registration') throw new ActionError(409, 'The draw is made; the number of teams is fixed.');
    const taken = (await entriesOf(service, c.id)).filter((e) => e.status === 'approved' || e.status === 'pending').length;
    if (input.maxEntries < taken) throw new ActionError(409, `${taken} teams have already entered.`);
    patch['max_entries'] = input.maxEntries;
  }
  if (Object.keys(patch).length === 0) return;
  const { error } = await service.from('competitions').update(patch).eq('id', c.id);
  if (error) throw new ActionError(500, 'Could not save the competition.');
}

export async function upsertSponsor(service: SupabaseClient, userId: string, input: SponsorInput): Promise<{ sponsorId: string }> {
  const c = await loadCompetitionV2(service, input.competitionId);
  await requireOrganiser(service, c, userId);
  const row = { name: input.name, logo_url: input.logoUrl ?? null, url: input.url ?? null, tier: input.tier };
  if (input.sponsorId) {
    const { error } = await service.from('competition_sponsors').update(row).eq('id', input.sponsorId).eq('competition_id', c.id);
    if (error) throw new ActionError(500, 'Could not save the sponsor.');
    return { sponsorId: input.sponsorId };
  }
  const { data: existing } = await service.from('competition_sponsors').select('id').eq('competition_id', c.id);
  if (((existing ?? []) as unknown[]).length >= 30) throw new ActionError(409, 'That is plenty of sponsors (30 at most).');
  const id = crypto.randomUUID();
  const { error } = await service
    .from('competition_sponsors')
    .insert({ id, competition_id: c.id, ...row, sort: ((existing ?? []) as unknown[]).length, created_at: new Date().toISOString() });
  if (error) throw new ActionError(500, 'Could not add the sponsor.');
  return { sponsorId: id };
}

export async function removeSponsor(service: SupabaseClient, userId: string, input: { competitionId: string; sponsorId: string }): Promise<void> {
  const c = await loadCompetitionV2(service, input.competitionId);
  await requireOrganiser(service, c, userId);
  await service.from('competition_sponsors').delete().eq('id', input.sponsorId).eq('competition_id', c.id);
}

/** Calling an event off settles everything inside it: open matches, their games and scoreboards, and entries still waiting for an answer. */
export async function cancelCompetition(service: SupabaseClient, userId: string, competitionId: string, deps: { fetch?: typeof fetch } = {}): Promise<void> {
  await closeSalesOf(service, userId, competitionId, deps);
  await change(async () => {
    const c = await loadCompetitionV2(service, competitionId);
    await requireOrganiser(service, c, userId);
    if (c.status === 'finished' || c.status === 'cancelled') throw new ActionError(409, 'This competition is already over.');
    await commit(service, {
      checks: [{ table: 'competitions', id: c.id, version: await versionOf(service, 'competitions', c.id) }],
      event: { entity: 'competitions', entity_id: c.id, type: 'cancel', actor_id: userId, data: { from: c.status } },
      writes: [{ op: 'update', table: 'competitions', where: { id: c.id }, set: { status: 'cancelled' }, expect: 1 }, ...(await closeMatchesOf(service, c.id, 'This competition was cancelled'))],
    });
  });
}

// --- Registration ------------------------------------------------------------------------

/**
 * The organiser adds a team to their own league or tournament (grassroots organisers hold the team list on paper).
 * The team has no members until its captain takes it over through a single-use hand-over link, so fixture and result
 * notices don't go to the organiser twice. The entry is approved straight away.
 */
export async function addEntryTeam(service: SupabaseClient, userId: string, input: AddEntryTeamInput): Promise<{ teamId: string; url: string; code: string }> {
  const teamId = crypto.randomUUID();
  const c = await change(async () => {
  const version = await versionOf(service, 'competitions', input.competitionId);
  const c = await loadCompetitionV2(service, input.competitionId);
  await requireOrganiser(service, c, userId);
  if (c.kind !== 'tournament' && c.kind !== 'league') throw new ActionError(409, 'Teams are added to leagues and tournaments.');
  if (c.status !== 'registration') throw new ActionError(409, 'Entries are closed. Add teams before the fixtures are made.');
  const entries = await entriesOf(service, c.id);
  const taken = entries.filter((e) => e.status === 'approved' || e.status === 'pending').length;
  if (taken >= c.max_entries) throw new ActionError(409, `This competition is full (${c.max_entries} teams). Raise the limit in its settings first.`);
  const now = new Date().toISOString();
  await commit(service, {
    checks: [{ table: 'competitions', id: c.id, version, touch: true }],
    event: { entity: 'competitions', entity_id: c.id, type: 'team_added', actor_id: userId, data: { teamId, teamName: input.name } },
    writes: [
      {
        op: 'insert',
        table: 'teams',
        row: { id: teamId, name: input.name, sport_id: c.sport_id, category: c.category === 'corporate' ? 'corporate' : 'recreational', area: input.area || c.area || null, created_by: userId, listed_at: now },
      },
      { op: 'insert', table: 'competition_entries', row: { competition_id: c.id, team_id: teamId, status: 'approved', created_at: now, decided_at: now } },
    ],
  });
  return c;
  });
  const { captainClaimLink } = await import('./invites.js');
  const link = await captainClaimLink(service, userId, teamId, c.id);
  return { teamId, ...link };
}

/** The organiser's teams still waiting for a captain, each with its hand-over link. */
export async function captainLinks(service: SupabaseClient, userId: string, competitionId: string): Promise<{ teams: { teamId: string; name: string; url: string; code: string }[] }> {
  const c = await loadCompetitionV2(service, competitionId);
  await requireOrganiser(service, c, userId);
  const entries = (await entriesOf(service, c.id)).filter((e) => e.status === 'approved' || e.status === 'pending');
  const ids = entries.map((e) => e.team_id);
  if (ids.length === 0) return { teams: [] };
  const [{ data: teams }, { data: members }] = await Promise.all([
    service.from('teams').select('id,name').in('id', ids),
    service.from('team_members').select('team_id').in('team_id', ids),
  ]);
  const manned = new Set(((members ?? []) as { team_id: string }[]).map((m) => m.team_id));
  const { captainClaimLink } = await import('./invites.js');
  const out: { teamId: string; name: string; url: string; code: string }[] = [];
  for (const t of (teams ?? []) as { id: string; name: string }[]) {
    if (manned.has(t.id)) continue;
    out.push({ teamId: t.id, name: t.name, ...(await captainClaimLink(service, userId, t.id, c.id)) });
  }
  return { teams: out.sort((a, b) => a.name.localeCompare(b.name)) };
}

export async function registerTeam(service: SupabaseClient, userId: string, input: RegisterTeamInput): Promise<{ status: 'pending' | 'approved' }> {
  return enterTeam(service, userId, input, { contactName: input.contactName, contactPhone: input.contactPhone, note: input.note ?? null });
}

/** A captain enters their team. Counting the places and taking one are the same step, so an event never ends up over its limit. */
export async function enterTeam(
  service: SupabaseClient,
  userId: string,
  input: Pick<RegisterTeamInput, 'competitionId' | 'teamId' | 'answers'> & { squadSize?: number | null | undefined },
  contact: { contactName: string; contactPhone: string; note: string | null } | null,
): Promise<{ status: 'pending' | 'approved' }> {
  return change(async () => {
    const version = await versionOf(service, 'competitions', input.competitionId);
    const c = await loadCompetitionV2(service, input.competitionId);
    if (c.status !== 'registration') throw new ActionError(409, 'Entries are closed for this competition.');
    if (c.registration_closes_at && new Date(c.registration_closes_at).getTime() < Date.now()) {
      throw new ActionError(409, 'Registration has closed.');
    }
    if (!isLeader(await roleIn(service, input.teamId, userId))) throw new ActionError(403, 'Only a captain or owner can enter the team.');
    const { data: teamRow } = await service.from('teams').select('id,name,sport_id').eq('id', input.teamId).maybeSingle();
    const team = teamRow as { id: string; name: string; sport_id: string } | null;
    if (!team) throw new ActionError(404, 'Team not found.');
    if (team.sport_id !== c.sport_id) throw new ActionError(409, 'That team plays a different sport.');

    const { data: rows, error } = await service.from('competition_entries').select('team_id,status,fee_status').eq('competition_id', c.id);
    if (error) throw new ActionError(500, 'Could not load the entries.');
    const entries = (rows ?? []) as { team_id: string; status: string; fee_status?: string | null }[];
    const existing = entries.find((e) => e.team_id === team.id);
    if (existing && (existing.status === 'pending' || existing.status === 'approved')) return { status: existing.status };

    await requireCanEnter(service, [team.id], c.id);
    // The organiser's own rules (age bracket, sex, season membership, zone, grades, teams per player, transfers), if any.
    await checkCompetitionRules(service, c.id, team.id);
    for (const q of c.registration_questions.filter((x) => x.required)) {
      const a = input.answers.find((x) => x.label === q.label);
      if (!a || !a.answer.trim()) throw new ActionError(400, `Please answer: ${q.label}`);
    }
    if (input.squadSize != null) {
      if (c.team_size_min && input.squadSize < c.team_size_min) throw new ActionError(400, `Squads need at least ${c.team_size_min} players.`);
      if (c.team_size_max && input.squadSize > c.team_size_max) throw new ActionError(400, `Squads can have at most ${c.team_size_max} players.`);
    }
    if (entries.filter((e) => e.status === 'approved' || e.status === 'pending').length >= c.max_entries) throw new ActionError(409, 'This competition is full.');

    const status: 'pending' | 'approved' = c.requires_approval ? 'pending' : 'approved';
    const now = new Date().toISOString();
    // A competition with a team entry fee: the entry owes it (paid on WaitApp, see billing.ts).
    const { data: feeRow } = await service.from('competitions').select('team_entry_fee').eq('id', c.id).maybeSingle();
    const owes = Number((feeRow as { team_entry_fee?: number | string | null } | null)?.team_entry_fee ?? 0) > 0 && existing?.fee_status !== 'paid';
    const entry = { status, decided_at: status === 'approved' ? now : null, ...(owes ? { fee_status: 'due' } : {}) };
    const key = { competition_id: c.id, team_id: team.id };
    const details = contact
      ? { contact_name: contact.contactName, contact_phone: contact.contactPhone, squad_size: input.squadSize ?? null, answers: input.answers, note: contact.note, created_by: userId, created_at: now }
      : null;
    const { data: had } = details ? await service.from('competition_entry_details').select('team_id').eq('competition_id', c.id).eq('team_id', team.id).maybeSingle() : { data: null };
    await commit(service, {
      checks: [{ table: 'competitions', id: c.id, version, touch: true }],
      event: {
        entity: 'competitions',
        entity_id: c.id,
        type: 'entry',
        actor_id: userId,
        data: { teamId: team.id, teamName: team.name, status, ...notes(userId, [{ to: await organisersOf(service, c), type: 'entry_received', payload: { competitionId: c.id, name: c.name, teamId: team.id, teamName: team.name, status } }]) },
      },
      writes: [
        existing ? { op: 'update', table: 'competition_entries', where: key, set: entry, expect: 1 } : { op: 'insert', table: 'competition_entries', row: { ...key, ...entry, created_at: now } },
        ...(details ? [had ? { op: 'update' as const, table: 'competition_entry_details', where: key, set: details } : { op: 'insert' as const, table: 'competition_entry_details', row: { ...key, ...details } }] : []),
      ],
    });
    await fixPlaces(service, [team.id]);
    return { status };
  });
}

export async function reviewEntry(
  service: SupabaseClient,
  userId: string,
  input: { competitionId: string; teamId: string; decision: 'approve' | 'reject'; note?: string },
): Promise<{ status: 'approved' | 'rejected' }> {
  const status = input.decision === 'approve' ? 'approved' : 'rejected';
  return change(async () => {
    const version = await versionOf(service, 'competitions', input.competitionId);
    const c = await loadCompetitionV2(service, input.competitionId);
    await requireOrganiser(service, c, userId);
    if (c.status !== 'registration') throw new ActionError(409, 'The draw is made; entries are fixed.');
    const entries = await entriesOf(service, c.id);
    const entry = entries.find((e) => e.team_id === input.teamId);
    if (!entry || entry.status === 'withdrawn') throw new ActionError(404, 'That team has not entered.');
    // Two organisers pressing the same button: the team hears once.
    if (entry.status === status) return { status };
    if (status === 'approved' && entries.filter((e) => e.status === 'approved').length >= c.max_entries) throw new ActionError(409, 'The competition is full.');
    const { data: t } = await service.from('teams').select('name').eq('id', input.teamId).maybeSingle();
    const teamName = (t as { name: string } | null)?.name ?? '';
    const key = { competition_id: c.id, team_id: input.teamId };
    await commit(service, {
      checks: [{ table: 'competitions', id: c.id, version, touch: true }],
      event: {
        entity: 'competitions',
        entity_id: c.id,
        type: status === 'approved' ? 'entry_approved' : 'entry_rejected',
        actor_id: userId,
        data: { teamId: input.teamId, teamName, ...notes(userId, [{ to: await leadersOf(service, [input.teamId]), type: 'entry_reviewed', payload: { competitionId: c.id, name: c.name, teamName, decision: status, note: input.note ?? '' } }]) },
      },
      writes: [
        { op: 'update', table: 'competition_entries', where: { ...key, status: entry.status }, set: { status, decided_at: new Date().toISOString() }, expect: 1 },
        { op: 'update', table: 'competition_entry_details', where: key, set: { decided_by: userId, decision_note: input.note ?? null } },
      ],
    });
    return { status };
  });
}

export async function withdrawEntry(service: SupabaseClient, userId: string, input: { competitionId: string; teamId: string }): Promise<void> {
  await change(async () => {
    const version = await versionOf(service, 'competitions', input.competitionId);
    const c = await loadCompetitionV2(service, input.competitionId);
    const leader = isLeader(await roleIn(service, input.teamId, userId));
    const admin = await isEventAdmin(service, c, userId);
    if (!leader && !admin) throw new ActionError(403, 'Only the team’s captain or the organiser can withdraw it.');
    if (c.status !== 'registration') throw new ActionError(409, 'The draw is made. Ask the organiser.');
    const entry = (await entriesOf(service, c.id)).find((e) => e.team_id === input.teamId);
    if (!entry || entry.status === 'withdrawn') return;
    const { data: t } = await service.from('teams').select('name').eq('id', input.teamId).maybeSingle();
    const teamName = (t as { name: string } | null)?.name ?? '';
    await commit(service, {
      checks: [{ table: 'competitions', id: c.id, version, touch: true }],
      event: {
        entity: 'competitions',
        entity_id: c.id,
        type: 'entry_withdrawn',
        actor_id: userId,
        data: { teamId: input.teamId, teamName, ...notes(userId, [{ to: await organisersOf(service, c), type: 'entry_withdrawn', payload: { competitionId: c.id, name: c.name, teamName } }]) },
      },
      writes: [{ op: 'update', table: 'competition_entries', where: { competition_id: c.id, team_id: input.teamId, status: entry.status }, set: { status: 'withdrawn' }, expect: 1 }],
    });
  });
}

export interface PrivateEntry {
  teamId: string;
  teamName: string;
  status: string;
  createdAt: string | null;
  contactName: string | null;
  contactPhone: string | null;
  squadSize: number | null;
  answers: { label: string; answer: string }[];
  note: string | null;
}

// Organiser only: everyone who entered, with their contact details and answers.
export async function entriesForOrganiser(service: SupabaseClient, userId: string, competitionId: string): Promise<PrivateEntry[]> {
  const c = await loadCompetitionV2(service, competitionId);
  await requireOrganiser(service, c, userId);
  const entries = await entriesOf(service, c.id);
  const ids = entries.map((e) => e.team_id);
  const [{ data: teams }, { data: details }] = await Promise.all([
    ids.length ? service.from('teams').select('id,name').in('id', ids) : Promise.resolve({ data: [] }),
    service.from('competition_entry_details').select('*').eq('competition_id', c.id),
  ]);
  const names = new Map(((teams ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
  const det = new Map(
    ((details ?? []) as { team_id: string; contact_name: string; contact_phone: string; squad_size: number | null; answers: { label: string; answer: string }[]; note: string | null }[]).map(
      (d) => [d.team_id, d],
    ),
  );
  return entries
    .map((e) => {
      const d = det.get(e.team_id);
      return {
        teamId: e.team_id,
        teamName: names.get(e.team_id) ?? 'Team',
        status: e.status,
        createdAt: e.created_at ?? null,
        contactName: d?.contact_name ?? null,
        contactPhone: d?.contact_phone ?? null,
        squadSize: d?.squad_size ?? null,
        answers: d?.answers ?? [],
        note: d?.note ?? null,
      };
    })
    .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
}

// --- Draw and fixtures ----------------------------------------------------------------------

/** New matches, ready to be saved with whatever else changes. */
export const fixtureInserts = (rows: Record<string, unknown>[]): Write[] =>
  rows.length ? [{ op: 'insert', table: 'fixtures', rows: rows.map((row) => ({ id: crypto.randomUUID(), status: 'scheduled', created_at: new Date().toISOString(), ...row })) }] : [];

export async function insertFixtures(service: SupabaseClient, rows: Record<string, unknown>[]): Promise<void> {
  await applyChange(service, { writes: fixtureInserts(rows) });
}

// The whole draw as fixtures, from the shared plan: every match exists from the start with its number, bracket and where
// its winner and loser go. Seeds facing a bye are already placed in their first real match.
const bracketRows = (competitionId: string, seeds: string[], cfg: DrawConfig): Record<string, unknown>[] =>
  planRows(cfg, seeds).map((p) => ({
    competition_id: competitionId,
    stage: 'knockout',
    round: p.round,
    bracket_slot: p.slot,
    match_no: p.match_no,
    bracket: p.bracket,
    round_label: p.round_label,
    winner_to: p.winner_to,
    loser_to: p.loser_to,
    home_team_id: p.a,
    away_team_id: p.b,
  }));

const seedWrites = (competitionId: string, order: string[]): Write[] =>
  order.map((team, i) => ({ op: 'update', table: 'competition_entries', where: { competition_id: competitionId, team_id: team }, set: { seed: i + 1 }, expect: 1 }));

/** The draw a competition would get now, without saving it: for the organiser's preview before confirming. */
export async function previewDraw(service: SupabaseClient, userId: string, competitionId: string) {
  const c = await loadCompetitionV2(service, competitionId);
  await requireOrganiser(service, c, userId);
  const approved = (await entriesOf(service, c.id)).filter((e) => e.status === 'approved');
  const seeds = await seedTeams(service, c, approved);
  const { data: teams } = seeds.length ? await service.from('teams').select('id,name').in('id', seeds) : { data: [] };
  const nameOf = new Map(((teams ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
  const matches = isDrawFormat(c.format) && seeds.length >= 2 ? planRows(drawConfigOf(c, c.format), seeds) : [];
  return {
    seeds: seeds.map((id, i) => ({ seed: i + 1, teamId: id, name: nameOf.get(id) ?? 'Team' })),
    matches: matches.map((m) => ({ ...m, aName: m.a ? nameOf.get(m.a) ?? null : null, bName: m.b ? nameOf.get(m.b) ?? null : null })),
    note: c.seeding_method === 'random' ? 'A random draw is made again when you confirm.' : null,
  };
}

/** The organiser's own seed order (manual seeding). Approved teams not listed keep their place after the listed ones. */
export async function setSeeds(service: SupabaseClient, userId: string, input: { competitionId: string; order: string[] }): Promise<void> {
  const version = await versionOf(service, 'competitions', input.competitionId);
  const c = await loadCompetitionV2(service, input.competitionId);
  await requireOrganiser(service, c, userId);
  if (c.status !== 'registration') throw new ActionError(409, 'The draw is made; the seeds are fixed.');
  const approved = (await entriesOf(service, c.id)).filter((e) => e.status === 'approved').map((e) => e.team_id);
  const order = seedEntries(approved, 'manual', { manual: input.order });
  await applyChange(service, {
    checks: [{ table: 'competitions', id: c.id, version }],
    writes: [...seedWrites(c.id, order), { op: 'update', table: 'competitions', where: { id: c.id }, set: { seeding_method: 'manual' } }],
  });
}

/** Makes the draw or the fixture list and starts the event: seeds, groups, matches and the start are one change, so it can never be half made or made twice. */
export async function generateFixtures(service: SupabaseClient, userId: string, competitionId: string): Promise<{ fixtures: number }> {
  return change(async () => {
    const version = await versionOf(service, 'competitions', competitionId);
    const c = await loadCompetitionV2(service, competitionId);
    await requireOrganiser(service, c, userId);
    if (c.status !== 'registration') throw new ActionError(409, 'The fixtures are already made.');
    const entries = await entriesOf(service, c.id);
    const approved = entries.filter((e) => e.status === 'approved');
    const minimum = c.format === 'groups_knockout' ? (c.group_count ?? 2) * 2 : 2;
    if (approved.length < minimum) throw new ActionError(409, `At least ${minimum} approved teams are needed to make the fixtures.`);
    // Leagues draw at random (the order only sets the fixture list); groups and draws use the organiser's seeding.
    const drawn = c.format === 'round_robin' || c.format === 'double_round_robin'
      ? seedEntries(approved.map((e) => e.team_id), 'random', { random: fairRandom })
      : await seedTeams(service, c, approved);
    const writes: Write[] = [...seedWrites(c.id, drawn), { op: 'update', table: 'competitions', where: { id: c.id }, set: { status: 'live' }, expect: 1 }];
    let rows: Record<string, unknown>[];
    if (isDrawFormat(c.format)) {
      rows = bracketRows(c.id, drawn, drawConfigOf(c, c.format));
    } else if (c.format === 'groups_knockout') {
      rows = [];
      for (const [label, teams] of groupDraw(drawn, c.group_count ?? 2)) {
        writes.push({ op: 'update', table: 'competition_entries', where: { competition_id: c.id, team_id: teams }, set: { group_label: label } });
        for (const p of leagueRounds(teams, 1)) {
          rows.push({ competition_id: c.id, stage: 'group', group_label: label, round: p.round, leg: p.leg, home_team_id: p.home, away_team_id: p.away });
        }
      }
    } else {
      const legs = c.format === 'double_round_robin' ? 2 : 1;
      rows = leagueRounds(drawn, legs).map((p) => ({ competition_id: c.id, stage: 'league', round: p.round, leg: p.leg, home_team_id: p.home, away_team_id: p.away }));
    }
    // Entries close with the draw, so a team still waiting gets its answer now.
    const late = entries.filter((e) => e.status === 'pending').map((e) => e.team_id);
    const told: Parameters<typeof notes>[1] = [];
    for (const teamId of late) {
      const { data: t } = await service.from('teams').select('name').eq('id', teamId).maybeSingle();
      told.push({ to: await leadersOf(service, [teamId]), type: 'entry_reviewed', payload: { competitionId: c.id, name: c.name, teamName: (t as { name: string } | null)?.name ?? '', decision: 'rejected', note: 'The fixtures were made before this entry was approved.' } });
      writes.push({ op: 'update', table: 'competition_entries', where: { competition_id: c.id, team_id: teamId, status: 'pending' }, set: { status: 'rejected', decided_at: new Date().toISOString() }, expect: 1 });
    }
    await commit(service, {
      checks: [{ table: 'competitions', id: c.id, version }],
      event: { entity: 'competitions', entity_id: c.id, type: 'start', actor_id: userId, data: { teams: drawn, matches: rows.length, ...notes(userId, told) } },
      writes: [...writes, ...fixtureInserts(rows)],
    });
    return { fixtures: rows.length };
  });
}

/** Who goes through from the groups, in seed order, for any set of group results. */
export async function groupSeeder(service: SupabaseClient, c: Competition): Promise<(fixtures: Fixture[]) => string[]> {
  const entries = (await entriesOf(service, c.id)).filter((e) => e.status === 'approved' && e.group_label);
  const adjustments = await adjustmentsOf(service, c.id);
  return (fixtures) => {
    const byGroup = new Map<string, string[]>();
    for (const label of [...new Set(entries.map((e) => e.group_label as string))].sort()) {
      const teams = entries.filter((e) => e.group_label === label).map((e) => e.team_id);
      const table = leagueTable(teams, fixtures.filter((f) => f.group_label === label), pointsRuleOf(c), c.tiebreak_order ?? null, adjustments);
      byGroup.set(label, table.map((r) => r.teamId));
    }
    return qualifiersToSeeds(byGroup, c.advance_per_group ?? 2);
  };
}

export async function startKnockout(service: SupabaseClient, userId: string, competitionId: string): Promise<{ fixtures: number }> {
  return change(async () => {
    const version = await versionOf(service, 'competitions', competitionId);
    const c = await loadCompetitionV2(service, competitionId);
    await requireOrganiser(service, c, userId);
    if (c.format !== 'groups_knockout' || c.status !== 'live') throw new ActionError(409, 'There is no group stage to finish.');
    const fixtures = await fixturesOf(service, c.id);
    if (fixtures.some((f) => f.stage === 'knockout')) throw new ActionError(409, 'The knockout is already drawn.');
    const open = fixtures.filter((f) => f.stage === 'group' && f.status !== 'finished' && f.status !== 'cancelled');
    if (open.length > 0) throw new ActionError(409, `${open.length} group game${open.length === 1 ? ' is' : 's are'} still to be played.`);
    const seeds = (await groupSeeder(service, c))(fixtures);
    const rows = bracketRows(c.id, seeds, drawConfigOf(c, 'knockout'));
    await commit(service, {
      checks: [{ table: 'competitions', id: c.id, version, touch: true }],
      event: { entity: 'competitions', entity_id: c.id, type: 'knockout', actor_id: userId, data: { teams: seeds, matches: rows.length } },
      writes: fixtureInserts(rows),
    });
    return { fixtures: rows.length };
  });
}

follows(['competitions:start', 'competitions:knockout'], [
  {
    name: 'people',
    run: async (svc, e) => {
      const c = await loadCompetitionV2(svc, e.entity_id);
      const people = await membersOfTeams(svc, (e.data['teams'] as string[] | undefined) ?? []);
      await notifyUsers(people.filter((u) => u !== e.actor_id), e.type === 'start' ? 'competition_started' : 'knockout_drawn', { competitionId: c.id, name: c.name });
    },
  },
]);

export async function scheduleFixture(service: SupabaseClient, userId: string, input: ScheduleFixtureInput): Promise<void> {
  const f = await loadFixtureV2(service, input.fixtureId);
  const c = await loadCompetitionV2(service, f.competition_id);
  await requireOrganiser(service, c, userId);
  if (feesFrom() && !c.org_id && !c.league_id && !(c as { season_id?: string | null }).season_id && input.startsAt) {
    const why = personCannotRun({ kind: c.kind, format: c.format, startsOn: c.starts_on, endsOn: input.startsAt });
    if (why) throw new ActionError(402, why);
  }
  await changeFixture(service, userId, input);
}

// --- Results ----------------------------------------------------------------------------------

/** Organisers, and a league's scorers, whose word on a score is final. */
async function hasFinalWord(service: SupabaseClient, c: Competition, userId: string): Promise<boolean> {
  return (await isEventAdmin(service, c, userId)) || (await leagueRole(service, c.league_id, userId)) === 'scorer';
}

// A captain reports; the other side confirms. The organiser's report is final.
export async function reportResult(service: SupabaseClient, userId: string, input: ReportResultInput): Promise<{ state: 'final' | 'awaiting_confirmation' | 'disputed' }> {
  const first = await loadFixtureV2(service, input.fixtureId);
  const c = await loadCompetitionV2(service, first.competition_id);
  const score = { home: input.homeScore, away: input.awayScore };
  const chosen = score.home === score.away ? (input.winnerTeamId ?? null) : null;
  const flags = { ...(input.replace ? { replace: true } : {}), ...(input.endBoard ? { endBoard: true } : {}) };
  if (first.starts_at && new Date(first.starts_at).getTime() - Date.now() > BOARD_EARLY_MS) throw new ActionError(409, 'This game has not been played yet. Change its time first if you played early.');
  if (await hasFinalWord(service, c, userId)) {
    if (first.stage === 'knockout' && score.home === score.away && !chosen) throw new ActionError(400, 'A knockout game needs a winner: say who won on penalties.');
    await recordFixture(service, userId, first.id, { ...score, winner: chosen, source: 'manual', ...flags });
    return { state: 'final' };
  }
  const homeLeader = !!first.home_team_id && isLeader(await roleIn(service, first.home_team_id, userId));
  const awayLeader = !!first.away_team_id && isLeader(await roleIn(service, first.away_team_id, userId));
  if (!homeLeader && !awayLeader) throw new ActionError(403, 'Only a captain of one of these teams can report the score.');
  const side: 'home' | 'away' = homeLeader ? 'home' : 'away';

  const out = await moveGame<'awaiting_confirmation' | 'disputed' | 'agreed'>(service, { table: 'fixtures', id: first.id, actor: userId }, (g, board) => {
    const f = fixtureSchema.parse(g);
    if (c.status !== 'live') throw new ActionError(409, 'This competition is not running.');
    if (!f.home_team_id || !f.away_team_id) throw new ActionError(409, 'Both teams are not known yet.');
    if (f.status === 'cancelled') throw new ActionError(409, 'This game was cancelled.');
    if (f.status === 'finished') throw new ActionError(409, 'This result is already in. Ask the organiser to correct it.');
    if (f.status === 'disputed') throw new ActionError(409, 'The two captains reported different scores. The organiser decides now.');
    if (boardInUse(board) && (board.home_score !== score.home || board.away_score !== score.away)) {
      throw new ActionError(409, `The scoreboard for this game says ${board.home_score}-${board.away_score}. Finish it, or ask the organiser to enter another score.`);
    }
    let winner: string | null = null;
    if (f.stage === 'knockout' && score.home === score.away) {
      if (!chosen || (chosen !== f.home_team_id && chosen !== f.away_team_id)) throw new ActionError(400, 'A knockout game needs a winner: say who won on penalties.');
      winner = chosen;
    }
    if (f.reported_side && f.reported_side !== side && f.reported_home != null && f.reported_away != null) {
      const same = f.reported_home === score.home && f.reported_away === score.away && (f.reported_winner ?? null) === winner;
      // Both captains say the same: that is the result. It is recorded below, against this exact report.
      if (same) return { type: 'agree', set: {}, data: { ...score, side }, result: 'agreed' as const };
      return { type: 'dispute', set: { status: 'disputed' }, data: { ...score, side, theirHome: f.reported_home, theirAway: f.reported_away }, result: 'disputed' as const };
    }
    return {
      type: 'report',
      set: { reported_by: userId, reported_side: side, reported_home: score.home, reported_away: score.away, reported_winner: winner, reported_at: new Date().toISOString() },
      data: { ...score, side },
      result: 'awaiting_confirmation' as const,
    };
  });
  if (out.result !== 'agreed') return { state: out.result! };
  await agreeResult(service, userId, first.id, score, side === 'home' ? 'away' : 'home');
  return { state: 'final' };
}

/** The reported score stands: record it, unless the report changed in the meantime. */
async function agreeResult(service: SupabaseClient, userId: string, fixtureId: string, score: { home: number; away: number }, reporter: 'home' | 'away' | null) {
  const f = await loadFixtureV2(service, fixtureId);
  await recordFixture(service, userId, fixtureId, {
    ...score,
    winner: f.reported_winner ?? null,
    source: 'manual',
    endBoard: true,
    guard: (now) => {
      if (now.status !== 'scheduled' && now.status !== 'postponed') throw new ActionError(409, 'This result is no longer waiting for confirmation.');
      if (now.reported_home !== score.home || now.reported_away !== score.away || (reporter && now.reported_side !== reporter)) {
        throw new ActionError(409, `The reported score has changed to ${now.reported_home}-${now.reported_away}. Check it again.`);
      }
    },
  });
}

export async function confirmResult(service: SupabaseClient, userId: string, fixtureId: string): Promise<{ state: 'final' }> {
  const f = await loadFixtureV2(service, fixtureId);
  const c = await loadCompetitionV2(service, f.competition_id);
  if (!f.home_team_id || !f.away_team_id || !f.reported_side || f.reported_home == null || f.reported_away == null) {
    throw new ActionError(409, 'There is no score waiting to be confirmed.');
  }
  if (f.status !== 'scheduled' && f.status !== 'postponed') throw new ActionError(409, 'This result is no longer waiting for confirmation.');
  const otherTeam = f.reported_side === 'home' ? f.away_team_id : f.home_team_id;
  // The organiser can always settle it; otherwise the other team's captain does.
  if (!(await hasFinalWord(service, c, userId)) && !isLeader(await roleIn(service, otherTeam, userId))) throw new ActionError(403, 'Only a captain of the other team can confirm.');
  await agreeResult(service, userId, f.id, { home: f.reported_home, away: f.reported_away }, f.reported_side);
  return { state: 'final' };
}

/** The organiser takes a result back: the match is waiting to be played or scored again. */
export async function withdrawResult(service: SupabaseClient, userId: string, fixtureId: string): Promise<{ state: 'scheduled' }> {
  const f = await loadFixtureV2(service, fixtureId);
  if (!(await hasFinalWord(service, await loadCompetitionV2(service, f.competition_id), userId))) throw new ActionError(403, 'Only the organiser can withdraw a result.');
  await reopenFixture(service, userId, fixtureId);
  return { state: 'scheduled' };
}

follows('fixtures:report', [
  {
    name: 'people',
    run: async (svc, e) => {
      const f = await loadFixtureV2(svc, e.entity_id);
      if (f.status === 'finished') return;
      const c = await loadCompetitionV2(svc, f.competition_id);
      // Nobody has claimed the other team yet: the organiser confirms instead, so the score never waits for no one.
      const others = await leadersOf(svc, [(e.data['side'] === 'home' ? f.away_team_id : f.home_team_id) ?? '']);
      await notifyUsers(others.length ? others : await organisersOf(svc, c), 'result_to_confirm', { competitionId: c.id, fixtureId: f.id, name: c.name, home: e.data['home'], away: e.data['away'] });
    },
  },
]);
follows('fixtures:dispute', [
  {
    name: 'people',
    run: async (svc, e) => {
      const f = await loadFixtureV2(svc, e.entity_id);
      const c = await loadCompetitionV2(svc, f.competition_id);
      const captains = await leadersOf(svc, [f.home_team_id, f.away_team_id].filter((x): x is string => !!x));
      await notifyUsers([...(await organisersOf(svc, c)), ...captains].filter((u) => u !== e.actor_id), 'result_disputed', { competitionId: c.id, fixtureId: f.id, name: c.name });
    },
  },
]);
follows('competitions:cancel', [
  {
    name: 'people',
    run: async (svc, e) => {
      const c = await loadCompetitionV2(svc, e.entity_id);
      const teams = (await entriesOf(svc, c.id)).filter((x) => x.status === 'approved' || x.status === 'pending').map((x) => x.team_id);
      const players = await Promise.all(
        (['pool_entries', 'golf_entries', 'race_entries'] as const).map(async (t) => {
          const { data } = await svc.from(t).select('user_id,status').eq('competition_id', c.id);
          return ((data ?? []) as { user_id: string | null; status: string }[]).filter((x) => x.status === 'confirmed' || x.status === 'pending_payment').map((x) => x.user_id);
        }),
      );
      const people = [...new Set([...(await membersOfTeams(svc, teams)), ...players.flat()])].filter((u): u is string => !!u && u !== e.actor_id);
      await notifyUsers(people, 'competition_cancelled', { competitionId: c.id, name: c.name });
    },
  },
]);

// --- Recurring weekly games ---------------------------------------------------------------------

interface SeriesRow {
  crowd?: 'adults' | 'women' | 'men';
  id: string;
  organiser_id: string;
  sport_id: string;
  title: string;
  weekday: number;
  local_time: string;
  interval_weeks: 1 | 2;
  starts_on: string;
  until: string | null;
  area: string;
  venue_id: string | null;
  venue_name: string | null;
  place_id: string | null;
  lat: number | null;
  lng: number | null;
  format: string | null;
  capacity: number | null;
  level: string | null;
  notes: string | null;
  visibility: 'public' | 'private';
  circle_id: string | null;
  status: 'active' | 'ended';
  version?: number | null;
}

async function loadSeries(service: SupabaseClient, id: string): Promise<SeriesRow> {
  const { data } = await service.from('match_series').select('*').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Series not found.');
  return data as SeriesRow;
}

const UPCOMING = 4;
// Keep the next four games in place. Each week belongs to its own date, so a skipped week is never made again and a
// game moved to another day never brings a second one.
export async function topUpSeries(service: SupabaseClient, seriesId: string, now: Date = new Date()): Promise<string[]> {
  const created: string[] = [];
  const s = await loadSeries(service, seriesId);
  if (s.status !== 'active') return created;
  // The series keeps the clock of its venue, or else of whoever runs it.
  const { zone } = s.venue_id ? await placeOf(service, 'venues', s.venue_id) : await placeOf(service, 'profiles', s.organiser_id);
  // The day a game falls on there: which week of its series it is, even if it is later played on another day.
  const seriesDay = (iso: string) => dayIn(iso, zone);
  const dates = nextSeriesDates({ weekday: s.weekday, time: s.local_time, intervalWeeks: s.interval_weeks, startsOn: s.starts_on, until: s.until }, now, UPCOMING, zone);
  const { data, error } = await service.from('matches').select('id,starts_at,series_date').eq('series_id', s.id);
  if (error) throw new ActionError(500, 'Could not load the series.');
  const used = new Set(((data ?? []) as { starts_at: string; series_date?: string | null }[]).map((m) => m.series_date ?? seriesDay(m.starts_at)));
  const missing = dates.filter((at) => !used.has(seriesDay(at)));
  if (!missing.length) return created;
  const { data: regs } = await service.from('series_regulars').select('user_id').eq('series_id', s.id);
  // A regular who no longer fits who the game is for is left out, rather than stopping the whole series.
  const others = ((regs ?? []) as { user_id: string }[]).map((r) => r.user_id).filter((u) => u !== s.organiser_id);
  const adults: string[] = [];
  for (const u of others) if (!(await isMinor(service, u))) adults.push(u);
  const regulars = await onlyThoseWhoFit(service, s.crowd, adults);
  for (const at of missing) {
    const id = crypto.randomUUID();
    const joiners = [s.organiser_id, ...regulars].slice(0, s.capacity ?? undefined);
    try {
      const out = await commit(service, {
        checks: [{ table: 'match_series', id: s.id, version: s.version }],
        event: { entity: 'match_series', entity_id: s.id, type: 'game', actor_id: null, key: `series:${s.id}:${seriesDay(at)}`, data: { matchId: id, first: !created.length } },
        writes: [
          {
            op: 'insert',
            table: 'matches',
            row: {
              id, organiser_id: s.organiser_id, sport_id: s.sport_id, title: s.title, starts_at: at, series_date: seriesDay(at), venue_id: s.venue_id, venue_name: s.venue_name, place_id: s.place_id,
              lat: s.lat, lng: s.lng, area: s.area, format: s.format, capacity: s.capacity, level: s.level, kind: 'players', visibility: s.visibility,
              crowd: s.crowd ?? 'adults', status: s.capacity != null && joiners.length >= s.capacity ? 'full' : 'open', notes: s.notes, circle_id: s.circle_id, series_id: s.id,
            },
          },
          { op: 'insert', table: 'match_participants', rows: joiners.map((u) => ({ match_id: id, user_id: u, status: 'joined' })) },
        ],
      });
      if (!out.duplicate) created.push(id);
    } catch (err) {
      // The series was ended or changed, or someone else just made this week's game: nothing more to do here.
      if (err instanceof StaleError || (err instanceof DbError && err.code === '23505')) break;
      throw err;
    }
  }
  return created;
}

follows('match_series:game', [
  {
    // Regulars hear about the first new game, not all four when a series starts.
    name: 'people',
    run: async (svc, e) => {
      if (!e.data['first']) return;
      const s = await loadSeries(svc, e.entity_id);
      const { data } = await svc.from('series_regulars').select('user_id').eq('series_id', s.id);
      await notifyUsers(((data ?? []) as { user_id: string }[]).map((r) => r.user_id).filter((u) => u !== s.organiser_id), 'series_game_added', { seriesId: s.id, title: s.title, matchId: e.data['matchId'] });
    },
  },
]);

/**
 * The daily job: every active series gets its next four games in place even when nothing happened to it (top-ups
 * otherwise only run when one of its games changes). One failing series never stops the rest.
 */
export async function topUpAllSeries(service: SupabaseClient, now: Date = new Date()): Promise<{ series: number; created: number; failed: number }> {
  const { data, error } = await service.from('match_series').select('id').eq('status', 'active');
  if (error) throw new ActionError(500, 'Could not list the series.');
  const out = { series: 0, created: 0, failed: 0 };
  for (const row of (data ?? []) as { id: string }[]) {
    out.series += 1;
    try {
      out.created += (await topUpSeries(service, row.id, now)).length;
    } catch {
      out.failed += 1;
    }
  }
  return out;
}

/** The scheduler's shared secret (CRON_SECRET, at least 16 characters), compared in constant time. */
export function cronAllowed(header: string | undefined): boolean {
  const secret = process.env['CRON_SECRET'];
  if (!secret || secret.length < 16 || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function createSeries(service: SupabaseClient, userId: string, input: CreateSeriesInput): Promise<{ seriesId: string; matchIds: string[] }> {
  await refuseUnlessCrowd(service, userId, input.crowd, "Under-18s don't host open games on Chabuka.");
  const id = crypto.randomUUID();
  const { error } = await service.from('match_series').insert({
    crowd: input.crowd ?? 'adults',
    id,
    organiser_id: userId,
    sport_id: input.sportId,
    title: input.title,
    weekday: input.weekday,
    local_time: input.time,
    interval_weeks: input.intervalWeeks,
    starts_on: input.startsOn,
    until: input.until ?? null,
    area: input.area,
    venue_id: input.venueId ?? null,
    venue_name: input.venueName ?? null,
    place_id: input.placeId ?? null,
    lat: input.lat ?? null,
    lng: input.lng ?? null,
    format: input.format ?? null,
    capacity: input.capacity ?? null,
    level: input.level,
    notes: input.notes ?? null,
    visibility: input.visibility,
    circle_id: input.circleId ?? null,
    status: 'active',
    created_at: new Date().toISOString(),
  });
  if (error) throw new ActionError(500, 'Could not create the series.');
  const matchIds = await topUpSeries(service, id);
  if (matchIds.length === 0) throw new ActionError(409, 'No games fall between the start and end dates.');
  return { seriesId: id, matchIds };
}

/** Ending a series asks what happens to the games already made: call them off, or leave them to be played. */
export async function endSeries(service: SupabaseClient, userId: string, seriesId: string, cancelGames = false): Promise<{ cancelled: number; left: number }> {
  await change(async () => {
    const s = await loadSeries(service, seriesId);
    if (s.organiser_id !== userId) throw new ActionError(403, 'Only the host can end the series.');
    if (s.status === 'ended') return;
    await commit(service, {
      checks: [{ table: 'match_series', id: s.id, version: s.version }],
      event: { entity: 'match_series', entity_id: s.id, type: 'end', actor_id: userId, data: { cancelGames } },
      writes: [{ op: 'update', table: 'match_series', where: { id: s.id }, set: { status: 'ended' }, expect: 1 }],
    });
  });
  const { data } = await service.from('matches').select('id,status').eq('series_id', seriesId).in('status', ['open', 'full', 'postponed']).gt('starts_at', new Date().toISOString());
  const games = ((data ?? []) as { id: string }[]).map((r) => r.id);
  let cancelled = 0;
  if (cancelGames) {
    for (const matchId of games) {
      try {
        await updateMatch(service, userId, { matchId, status: 'cancelled', reason: 'The weekly game has ended' });
        cancelled += 1;
      } catch (err) {
        // A ticketed game has to be called off on WaitApp, where the money is: it is reported back as still on.
        if (!(err instanceof ActionError)) throw err;
      }
    }
  }
  return { cancelled, left: games.length - cancelled };
}

export async function skipOccurrence(service: SupabaseClient, userId: string, input: { matchId: string; reason?: string }): Promise<void> {
  const { data } = await service.from('matches').select('series_id').eq('id', input.matchId).maybeSingle();
  const seriesId = (data as { series_id: string | null } | null)?.series_id;
  if (!seriesId) throw new ActionError(409, 'This game is not part of a weekly series.');
  await updateMatch(service, userId, { matchId: input.matchId, status: 'cancelled', reason: input.reason ?? 'Skipping this week' });
}

export async function joinSeries(service: SupabaseClient, userId: string, seriesId: string): Promise<{ joined: number }> {
  const s = await loadSeries(service, seriesId);
  if (s.status !== 'active') throw new ActionError(409, 'This series has ended.');
  await refuseUnlessCrowd(service, userId, s.crowd, "Under-18s don't join open pickup games on Chabuka. They play through their team, school or club.");
  await service.from('series_regulars').upsert({ series_id: s.id, user_id: userId, created_at: new Date().toISOString() }, { onConflict: 'series_id,user_id' });
  const { data } = await service.from('matches').select('id,starts_at,status').eq('series_id', s.id).gt('starts_at', new Date().toISOString());
  let joined = 0;
  for (const m of (data ?? []) as { id: string; status: string }[]) {
    if (m.status !== 'open') continue;
    try {
      if ((await takePlace(service, userId, m.id)).changed) joined += 1;
    } catch (err) {
      // Filled up in the meantime: the regular simply is not in that one.
      if (!(err instanceof ActionError)) throw err;
    }
  }
  return { joined };
}

export async function leaveSeries(service: SupabaseClient, userId: string, seriesId: string): Promise<void> {
  await service.from('series_regulars').delete().eq('series_id', seriesId).eq('user_id', userId);
}

export interface SeriesView {
  id: string;
  title: string;
  weekday: number;
  time: string;
  intervalWeeks: number;
  until: string | null;
  status: 'active' | 'ended';
  isHost: boolean;
  isRegular: boolean;
  regulars: number;
  upcoming: { matchId: string; startsAt: string; status: string }[];
}

export async function getSeries(service: SupabaseClient, userId: string, seriesId: string): Promise<SeriesView> {
  await topUpSeries(service, seriesId).catch(() => []);
  const s = await loadSeries(service, seriesId);
  const [{ data: regs }, { data: games }] = await Promise.all([
    service.from('series_regulars').select('user_id').eq('series_id', s.id),
    service.from('matches').select('id,starts_at,status').eq('series_id', s.id).gt('starts_at', new Date(Date.now() - 3 * 3600 * 1000).toISOString()),
  ]);
  const regulars = (regs ?? []) as { user_id: string }[];
  return {
    id: s.id,
    title: s.title,
    weekday: s.weekday,
    time: s.local_time,
    intervalWeeks: s.interval_weeks,
    until: s.until,
    status: s.status,
    isHost: s.organiser_id === userId,
    isRegular: regulars.some((r) => r.user_id === userId),
    regulars: regulars.length,
    upcoming: ((games ?? []) as { id: string; starts_at: string; status: string }[])
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
      .map((g) => ({ matchId: g.id, startsAt: g.starts_at, status: g.status })),
  };
}

/** Anything on sale for this competition closes first; a sale someone has paid for is cancelled on WaitApp. */
async function closeSalesOf(service: SupabaseClient, userId: string, competitionId: string, deps: { fetch?: typeof fetch }): Promise<void> {
  const c = await loadCompetitionV2(service, competitionId);
  await requireOrganiser(service, c, userId);
  if (c.status === 'finished' || c.status === 'cancelled') return;
  const { data } = await service.from('competitions').select('*').eq('id', competitionId).maybeSingle();
  await closeSales(service, userId, salesOf((data ?? {}) as Record<string, unknown>), deps);
}
