import { clockIn, dayIn, weekdayOf, zoneOr } from '@chabuka/shared';
import { placeOf } from './place.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  addGamesSchema,
  addLeagueTeamSchema,
  adjustPointsSchema,
  awardResultSchema,
  compareTeamNames,
  createLeagueSchema,
  intoRounds,
  leagueTable,
  leaveLeagueSchema,
  missingPairs,
  nextDivisions,
  nextSeasonSchema,
  openingTableSchema,
  pointsRuleOf,
  setExtraPointsSchema,
  scoreUnit,
  standingsProfile,
  tieRulesOf,
  squadRulesSchema,
  updateLeagueSchema,
  LEAGUE_ROLES,
  type Competition,
  type Fixture,
  type LeagueRole,
  type TableAdjustment,
  type TableRow,
} from '@chabuka/shared';
import { ActionError, notifyUsers } from './actions.js';
import {
  adjustmentsOf,
  entriesOf,
  fixturesOf,
  leadersOf,
  leagueRole,
  loadCompetitionV2,
  loadFixtureV2,
  membersOfTeams,
  requireOrganiser,
} from './competitions.js';
import { closeMatchesOf, recordFixture } from './fixtures.js';
import { isMinor } from './guardians.js';
import { change, commit, follows, versionOf } from './lifecycle.js';
import type { Write } from './lifecycle.js';
import { appUrl, captainClaimLink } from './invites.js';
import { fixtureNames, followersForFixture, wanting } from './social.js';
import { requireCanEnter } from './fees.js';
import { fixPlaces, requireCanRun } from './plans.js';

// Leagues that last from season to season. A league holds seasons (their own names and dates, overlapping if they like)
// and each division of a season is a competition, so fixtures, tables, scoring and event-day tools are the same ones
// every competition uses. Every function takes the service client and checks who is asking first.

type Deps = { now?: Date };
const uuid = z.string().uuid();
const MAX_TEAMS = 64;

interface LeagueRow {
  id: string;
  name: string;
  sport_id: string;
  country_code: string;
  time_zone?: string | null;
  area: string | null;
  description: string | null;
  logo_url: string | null;
  org_id: string | null;
  visibility: 'public' | 'private';
  created_by: string | null;
}
interface SeasonRow {
  id: string;
  league_id: string;
  label: string;
  starts_on: string;
  ends_on: string | null;
  status: 'open' | 'finished';
  champion_team_id?: string | null;
  champion_name?: string | null;
}

async function loadLeague(svc: SupabaseClient, id: string): Promise<LeagueRow> {
  const { data } = await svc.from('leagues').select('*').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'League not found.');
  return data as LeagueRow;
}

async function seasonsOf(svc: SupabaseClient, leagueId: string): Promise<SeasonRow[]> {
  const { data } = await svc.from('league_seasons').select('*').eq('league_id', leagueId);
  // Newest first.
  return ((data ?? []) as SeasonRow[]).sort((a, b) => b.starts_on.localeCompare(a.starts_on) || b.label.localeCompare(a.label));
}

/** The season to open first: the newest still open that has begun, else the next to begin, else the newest. */
function currentSeason(seasons: SeasonRow[], today: string): SeasonRow | null {
  const open = seasons.filter((s) => s.status === 'open');
  return open.find((s) => s.starts_on <= today) ?? open[open.length - 1] ?? seasons[0] ?? null;
}

async function divisionsOf(svc: SupabaseClient, seasonId: string): Promise<Competition[]> {
  const { data } = await svc.from('competitions').select('*').eq('league_season_id', seasonId);
  const { competitionSchema } = await import('@chabuka/shared');
  return ((data ?? []) as unknown[]).map((r) => competitionSchema.parse(r)).filter((c) => c.status !== 'cancelled').sort((a, b) => (a.division_rank ?? 1) - (b.division_rank ?? 1));
}

async function requireRole(svc: SupabaseClient, leagueId: string, userId: string, roles: readonly LeagueRole[] = ['organiser']): Promise<LeagueRole> {
  const role = await leagueRole(svc, leagueId, userId);
  if (!role || !roles.includes(role)) throw new ActionError(403, roles.length > 1 ? 'Only this league’s team can see that.' : 'Only the league’s organisers can do that.');
  return role;
}

async function insertAll(svc: SupabaseClient, table: string, rows: Record<string, unknown>[], message: string): Promise<void> {
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await svc.from(table).insert(rows.slice(i, i + 200));
    if (error) throw new ActionError(500, message);
  }
}

const isIn = (e: { status: string }) => e.status === 'approved';
const compName = (league: string, label: string, division: string | null | undefined) => [`${league} ${label}`, division].filter(Boolean).join(', ').slice(0, 120);

/** A division's table, corrections included. */
export async function divisionTable(svc: SupabaseClient, c: Competition, loaded?: { fixtures?: Fixture[]; adjustments?: TableAdjustment[] }): Promise<TableRow[]> {
  const [entries, fixtures, adjustments] = await Promise.all([entriesOf(svc, c.id), loaded?.fixtures ?? fixturesOf(svc, c.id), loaded?.adjustments ?? adjustmentsOf(svc, c.id)]);
  return leagueTable(entries.filter(isIn).map((e) => e.team_id), fixtures.filter((f) => f.stage !== 'knockout'), pointsRuleOf(c), c.tiebreak_order ?? null, adjustments);
}

// --- Setting one up ---------------------------------------------------------------------------------------------------

const matchTeamsSchema = z.object({ sportId: uuid, names: z.array(z.string().trim().min(1).max(80)).min(1).max(200) });

/** Teams already on Chabuka that a pasted name could be, so a league never makes a second copy of a team. */
export async function matchTeams(svc: SupabaseClient, _userId: string, raw: unknown) {
  const input = matchTeamsSchema.parse(raw);
  const { data } = await svc.from('teams').select('id,name,area,logo_url,claimed_at,listed_at').eq('sport_id', input.sportId).limit(5000);
  const teams = (data ?? []) as { id: string; name: string; area: string | null; logo_url: string | null; claimed_at: string | null; listed_at: string | null }[];
  return {
    matches: input.names.map((name) => ({
      name,
      teams: teams
        .map((t) => ({ id: t.id, name: t.name, area: t.area, logoUrl: t.logo_url, claimed: !t.listed_at || !!t.claimed_at, fit: compareTeamNames(name, t.name) }))
        .filter((t) => t.fit)
        .sort((a, b) => Number(b.fit === 'same') - Number(a.fit === 'same'))
        .slice(0, 5),
    })),
  };
}

/** Puts named teams into a competition: an existing one by id, otherwise a new record waiting for its captain. */
async function enterTeams(svc: SupabaseClient, userId: string, c: { id: string; name: string; sport_id: string; category: string; area: string | null }, teams: { name: string; teamId?: string }[], now: Date): Promise<string[]> {
  if (!teams.length) return [];
  const at = now.toISOString();
  const known = teams.map((t) => t.teamId).filter((x): x is string => !!x);
  if (new Set(known).size !== known.length) throw new ActionError(400, 'The same team is in the list twice.');
  if (known.length) {
    const { data } = await svc.from('teams').select('id,name,sport_id').in('id', known);
    const found = (data ?? []) as { id: string; name: string; sport_id: string }[];
    if (found.length !== known.length) throw new ActionError(404, 'One of these teams is no longer on Chabuka.');
    const wrong = found.find((t) => t.sport_id !== c.sport_id);
    if (wrong) throw new ActionError(409, `${wrong.name} plays a different sport.`);
    await requireCanEnter(svc, known, c.id, { now });
  }
  const fresh = teams.filter((t) => !t.teamId).map((t) => ({
    id: crypto.randomUUID(),
    name: t.name,
    sport_id: c.sport_id,
    category: c.category === 'corporate' ? 'corporate' : 'recreational',
    area: c.area || null,
    created_by: userId,
    listed_at: at,
  }));
  await insertAll(svc, 'teams', fresh, 'Could not add the teams. Try again.');
  const ids = [...known, ...fresh.map((t) => t.id)];
  await insertAll(svc, 'competition_entries', ids.map((team_id) => ({ competition_id: c.id, team_id, status: 'approved', created_at: at, decided_at: at })), 'Could not add the teams. Try again.');
  await fixPlaces(svc, known, { now });
  if (known.length) {
    const { data } = await svc.from('teams').select('id,name').in('id', known);
    for (const t of (data ?? []) as { id: string; name: string }[]) {
      await notifyUsers((await leadersOf(svc, [t.id])).filter((u) => u !== userId), 'league_listed_team', { competitionId: c.id, name: c.name, teamId: t.id, teamName: t.name });
    }
  }
  return ids;
}

export async function createLeague(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = createLeagueSchema.parse(raw);
  const now = deps.now ?? new Date();
  if (await isMinor(svc, userId, now)) throw new ActionError(403, 'An adult has to set up a league.');
  if (input.season.endsOn && input.season.endsOn < input.season.startsOn) throw new ActionError(400, 'The season ends before it starts.');
  const all = input.divisions.flatMap((d) => d.teams.map((t) => t.teamId ?? t.name.toLowerCase()));
  if (new Set(all).size !== all.length) throw new ActionError(400, 'A team can only be in one division.');
  if (input.divisions.length > 1 && input.divisions.some((d) => !d.name)) throw new ActionError(400, 'Name each division.');
  await requireCanRun(svc, input.orgId, 'run a league', { now });
  let host: Record<string, unknown> = {};
  if (input.orgId) {
    const { data: staff } = await svc.from('org_staff').select('role').eq('org_id', input.orgId).eq('user_id', userId).maybeSingle();
    if (!['director', 'admin'].includes((staff as { role?: string } | null)?.role ?? '')) throw new ActionError(403, 'Only directors and admins can create a league for this organisation.');
    const { data: org } = await svc.from('organisations').select('name,logo_url,website,review_status').eq('id', input.orgId).maybeSingle();
    const o = org as { name: string; logo_url: string | null; website: string | null; review_status: string } | null;
    if (o?.review_status !== 'approved') throw new ActionError(403, 'Chabuka is still checking this organisation. Its leagues open once it is approved.');
    host = { org_id: input.orgId, host_name: o.name, host_logo_url: o.logo_url, host_website: o.website };
  }
  const leagueId = crypto.randomUUID();
  const at = now.toISOString();
  const { error } = await svc.from('leagues').insert({
    id: leagueId,
    name: input.name,
    sport_id: input.sportId,
    area: input.area || null,
    description: input.description || null,
    org_id: input.orgId ?? null,
    visibility: input.visibility,
    created_by: userId,
    created_at: at,
  });
  if (error) throw new ActionError(500, 'Could not make the league. Try again.');
  try {
    await insertAll(svc, 'league_admins', [{ league_id: leagueId, user_id: userId, role: 'organiser', created_at: at }], 'Could not make the league. Try again.');
    const { seasonId, competitionIds } = await makeSeason(svc, userId, { id: leagueId, name: input.name, sport_id: input.sportId, area: input.area || null, visibility: input.visibility }, input.season, input.divisions.map((d, i) => ({ name: d.name || null, rank: i + 1, teams: d.teams, settings: { format: input.legs === 2 ? 'double_round_robin' : 'round_robin', points_win: input.pointsWin, points_draw: input.pointsDraw, points_loss: input.pointsLoss, ...host } })), now);
    // Whoever runs a league hears about it like any follower.
    await svc.from('user_follows').upsert({ user_id: userId, subject_type: 'league', subject_id: leagueId, created_at: at }, { onConflict: 'user_id,subject_type,subject_id', ignoreDuplicates: true });
    return { leagueId, seasonId, competitionIds };
  } catch (err) {
    // Nothing half-made is left behind. Teams it had just listed go with it.
    const { data: comps } = await svc.from('competitions').select('id').eq('league_id', leagueId);
    const ids = ((comps ?? []) as { id: string }[]).map((c) => c.id);
    if (ids.length) await svc.from('competitions').delete().in('id', ids);
    await svc.from('teams').delete().eq('created_by', userId).eq('listed_at', at);
    await svc.from('leagues').delete().eq('id', leagueId);
    throw err;
  }
}

interface NewDivision {
  name: string | null;
  rank: number;
  teams: { name: string; teamId?: string }[];
  settings: Record<string, unknown>;
}

async function makeSeason(
  svc: SupabaseClient,
  userId: string,
  league: { id: string; name: string; sport_id: string; area: string | null; visibility: string },
  season: { label: string; startsOn: string; endsOn?: string | null },
  divisions: NewDivision[],
  now: Date,
): Promise<{ seasonId: string; competitionIds: string[] }> {
  if ((await seasonsOf(svc, league.id)).some((s) => s.label.toLowerCase() === season.label.toLowerCase())) throw new ActionError(409, `This league already has a season called ${season.label}.`);
  const seasonId = crypto.randomUUID();
  const at = now.toISOString();
  const { error } = await svc.from('league_seasons').insert({ id: seasonId, league_id: league.id, label: season.label, starts_on: season.startsOn, ends_on: season.endsOn ?? null, status: 'open', created_at: at });
  if (error) throw new ActionError(500, 'Could not make the season. Try again.');
  const competitionIds: string[] = [];
  for (const d of divisions) {
    const id = crypto.randomUUID();
    const row = {
      id,
      organiser_id: userId,
      sport_id: league.sport_id,
      name: compName(league.name, season.label, d.name),
      kind: 'league',
      category: 'community',
      area: league.area,
      starts_on: season.startsOn,
      ends_on: season.endsOn ?? null,
      max_entries: MAX_TEAMS,
      status: 'registration',
      requires_approval: true,
      registration_questions: [],
      visibility: league.visibility,
      ...d.settings,
      league_id: league.id,
      league_season_id: seasonId,
      division_name: d.name,
      division_rank: d.rank,
    };
    const { error: cErr } = await svc.from('competitions').insert(row);
    if (cErr) throw new ActionError(500, 'Could not make the season. Try again.');
    competitionIds.push(id);
    await enterTeams(svc, userId, row as never, d.teams, now);
  }
  return { seasonId, competitionIds };
}

export async function updateLeague(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = updateLeagueSchema.parse(raw);
  const league = await loadLeague(svc, input.leagueId);
  await requireRole(svc, league.id, userId);
  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) patch['name'] = input.name;
  if (input.area !== undefined) patch['area'] = input.area || null;
  if (input.description !== undefined) patch['description'] = input.description || null;
  if (input.logoUrl !== undefined) patch['logo_url'] = input.logoUrl;
  if (input.visibility !== undefined) patch['visibility'] = input.visibility;
  if (!Object.keys(patch).length) return { state: 'saved' as const };
  const { error } = await svc.from('leagues').update(patch).eq('id', league.id);
  if (error) throw new ActionError(500, 'Could not save. Try again.');
  if (input.name !== undefined || input.visibility !== undefined) {
    for (const s of await seasonsOf(svc, league.id)) {
      for (const c of await divisionsOf(svc, s.id)) {
        const change: Record<string, unknown> = {};
        // Past seasons keep the name they were played under.
        if (input.name !== undefined && s.status === 'open') change['name'] = compName(input.name, s.label, c.division_name);
        if (input.visibility !== undefined) change['visibility'] = input.visibility;
        if (Object.keys(change).length) await svc.from('competitions').update(change).eq('id', c.id);
      }
    }
  }
  return { state: 'saved' as const };
}

// --- Teams joining and leaving -------------------------------------------------------------------------------------------

const legsOf = (c: Competition): 1 | 2 => (c.format === 'double_round_robin' ? 2 : 1);
const homeAway = (f: Fixture[]) => f.filter((x) => x.status !== 'cancelled' && x.home_team_id && x.away_team_id).map((x) => ({ home: x.home_team_id as string, away: x.away_team_id as string }));
const lastRound = (f: Fixture[]) => f.reduce((m, x) => Math.max(m, x.round ?? 0), 0);

async function requireLeagueKind(svc: SupabaseClient, competitionId: string, userId: string): Promise<Competition> {
  const c = await loadCompetitionV2(svc, competitionId);
  await requireOrganiser(svc, c, userId);
  if (c.kind !== 'league') throw new ActionError(409, 'This works in leagues only.');
  if (c.status === 'cancelled') throw new ActionError(409, 'This league was cancelled.');
  if (c.status === 'finished') throw new ActionError(409, 'This season is closed.');
  return c;
}

/** Adds a team at any point. Once the league is running it also gets its games against everyone else. */
export async function addLeagueTeam(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = addLeagueTeamSchema.parse(raw);
  const now = deps.now ?? new Date();
  const c = await requireLeagueKind(svc, input.competitionId, userId);
  const entries = await entriesOf(svc, c.id);
  if (entries.filter((e) => e.status === 'approved' || e.status === 'pending').length >= MAX_TEAMS) throw new ActionError(409, `A division can have ${MAX_TEAMS} teams.`);
  if (input.teamId && c.league_season_id) {
    for (const d of await divisionsOf(svc, c.league_season_id)) {
      if (d.id !== c.id && (await entriesOf(svc, d.id)).some((e) => e.team_id === input.teamId && isIn(e))) throw new ActionError(409, `This team is already in ${d.division_name ?? d.name}.`);
    }
  }
  const before = input.teamId ? entries.find((e) => e.team_id === input.teamId) : undefined;
  if (!input.teamId && input.name) {
    const here = await teamsById(svc, entries.filter(isIn).map((e) => e.team_id));
    const wanted = input.name.trim().toLowerCase();
    if ([...here.values()].some((t) => t.name.trim().toLowerCase() === wanted)) throw new ActionError(409, 'A team with this name is already here.');
  }
  let teamId: string;
  if (before) {
    if (isIn(before)) throw new ActionError(409, 'This team is already in the league.');
    teamId = before.team_id;
    await svc.from('competition_entries').update({ status: 'approved', decided_at: now.toISOString(), left_at: null, left_mode: null }).eq('competition_id', c.id).eq('team_id', teamId).neq('status', 'approved');
  } else {
    teamId = (await enterTeams(svc, userId, { ...c, area: c.area ?? null }, [{ name: input.name, teamId: input.teamId }], now))[0]!;
  }
  let games = 0;
  if (c.status === 'live' && input.makeFixtures) {
    const fixtures = await fixturesOf(svc, c.id);
    const others = entries.filter((e) => isIn(e) && !leftOf(e)).map((e) => e.team_id).filter((t) => t !== teamId);
    const pairs = missingPairs([teamId, ...others], homeAway(fixtures), legsOf(c)).filter((p) => p.home === teamId || p.away === teamId);
    await addFixtures(svc, c, intoRounds(pairs, lastRound(fixtures) + 1));
    games = pairs.length;
  }
  const claimed = (await leadersOf(svc, [teamId])).length > 0;
  return { teamId, games, claimUrl: claimed ? null : (await captainClaimLink(svc, userId, teamId, c.id)).url };
}

const leftOf = (e: unknown) => (e as { left_at?: string | null }).left_at ?? null;

async function addFixtures(svc: SupabaseClient, c: Competition, pairs: { round: number; home: string; away: string }[]): Promise<void> {
  const at = new Date().toISOString();
  await insertAll(svc, 'fixtures', pairs.map((p) => ({ id: crypto.randomUUID(), competition_id: c.id, stage: 'league', status: 'scheduled', round: p.round, leg: 1, home_team_id: p.home, away_team_id: p.away, created_at: at })), 'Could not create the fixtures.');
}

/** Makes every game that is still missing, whether nothing has been played yet or half the season has. */
export async function fillFixtures(svc: SupabaseClient, userId: string, raw: unknown) {
  const { competitionId } = z.object({ competitionId: uuid }).parse(raw);
  const c = await requireLeagueKind(svc, competitionId, userId);
  if ((await adjustmentsOf(svc, c.id)).some((a) => (a.played ?? 0) > 0)) throw new ActionError(409, 'The table was entered as totals, so Chabuka can’t tell which games are left. Paste the remaining fixtures instead.');
  const teams = (await entriesOf(svc, c.id)).filter((e) => isIn(e) && !leftOf(e)).map((e) => e.team_id);
  if (teams.length < 2) throw new ActionError(409, 'Add at least two teams first.');
  const fixtures = await fixturesOf(svc, c.id);
  // A fresh start shuffles, so the first round isn't always the top of the pasted list.
  const order = fixtures.length ? teams : shuffled(teams);
  const { leagueRounds } = await import('@chabuka/shared');
  const pairs = fixtures.length
    ? intoRounds(missingPairs(order, homeAway(fixtures), legsOf(c)), lastRound(fixtures) + 1)
    : leagueRounds(order, legsOf(c)).map((p) => ({ round: p.round, home: p.home, away: p.away }));
  if (pairs.length) await addFixtures(svc, c, pairs);
  await goLive(svc, c, userId);
  return { fixtures: pairs.length };
}

function shuffled<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0]! % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

async function goLive(svc: SupabaseClient, c: Competition, userId: string): Promise<void> {
  if (c.status !== 'registration') return;
  // The key makes a league start once, however many ways it was set going at the same moment.
  await commit(svc, {
    event: { entity: 'competitions', entity_id: c.id, type: 'start', actor_id: userId, key: `start:${c.id}`, data: { teams: (await entriesOf(svc, c.id)).filter(isIn).map((e) => e.team_id) } },
    writes: [{ op: 'update', table: 'competitions', where: { id: c.id, status: 'registration' }, set: { status: 'live' } }],
  });
}

/** A team leaves part-way: its results come out of the table, or the games it had left go to its opponents. All of it is one change. */
export async function leaveLeague(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = leaveLeagueSchema.parse(raw);
  return change(async () => {
    const version = await versionOf(svc, 'competitions', input.competitionId);
    const c = await requireLeagueKind(svc, input.competitionId, userId);
    const at = (deps.now ?? new Date()).toISOString();
    const entries = await entriesOf(svc, c.id);
    const entry = entries.find((e) => e.team_id === input.teamId && isIn(e));
    if (!entry || leftOf(entry)) throw new ActionError(404, 'That team is not in this league.');
    const open = (await fixturesOf(svc, c.id)).filter((f) => (f.home_team_id === input.teamId || f.away_team_id === input.teamId) && f.status !== 'finished' && f.status !== 'cancelled');
    const gone = new Set(entries.filter((e) => leftOf(e)).map((e) => e.team_id));
    const { data: t } = await svc.from('teams').select('name').eq('id', input.teamId).maybeSingle();
    const teamName = (t as { name?: string } | null)?.name ?? 'The team';
    const note = `${teamName} left the league`.slice(0, 200);
    // Before a ball is kicked there is nothing to give away.
    const mode = c.status === 'registration' ? 'void' : input.mode;
    const noGame = (f: Fixture) => {
      const other = (f.home_team_id === input.teamId ? f.away_team_id : f.home_team_id) as string | null;
      return mode === 'void' || !other || gone.has(other);
    };
    const off = open.filter(noGame);
    const given = open.filter((f) => !noGame(f));
    const writes: Write[] = off.length ? await closeMatchesOf(svc, c.id, note, off.map((f) => f.id)) : [];
    for (const f of given) {
      const homeWins = f.home_team_id !== input.teamId;
      writes.push({
        op: 'update',
        table: 'fixtures',
        // Someone entering its result this minute wins: this is worked out again with that game no longer open.
        where: { id: f.id, status: f.status },
        set: { status: 'finished', home_score: homeWins ? input.walkoverScore : 0, away_score: homeWins ? 0 : input.walkoverScore, result_kind: 'walkover', result_note: note },
        expect: 1,
      });
    }
    if (given.length) writes.push({ op: 'update', table: 'scoreboards', where: { fixture_id: given.map((f) => f.id), closed_reason: null }, set: { status: 'ended', ended_at: at, closed_reason: 'awarded', result_posted: true } });
    writes.push({
      op: 'update',
      table: 'competition_entries',
      where: { competition_id: c.id, team_id: input.teamId },
      set: mode === 'void' ? { status: 'withdrawn', left_at: at, left_mode: 'void' } : { left_at: at, left_mode: 'walkover' },
      expect: 1,
    });
    const affected = [...new Set(open.flatMap((f) => [f.home_team_id, f.away_team_id]).filter((x): x is string => !!x))];
    await commit(svc, {
      checks: [{ table: 'competitions', id: c.id, version, touch: true }],
      event: { entity: 'competitions', entity_id: c.id, type: 'team_left', actor_id: userId, data: { teamId: input.teamId, teamName, mode, teams: affected } },
      writes,
    });
    return { games: open.length, mode };
  });
}

follows('competitions:team_left', [
  {
    name: 'people',
    run: async (svc, e) => {
      const c = await loadCompetitionV2(svc, e.entity_id);
      const people = await membersOfTeams(svc, (e.data['teams'] as string[] | undefined) ?? []);
      await notifyUsers(people.filter((u) => u !== e.actor_id), 'team_left_league', { competitionId: c.id, name: c.name, teamName: e.data['teamName'], mode: e.data['mode'] });
    },
  },
]);

// --- Results and corrections ------------------------------------------------------------------------------------------------

/** Pasted fixtures and results. The same game given twice updates the one that is there; nobody is alerted about old results. */
export async function addGames(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = addGamesSchema.parse(raw);
  const { out, c } = await change(async () => {
    const version = await versionOf(svc, 'competitions', input.competitionId);
    const c = await requireLeagueKind(svc, input.competitionId, userId);
    const inLeague = new Set((await entriesOf(svc, c.id)).filter(isIn).map((e) => e.team_id));
    const fixtures = await fixturesOf(svc, c.id);
    const used = new Set<string>();
    const day = (iso: string | null | undefined) => (iso ? new Date(iso).toISOString().slice(0, 10) : null);
    const fresh: { home: string; away: string; row: Record<string, unknown>; round: number | null }[] = [];
    const writes: Write[] = [];
    const scoredNow: string[] = [];
    let updated = 0;
    let skipped = 0;
    const at = new Date().toISOString();
    for (const g of input.games) {
      if (g.homeTeamId === g.awayTeamId) throw new ActionError(400, 'A team cannot play itself.');
      if (!inLeague.has(g.homeTeamId) || !inLeague.has(g.awayTeamId)) throw new ActionError(409, 'One of these teams is not in this league.');
      const scored = g.homeScore != null && g.awayScore != null;
      const same = fixtures.filter((f) => f.home_team_id === g.homeTeamId && f.away_team_id === g.awayTeamId && f.status !== 'cancelled' && !used.has(f.id));
      const open = same.find((f) => f.status !== 'finished');
      if (open) {
        used.add(open.id);
        writes.push({
          op: 'update',
          table: 'fixtures',
          where: { id: open.id, status: open.status },
          set: { ...(scored ? { status: 'finished', home_score: g.homeScore, away_score: g.awayScore, result_kind: 'played' } : {}), ...(g.startsAt ? { starts_at: g.startsAt } : {}) },
          expect: 1,
        });
        if (scored) scoredNow.push(open.id);
        updated += 1;
        continue;
      }
      // Already played: only a different date makes it another game.
      const done = same.find((f) => !g.startsAt || !f.starts_at || day(f.starts_at) === day(g.startsAt));
      if (done) {
        used.add(done.id);
        skipped += 1;
        continue;
      }
      fresh.push({
        home: g.homeTeamId,
        away: g.awayTeamId,
        round: g.round ?? null,
        row: { id: crypto.randomUUID(), competition_id: c.id, stage: 'league', leg: 1, home_team_id: g.homeTeamId, away_team_id: g.awayTeamId, starts_at: g.startsAt ?? null, status: scored ? 'finished' : 'scheduled', home_score: scored ? g.homeScore : null, away_score: scored ? g.awayScore : null, created_at: at },
      });
    }
    if (scoredNow.length) writes.push({ op: 'update', table: 'scoreboards', where: { fixture_id: scoredNow, closed_reason: null }, set: { status: 'ended', ended_at: at, closed_reason: 'manual_result', result_posted: true } });
    const noRound = fresh.filter((f) => f.round === null);
    // Kept in the order given; each game gets the first round where both teams are free.
    const placed = new Map(intoRoundsInOrder(noRound, lastRound(fixtures) + 1).map((r) => [r.id, r.round]));
    writes.push({ op: 'insert', table: 'fixtures', rows: fresh.map((f) => ({ ...f.row, round: f.round ?? placed.get(String(f.row['id'])) ?? 1 })) });
    // The touch means the same list pasted twice at once is added once.
    await commit(svc, {
      checks: [{ table: 'competitions', id: c.id, version, touch: true }],
      event: { entity: 'competitions', entity_id: c.id, type: 'games_added', actor_id: userId, data: { added: fresh.length, updated, skipped } },
      writes,
    });
    return { out: { added: fresh.length, updated, skipped }, c };
  });
  await goLive(svc, c, userId);
  return out;
}

function intoRoundsInOrder(games: { home: string; away: string; row: Record<string, unknown> }[], first: number): { id: string; round: number }[] {
  const rounds: Set<string>[] = [];
  return games.map((g) => {
    let i = rounds.findIndex((r) => !r.has(g.home) && !r.has(g.away));
    if (i === -1) i = rounds.push(new Set()) - 1;
    rounds[i]!.add(g.home).add(g.away);
    return { id: String(g.row['id']), round: first + i };
  });
}

/** The table as it stands today, for a league that moves here part-way. Replaces totals given before. */
export async function openingTable(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = openingTableSchema.parse(raw);
  const c = await requireLeagueKind(svc, input.competitionId, userId);
  const inLeague = new Set((await entriesOf(svc, c.id)).filter(isIn).map((e) => e.team_id));
  if (new Set(input.rows.map((r) => r.teamId)).size !== input.rows.length) throw new ActionError(400, 'A team is in the table twice.');
  for (const r of input.rows) {
    if (!inLeague.has(r.teamId)) throw new ActionError(409, 'One of these teams is not in this league.');
    if (r.won + r.drawn + r.lost !== r.played) throw new ActionError(400, 'Wins, draws and losses must add up to the games played.');
  }
  await svc.from('table_adjustments').delete().eq('competition_id', c.id).eq('kind', 'opening');
  const at = new Date().toISOString();
  await insertAll(svc, 'table_adjustments', input.rows.map((r) => ({ id: crypto.randomUUID(), competition_id: c.id, team_id: r.teamId, kind: 'opening', played: r.played, won: r.won, drawn: r.drawn, lost: r.lost, goals_for: r.goalsFor, goals_against: r.goalsAgainst, points: r.points, created_by: userId, created_at: at })), 'Could not save the table. Try again.');
  await goLive(svc, c, userId);
  return { teams: input.rows.length };
}

export async function adjustPoints(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = adjustPointsSchema.parse(raw);
  const c = await loadCompetitionV2(svc, input.competitionId);
  await requireOrganiser(svc, c, userId);
  if (!(await entriesOf(svc, c.id)).some((e) => e.team_id === input.teamId && isIn(e))) throw new ActionError(404, 'That team is not in this competition.');
  await insertAll(svc, 'table_adjustments', [{ id: crypto.randomUUID(), competition_id: c.id, team_id: input.teamId, kind: 'points', played: 0, won: 0, drawn: 0, lost: 0, goals_for: 0, goals_against: 0, points: input.points, reason: input.reason, created_by: userId, created_at: new Date().toISOString() }], 'Could not save. Try again.');
  await recrown(svc, c.id);
  const { data: t } = await svc.from('teams').select('name').eq('id', input.teamId).maybeSingle();
  await notifyUsers((await leadersOf(svc, [input.teamId])).filter((u) => u !== userId), 'points_adjusted', { competitionId: c.id, name: c.name, teamName: (t as { name?: string } | null)?.name ?? 'Your team', points: input.points, reason: input.reason });
  return { state: 'saved' as const };
}

export async function removeAdjustment(svc: SupabaseClient, userId: string, raw: unknown) {
  const { adjustmentId } = z.object({ adjustmentId: uuid }).parse(raw);
  const { data } = await svc.from('table_adjustments').select('id,competition_id').eq('id', adjustmentId).maybeSingle();
  if (!data) throw new ActionError(404, 'Already removed.');
  const competitionId = (data as { competition_id: string }).competition_id;
  await requireOrganiser(svc, await loadCompetitionV2(svc, competitionId), userId);
  await svc.from('table_adjustments').delete().eq('id', adjustmentId);
  await recrown(svc, competitionId);
  return { state: 'removed' as const };
}

/** A result that wasn't played out: a walkover, an abandoned game, or a decision by the organiser. No ratings or player records move. */
export async function awardResult(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = awardResultSchema.parse(raw);
  const f = await loadFixtureV2(svc, input.fixtureId);
  const c = await loadCompetitionV2(svc, f.competition_id);
  await requireOrganiser(svc, c, userId);
  if (c.status === 'registration') throw new ActionError(409, 'This competition is not running.');
  if (input.homeScore === input.awayScore && (f.stage === 'knockout' || input.kind === 'walkover')) throw new ActionError(400, 'This game needs a winner.');
  await recordFixture(svc, userId, f.id, { home: input.homeScore, away: input.awayScore, source: 'manual', kind: input.kind, note: input.note || null, replace: true });
  return { state: 'final' as const };
}

/** What a win, draw and loss are worth, and anything on top. The tables are worked out afresh from every result. */
export async function setPoints(svc: SupabaseClient, userId: string, raw: unknown) {
  const { competitionId, everyDivision, win, draw, loss, ...extra } = setExtraPointsSchema.parse(raw);
  const c = await loadCompetitionV2(svc, competitionId);
  await requireOrganiser(svc, c, userId);
  if (c.status === 'finished') throw new ActionError(409, 'This season is closed, so its points stay as they were.');
  if (c.status === 'cancelled') throw new ActionError(409, 'This competition was cancelled.');
  const ids = everyDivision && c.league_season_id ? (await divisionsOf(svc, c.league_season_id)).map((d) => d.id) : [c.id];
  const some = extra.perScore || extra.cleanWin || extra.closeLoss || extra.forfeitPenalty;
  const { error } = await svc.from('competitions').update({ points_win: win, points_draw: draw, points_loss: loss, points_extra: some ? extra : null }).in('id', ids);
  if (error) throw new ActionError(500, 'Could not save. Try again.');
  return { state: 'saved' as const, divisions: ids.length };
}

/** Squad size, lock date, transfer windows and how many teams one player may be in. Applies to one division's season. */
export async function setSquadRules(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = squadRulesSchema.parse(raw);
  const c = await loadCompetitionV2(svc, input.competitionId);
  await requireOrganiser(svc, c, userId);
  if (input.minSquad && input.maxSquad && input.minSquad > input.maxSquad) throw new ActionError(400, 'The smallest squad is bigger than the largest.');
  if (input.windows?.some((w) => w.to < w.from)) throw new ActionError(400, 'A transfer window ends before it starts.');
  const rules: Record<string, unknown> = { ...((c.rules ?? {}) as Record<string, unknown>) };
  for (const k of ['minSquad', 'maxSquad', 'squadLockAt', 'maxTeamsPerPlayer', 'windows'] as const) {
    const v = input[k];
    if (v === undefined) continue;
    if (v === null || (Array.isArray(v) && !v.length)) delete rules[k];
    else rules[k] = v;
  }
  const { error } = await svc.from('competitions').update({ rules: Object.keys(rules).length ? rules : null }).eq('id', c.id);
  if (error) throw new ActionError(500, 'Could not save. Try again.');
  return { state: 'saved' as const };
}

// --- Seasons --------------------------------------------------------------------------------------------------------------------

/** Who plays where next season, going by this season's tables. The organiser can change any of it. */
export async function nextSeasonPlan(svc: SupabaseClient, userId: string, leagueId: string, seasonId: string, move: number) {
  await requireRole(svc, leagueId, userId);
  const season = (await seasonsOf(svc, leagueId)).find((s) => s.id === seasonId);
  if (!season) throw new ActionError(404, 'Season not found.');
  const comps = await divisionsOf(svc, seasonId);
  // A team that left is not offered for next season.
  const tables = await Promise.all(comps.map(async (c) => {
    const gone = new Set((await entriesOf(svc, c.id)).filter((e) => !!leftOf(e)).map((e) => e.team_id));
    return { name: c.division_name ?? null, rank: c.division_rank ?? 1, table: (await divisionTable(svc, c)).filter((r) => !gone.has(r.teamId)) };
  }));
  const next = nextDivisions(tables, Math.max(0, Math.min(5, Math.floor(move) || 0)));
  const names = await teamsById(svc, next.flatMap((d) => d.teams.map((t) => t.teamId)));
  return { from: { id: season.id, label: season.label }, divisions: next.map((d) => ({ name: d.name, rank: d.rank, teams: d.teams.map((t) => ({ ...t, name: names.get(t.teamId)?.name ?? 'Team' })) })) };
}

export async function startNextSeason(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = nextSeasonSchema.parse(raw);
  const now = deps.now ?? new Date();
  const league = await loadLeague(svc, input.leagueId);
  await requireRole(svc, league.id, userId);
  await requireCanRun(svc, league.org_id, 'run another season', { now });
  if (input.endsOn && input.endsOn < input.startsOn) throw new ActionError(400, 'The season ends before it starts.');
  if (!(await seasonsOf(svc, league.id)).some((s) => s.id === input.fromSeasonId)) throw new ActionError(404, 'Season not found.');
  const all = input.divisions.flatMap((d) => d.teamIds);
  if (new Set(all).size !== all.length) throw new ActionError(400, 'A team can only be in one division.');
  const before = await divisionsOf(svc, input.fromSeasonId);
  const divisions = input.divisions.map((d) => {
    const old = before.find((c) => (c.division_rank ?? 1) === d.rank) ?? before[before.length - 1];
    // The same rules carry on, except dates that belonged to the old season.
    const rules = { ...((old?.rules ?? {}) as Record<string, unknown>) };
    delete rules['squadLockAt'];
    delete rules['windows'];
    return {
      name: d.name || null,
      rank: d.rank,
      teams: d.teamIds.map((teamId) => ({ name: '', teamId })),
      settings: old
        ? { format: old.format, points_win: old.points_win, points_draw: old.points_draw, points_loss: old.points_loss, points_extra: old.points_extra ?? null, ties: old.ties ?? null, tie_rules: old.tie_rules ?? null, tiebreak_order: old.tiebreak_order ?? null, category: old.category, org_id: league.org_id, host_name: old.host_name ?? null, host_logo_url: old.host_logo_url ?? null, host_website: old.host_website ?? null, rules: Object.keys(rules).length ? rules : null }
        : { format: 'double_round_robin' },
    };
  });
  return await makeSeason(svc, userId, league, input, divisions, now);
}

/** Closes a season: tables are final and the top team of the top division is champion. Closing again after a correction works it out afresh. */
export async function closeSeason(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ seasonId: uuid, unplayed: z.enum(['refuse', 'cancel']).default('refuse') }).parse(raw);
  const { data } = await svc.from('league_seasons').select('*').eq('id', input.seasonId).maybeSingle();
  const season = data as SeasonRow | null;
  if (!season) throw new ActionError(404, 'Season not found.');
  const league = await loadLeague(svc, season.league_id);
  await requireRole(svc, league.id, userId);
  return change(async () => {
    const comps = await divisionsOf(svc, season.id);
    const checks = await Promise.all(comps.map(async (c) => ({ table: 'competitions', id: c.id, version: await versionOf(svc, 'competitions', c.id), touch: true })));
    const open: Fixture[] = [];
    const writes: Write[] = [];
    for (const c of comps) {
      const mine = (await fixturesOf(svc, c.id)).filter((f) => f.status !== 'finished' && f.status !== 'cancelled');
      open.push(...mine);
      if (mine.length) writes.push(...(await closeMatchesOf(svc, c.id, 'Not played before the season closed')));
    }
    if (open.length && input.unplayed === 'refuse') throw new ActionError(409, `${open.length} ${open.length === 1 ? 'game has' : 'games have'} no result yet.`);
    let champion: { id: string; name: string } | null = null;
    const top = comps[0];
    if (top) {
      // Games called off count for nothing, so the table is the same before and after they are.
      const first = (await divisionTable(svc, top)).find((r) => r.played > 0);
      if (first) champion = { id: first.teamId, name: (await teamsById(svc, [first.teamId])).get(first.teamId)?.name ?? 'Team' };
    }
    const crowned = champion && top && (season.champion_team_id !== champion.id || season.status !== 'finished') ? { teamId: champion.id, competitionId: top.id, name: top.name } : null;
    for (const c of comps) writes.push({ op: 'update', table: 'competitions', where: { id: c.id }, set: { status: 'finished' } });
    writes.push({ op: 'update', table: 'league_seasons', where: { id: season.id }, set: { status: 'finished', champion_team_id: champion?.id ?? null, champion_name: champion?.name ?? null }, expect: 1 });
    await commit(svc, {
      checks,
      event: { entity: 'league_seasons', entity_id: season.id, type: 'close', actor_id: userId, data: { leagueId: league.id, cancelled: open.length, champion: champion?.name ?? null, ...(crowned ? { crowned } : {}) } },
      writes,
    });
    return { state: 'finished' as const, champion: champion?.name ?? null };
  });
}

/**
 * A score or a points change after a season closed can change who finished top: the champion is worked out again, and a new
 * one is told.
 */
export async function recrown(svc: SupabaseClient, competitionId: string): Promise<void> {
  const { data: c } = await svc.from('competitions').select('league_season_id').eq('id', competitionId).maybeSingle();
  const seasonId = (c as { league_season_id?: string | null } | null)?.league_season_id;
  if (!seasonId) return;
  await change(async () => {
    const { data } = await svc.from('league_seasons').select('*').eq('id', seasonId).maybeSingle();
    const season = data as SeasonRow | null;
    if (!season || season.status !== 'finished') return;
    const top = (await divisionsOf(svc, season.id))[0];
    if (!top) return;
    const first = (await divisionTable(svc, top)).find((r) => r.played > 0);
    if (!first || first.teamId === season.champion_team_id) return;
    const name = (await teamsById(svc, [first.teamId])).get(first.teamId)?.name ?? 'Team';
    await commit(svc, {
      checks: [{ table: 'competitions', id: top.id, version: await versionOf(svc, 'competitions', top.id), touch: true }],
      event: { entity: 'league_seasons', entity_id: season.id, type: 'close', actor_id: null, data: { leagueId: season.league_id, champion: name, crowned: { teamId: first.teamId, competitionId: top.id, name: top.name } } },
      writes: [{ op: 'update', table: 'league_seasons', where: { id: season.id }, set: { champion_team_id: first.teamId, champion_name: name }, expect: 1 }],
    });
  });
}

follows('fixtures:correct', [
  {
    name: 'champion',
    run: async (svc, e) => {
      const { data } = await svc.from('fixtures').select('competition_id').eq('id', e.entity_id).maybeSingle();
      if (data) await recrown(svc, (data as { competition_id: string }).competition_id);
    },
  },
]);

follows('league_seasons:close', [
  {
    name: 'people',
    run: async (svc, e) => {
      const c = e.data['crowned'] as { teamId: string; competitionId: string; name: string } | undefined;
      if (c) await notifyUsers(await membersOfTeams(svc, [c.teamId]), 'competition_won', { competitionId: c.competitionId, name: c.name });
    },
  },
]);

// --- What people see --------------------------------------------------------------------------------------------------------------

interface TeamLite {
  id: string;
  name: string;
  logoUrl: string | null;
  colour: string | null;
}
async function teamsById(svc: SupabaseClient, ids: string[]): Promise<Map<string, TeamLite>> {
  const unique = [...new Set(ids)];
  const { data } = unique.length ? await svc.from('teams').select('id,name,logo_url,kit_colour').in('id', unique) : { data: [] };
  return new Map(((data ?? []) as { id: string; name: string; logo_url: string | null; kit_colour: string | null }[]).map((t) => [t.id, { id: t.id, name: t.name, logoUrl: t.logo_url ?? null, colour: t.kit_colour ?? null }]));
}

const fixtureView = (f: Fixture) => ({
  id: f.id,
  competitionId: f.competition_id,
  round: f.round ?? null,
  homeTeamId: f.home_team_id ?? null,
  awayTeamId: f.away_team_id ?? null,
  homeScore: f.home_score ?? null,
  awayScore: f.away_score ?? null,
  status: f.status as string,
  startsAt: f.starts_at ?? null,
  venue: f.venue_name ?? null,
  resultKind: f.result_kind ?? 'played',
  move: f.move_request ? { side: f.move_request.side, startsAt: f.move_request.startsAt } : null,
  note: f.result_note ?? null,
});

/** A private league is seen by the people who run it and the teams in it. */
async function mayView(svc: SupabaseClient, league: LeagueRow, userId: string | null): Promise<boolean> {
  if (league.visibility === 'public') return true;
  if (!userId) return false;
  if (await leagueRole(svc, league.id, userId)) return true;
  const { data: comps } = await svc.from('competitions').select('id').eq('league_id', league.id);
  const ids = ((comps ?? []) as { id: string }[]).map((c) => c.id);
  if (!ids.length) return false;
  const { data: ents } = await svc.from('competition_entries').select('team_id,status').in('competition_id', ids);
  const teams = ((ents ?? []) as { team_id: string; status: string }[]).filter((e) => e.status === 'approved').map((e) => e.team_id);
  return (await membersOfTeams(svc, teams)).includes(userId);
}

/** A league's page: one season's tables and games, and every season and champion it has had. Team names only, never players. */
export async function leagueView(svc: SupabaseClient, userId: string | null, leagueId: string, seasonId?: string | null, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const league = await loadLeague(svc, leagueId);
  if (!(await mayView(svc, league, userId))) throw new ActionError(404, 'This league is not public.');
  const seasons = await seasonsOf(svc, league.id);
  const season = seasons.find((s) => s.id === seasonId) ?? currentSeason(seasons, now.toISOString().slice(0, 10));
  const comps = season ? await divisionsOf(svc, season.id) : [];
  const [{ data: sport }, { data: followers }, { data: org }] = await Promise.all([
    svc.from('sports').select('name').eq('id', league.sport_id).maybeSingle(),
    svc.from('user_follows').select('user_id').eq('subject_type', 'league').eq('subject_id', league.id),
    league.org_id ? svc.from('organisations').select('id,name,review_status').eq('id', league.org_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const divisions = await Promise.all(
    comps.map(async (c) => {
      const [fixtures, adjustments] = await Promise.all([fixturesOf(svc, c.id), adjustmentsOf(svc, c.id)]);
      return {
        id: c.id,
        name: c.division_name ?? null,
        rank: c.division_rank ?? 1,
        status: c.status as string,
        table: await divisionTable(svc, c, { fixtures, adjustments }),
        points: pointsRuleOf(c),
        unit: scoreUnit(c, standingsProfile((sport as { name?: string } | null)?.name).unit),
        showPlayers: !!c.ties && tieRulesOf(c.tie_rules).showPlayers,
        // A deduction is public with its reason; carried-over totals need no explaining.
        corrections: (adjustments as (TableAdjustment & { id?: string; kind?: string; reason?: string | null })[]).filter((a) => a.kind === 'points').map((a) => ({ id: a.id ?? '', teamId: a.team_id, points: a.points ?? 0, reason: a.reason ?? '' })),
        fixtures: fixtures.filter((f) => f.status !== 'cancelled').map(fixtureView).sort((a, b) => (a.round ?? 0) - (b.round ?? 0) || (a.startsAt ?? '9').localeCompare(b.startsAt ?? '9')),
      };
    }),
  );
  const teams = await teamsById(svc, divisions.flatMap((d) => [...d.table.map((r) => r.teamId), ...d.fixtures.flatMap((f) => [f.homeTeamId, f.awayTeamId]).filter((x): x is string => !!x)]));
  const o = org as { id: string; name: string; review_status: string } | null;
  return {
    league: { id: league.id, name: league.name, area: league.area, description: league.description, logoUrl: league.logo_url, visibility: league.visibility, sportId: league.sport_id, sport: (sport as { name?: string } | null)?.name ?? null, org: o?.review_status === 'approved' ? { id: o.id, name: o.name } : null },
    seasons: seasons.map((s) => ({ id: s.id, label: s.label, startsOn: s.starts_on, endsOn: s.ends_on, status: s.status, champion: s.champion_name ?? null, championTeamId: s.champion_team_id ?? null })),
    seasonId: season?.id ?? null,
    divisions,
    teams: [...teams.values()],
    followers: ((followers ?? []) as unknown[]).length,
    timeZone: zoneOr(league.time_zone),
    role: userId ? await leagueRole(svc, league.id, userId) : null,
  };
}

/** Every season added together, whichever division a team was in. */
export async function allTimeTable(svc: SupabaseClient, userId: string | null, leagueId: string) {
  const league = await loadLeague(svc, leagueId);
  if (!(await mayView(svc, league, userId))) throw new ActionError(404, 'This league is not public.');
  const total = new Map<string, TableRow & { seasons: number; titles: number }>();
  const seasons = await seasonsOf(svc, leagueId);
  for (const s of seasons) {
    for (const c of await divisionsOf(svc, s.id)) {
      for (const r of await divisionTable(svc, c)) {
        const t = total.get(r.teamId) ?? { ...r, played: 0, won: 0, drawn: 0, lost: 0, goalsFor: 0, goalsAgainst: 0, goalDifference: 0, points: 0, seasons: 0, titles: 0 };
        for (const k of ['played', 'won', 'drawn', 'lost', 'goalsFor', 'goalsAgainst', 'goalDifference', 'points'] as const) t[k] += r[k];
        t.seasons += 1;
        total.set(r.teamId, t);
      }
    }
    const champion = s.champion_team_id ? total.get(s.champion_team_id) : null;
    if (champion) champion.titles += 1;
  }
  const names = await teamsById(svc, [...total.keys()]);
  return { rows: [...total.values()].map((r) => ({ ...r, name: names.get(r.teamId)?.name ?? 'Team' })).sort((a, b) => b.titles - a.titles || b.points - a.points || b.goalDifference - a.goalDifference) };
}

/** The organisers' home for a league: what is waiting for them, and every team with whether someone has claimed it. */
export async function leagueDesk(svc: SupabaseClient, userId: string, leagueId: string, seasonId?: string | null, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const role = await requireRole(svc, leagueId, userId, LEAGUE_ROLES);
  const seasons = await seasonsOf(svc, leagueId);
  const season = seasons.find((s) => s.id === seasonId) ?? currentSeason(seasons, now.toISOString().slice(0, 10));
  const comps = season ? await divisionsOf(svc, season.id) : [];
  const toConfirm: ReturnType<typeof fixtureView>[] = [];
  const late: ReturnType<typeof fixtureView>[] = [];
  const next: ReturnType<typeof fixtureView>[] = [];
  const moving: ReturnType<typeof fixtureView>[] = [];
  let undated = 0;
  const divisions: { id: string; name: string | null; rank: number; status: string; games: number; played: number; totalsEntered: boolean; rules: unknown; legs: 1 | 2; ties: unknown; tieRules: unknown; points: ReturnType<typeof pointsRuleOf>; walkover: number }[] = [];
  const teams: { teamId: string; name: string; competitionId: string; claimed: boolean; left: boolean; claimUrl: string | null; claimedAt: string | null }[] = [];
  const claims: { id: string; teamId: string; teamName: string; person: string; message: string | null; at: string }[] = [];
  for (const c of comps) {
    const [entries, fixtures, adjustments] = await Promise.all([entriesOf(svc, c.id), fixturesOf(svc, c.id), adjustmentsOf(svc, c.id)]);
    divisions.push({ id: c.id, name: c.division_name ?? null, rank: c.division_rank ?? 1, status: c.status, games: fixtures.filter((f) => f.status !== 'cancelled').length, played: fixtures.filter((f) => f.status === 'finished').length, totalsEntered: adjustments.some((a) => (a.played ?? 0) > 0), rules: c.rules ?? null, legs: legsOf(c), ties: c.ties ?? null, tieRules: tieRulesOf(c.tie_rules), points: pointsRuleOf(c), walkover: tieRulesOf(c.tie_rules).target ?? 3 });
    for (const f of fixtures) {
      if (f.status === 'finished' || f.status === 'cancelled') continue;
      if (f.move_request) moving.push(fixtureView(f));
      const when = f.starts_at ? new Date(f.starts_at).getTime() : null;
      if (f.status === 'disputed' || f.reported_side) toConfirm.push(fixtureView(f));
      else if (when === null) undated += 1;
      else if (when < now.getTime() - 3 * 3600_000) late.push(fixtureView(f));
      else next.push(fixtureView(f));
    }
    if (role !== 'organiser') continue;
    const inIt = entries.filter((e) => e.status === 'approved' || e.status === 'pending');
    const ids = inIt.map((e) => e.team_id);
    const [{ data: named }, { data: members }, { data: asked }] = ids.length
      ? await Promise.all([
          svc.from('teams').select('id,name,claimed_at').in('id', ids),
          svc.from('team_members').select('team_id,role').in('team_id', ids),
          svc.from('team_claim_requests').select('*').eq('status', 'pending').in('team_id', ids),
        ])
      : [{ data: [] }, { data: [] }, { data: [] }];
    const led = new Set(((members ?? []) as { team_id: string; role: string }[]).filter((m) => m.role !== 'player').map((m) => m.team_id));
    const row = new Map(((named ?? []) as { id: string; name: string; claimed_at?: string | null }[]).map((t) => [t.id, t]));
    for (const e of inIt) {
      const claimed = led.has(e.team_id);
      teams.push({ teamId: e.team_id, name: row.get(e.team_id)?.name ?? 'Team', competitionId: c.id, claimed, left: !!leftOf(e), claimUrl: claimed ? null : (await captainClaimLink(svc, userId, e.team_id, c.id)).url, claimedAt: row.get(e.team_id)?.claimed_at ?? null });
    }
    const people = ((asked ?? []) as { id: string; team_id: string; user_id: string; message: string | null; created_at: string }[]);
    if (people.length) {
      const { data: ps } = await svc.from('profiles').select('id,name').in('id', people.map((p) => p.user_id));
      const who = new Map(((ps ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name ?? 'Someone']));
      for (const p of people) claims.push({ id: p.id, teamId: p.team_id, teamName: row.get(p.team_id)?.name ?? 'Team', person: who.get(p.user_id) ?? 'Someone', message: p.message, at: p.created_at });
    }
  }
  const names = await teamsById(svc, [...toConfirm, ...late, ...moving, ...next].flatMap((f) => [f.homeTeamId, f.awayTeamId]).filter((x): x is string => !!x));
  const label = (f: ReturnType<typeof fixtureView>) => ({ ...f, home: names.get(f.homeTeamId ?? '')?.name ?? 'TBC', away: names.get(f.awayTeamId ?? '')?.name ?? 'TBC' });
  const byTime = (a: { startsAt: string | null }, b: { startsAt: string | null }) => (a.startsAt ?? '').localeCompare(b.startsAt ?? '');
  const { data: admins } = await svc.from('league_admins').select('user_id,role').eq('league_id', leagueId);
  const staff = (admins ?? []) as { user_id: string; role: LeagueRole }[];
  const { data: people } = await svc.from('profiles').select('id,name').in('id', staff.map((a) => a.user_id));
  const nameById = new Map(((people ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name ?? 'Someone']));
  return {
    role,
    timeZone: zoneOr((await loadLeague(svc, leagueId)).time_zone),
    seasonId: season?.id ?? null,
    divisions,
    needs: { toConfirm: toConfirm.map(label), late: late.sort(byTime).map(label), moving: moving.sort(byTime).map(label), undated, claims },
    next: next.sort(byTime).slice(0, 12).map(label),
    teams: teams.sort((a, b) => a.name.localeCompare(b.name)),
    people: staff.map((a) => ({ userId: a.user_id, role: a.role, name: nameById.get(a.user_id) ?? 'Someone', you: a.user_id === userId })),
  };
}

export async function myLeagues(svc: SupabaseClient, userId: string) {
  const { data } = await svc.from('league_admins').select('league_id,role').eq('user_id', userId);
  const mine = (data ?? []) as { league_id: string; role: LeagueRole }[];
  if (!mine.length) return { leagues: [] };
  const { data: rows } = await svc.from('leagues').select('id,name,logo_url,sport_id').in('id', mine.map((m) => m.league_id));
  return {
    leagues: ((rows ?? []) as { id: string; name: string; logo_url: string | null; sport_id: string }[])
      .map((l) => ({ id: l.id, name: l.name, logoUrl: l.logo_url ?? null, sportId: l.sport_id, role: mine.find((m) => m.league_id === l.id)!.role }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Public leagues to find and follow. */
export async function browseLeagues(svc: SupabaseClient, userId: string, q: { sportId?: string; search?: string }) {
  let query = svc.from('leagues').select('id,name,logo_url,sport_id,area').eq('visibility', 'public');
  if (q.sportId) query = query.eq('sport_id', uuid.parse(q.sportId));
  const { data } = await query.limit(500);
  const wanted = (q.search ?? '').trim().toLowerCase();
  const rows = ((data ?? []) as { id: string; name: string; logo_url: string | null; sport_id: string; area: string | null }[]).filter((l) => !wanted || `${l.name} ${l.area ?? ''}`.toLowerCase().includes(wanted)).slice(0, 100);
  const { data: f } = await svc.from('user_follows').select('subject_id').eq('user_id', userId).eq('subject_type', 'league');
  const followed = new Set(((f ?? []) as { subject_id: string }[]).map((x) => x.subject_id));
  return { leagues: rows.map((l) => ({ id: l.id, name: l.name, logoUrl: l.logo_url ?? null, sportId: l.sport_id, area: l.area, following: followed.has(l.id) })).sort((a, b) => Number(b.following) - Number(a.following) || a.name.localeCompare(b.name)) };
}

// --- Who runs it --------------------------------------------------------------------------------------------------------------------

const INVITE_DAYS = 7;

export async function inviteLeagueAdmin(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = z.object({ leagueId: uuid, role: z.enum(LEAGUE_ROLES) }).parse(raw);
  const now = deps.now ?? new Date();
  const league = await loadLeague(svc, input.leagueId);
  await requireRole(svc, league.id, userId);
  const code = crypto.randomUUID().replace(/-/g, '');
  const { error } = await svc.from('league_invites').insert({ code, league_id: league.id, role: input.role, invited_by: userId, expires_at: new Date(now.getTime() + INVITE_DAYS * 86_400_000).toISOString(), created_at: now.toISOString() });
  if (error) throw new ActionError(500, 'Could not make the invite. Try again.');
  const url = `${appUrl()}/leagues/join/${code}`;
  return { url, text: `Help run ${league.name} on Chabuka as ${input.role === 'scorer' ? 'a scorer' : 'an organiser'}. ${url}` };
}

async function loadInvite(svc: SupabaseClient, code: string, now: Date) {
  const { data } = await svc.from('league_invites').select('*').eq('code', code).maybeSingle();
  const i = data as { code: string; league_id: string; role: LeagueRole; invited_by: string; expires_at: string; used_by: string | null } | null;
  if (!i) throw new ActionError(404, 'This invite does not exist.');
  if (i.used_by) throw new ActionError(410, 'This invite was already used. Ask for a new one.');
  if (new Date(i.expires_at).getTime() < now.getTime()) throw new ActionError(410, 'This invite has expired. Ask for a new one.');
  return i;
}

export async function leagueInvitePreview(svc: SupabaseClient, code: string, deps: Deps = {}) {
  const i = await loadInvite(svc, code, deps.now ?? new Date());
  const league = await loadLeague(svc, i.league_id);
  return { leagueId: league.id, name: league.name, role: i.role };
}

export async function joinLeagueTeam(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { code } = z.object({ code: z.string().min(8).max(64) }).parse(raw);
  const now = deps.now ?? new Date();
  const i = await loadInvite(svc, code, now);
  if (await isMinor(svc, userId, now)) throw new ActionError(403, 'An adult has to help run a league.');
  const have = await leagueRole(svc, i.league_id, userId);
  if (have === 'organiser' || have === i.role) return { leagueId: i.league_id, role: have };
  const { data: took } = await svc.from('league_invites').update({ used_by: userId, used_at: now.toISOString() }).eq('code', code).is('used_by', null).select('code').maybeSingle();
  if (!took) throw new ActionError(410, 'This invite was already used. Ask for a new one.');
  const { error } = await svc.from('league_admins').upsert({ league_id: i.league_id, user_id: userId, role: i.role, created_at: now.toISOString() }, { onConflict: 'league_id,user_id' });
  if (error) throw new ActionError(500, 'Could not add you. Try again.');
  return { leagueId: i.league_id, role: i.role };
}

/** Removes someone who helps run the league, or leaves it yourself. Someone always stays in charge. */
export async function removeLeagueAdmin(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = z.object({ leagueId: uuid, userId: uuid }).parse(raw);
  const mine = await requireRole(svc, input.leagueId, userId, LEAGUE_ROLES);
  if (mine !== 'organiser' && input.userId !== userId) throw new ActionError(403, 'Only the league’s organisers can do that.');
  const { data } = await svc.from('league_admins').select('user_id,role').eq('league_id', input.leagueId);
  const staff = (data ?? []) as { user_id: string; role: LeagueRole }[];
  if (!staff.some((s) => s.user_id === input.userId)) throw new ActionError(404, 'They no longer help run this league.');
  const heir = userId !== input.userId ? userId : staff.find((s) => s.role === 'organiser' && s.user_id !== input.userId)?.user_id;
  if (staff.find((s) => s.user_id === input.userId)?.role === 'organiser') {
    if (!heir) throw new ActionError(409, 'Invite another organiser before you leave.');
    // Whoever made a season keeps running it as its creator, so the seasons and unclaimed teams pass on too.
    const { data: comps } = await svc.from('competitions').select('id').eq('league_id', input.leagueId);
    const ids = ((comps ?? []) as { id: string }[]).map((c) => c.id);
    if (ids.length) {
      await svc.from('competitions').update({ organiser_id: heir }).in('id', ids).eq('organiser_id', input.userId);
      const { data: ents } = await svc.from('competition_entries').select('team_id').in('competition_id', ids);
      const teams = [...new Set(((ents ?? []) as { team_id: string }[]).map((e) => e.team_id))];
      const { data: listed } = teams.length ? await svc.from('teams').select('id,listed_at').in('id', teams).eq('created_by', input.userId).is('claimed_at', null) : { data: [] };
      const pass = ((listed ?? []) as { id: string; listed_at: string | null }[]).filter((t) => t.listed_at).map((t) => t.id);
      if (pass.length) await svc.from('teams').update({ created_by: heir }).in('id', pass);
    }
  }
  await svc.from('league_admins').delete().eq('league_id', input.leagueId).eq('user_id', input.userId);
  return { state: 'removed' as const };
}

// --- Alerts for followers (run every hour) ------------------------------------------------------------------------------------------

/** True the first time a key is seen, so an alert never goes out twice. */
async function firstTime(svc: SupabaseClient, key: string, now: Date): Promise<boolean> {
  const { data, error } = await svc.from('follow_alerts_sent').upsert([{ key, sent_at: now.toISOString() }], { onConflict: 'key', ignoreDuplicates: true }).select('key');
  return !error && Array.isArray(data) && data.length > 0;
}

export async function runFollowAlerts(svc: SupabaseClient, now: Date = new Date()): Promise<{ kickoffs: number; roundups: number; failed: number }> {
  const out = { kickoffs: 0, roundups: 0, failed: 0 };
  const { data: soon } = await svc.from('fixtures').select('id,competition_id').eq('status', 'scheduled').gte('starts_at', now.toISOString()).lte('starts_at', new Date(now.getTime() + 60 * 60_000).toISOString());
  for (const s of (soon ?? []) as { id: string; competition_id: string }[]) {
    try {
      if (!(await firstTime(svc, `kickoff:${s.id}`, now))) continue;
      const [f, c] = await Promise.all([loadFixtureV2(svc, s.id), loadCompetitionV2(svc, s.competition_id)]);
      if (!f.home_team_id || !f.away_team_id) continue;
      const to = await followersForFixture(svc, c, f, 'kickoff');
      if (!to.length) continue;
      await notifyUsers(to, 'follow_kickoff', { competitionId: c.id, fixtureId: f.id, name: c.name, startsAt: f.starts_at, ...(await fixtureNames(svc, f)) });
      out.kickoffs += 1;
    } catch {
      out.failed += 1;
    }
  }
  // The round-up goes out on Monday morning, 08:00 to 12:00 where the league is, once a week for each league.
  const { data: open } = await svc.from('league_seasons').select('id,league_id').eq('status', 'open');
  const byLeague = new Map<string, string[]>();
  for (const s of (open ?? []) as { id: string; league_id: string }[]) byLeague.set(s.league_id, [...(byLeague.get(s.league_id) ?? []), s.id]);
  for (const [leagueId, seasonIds] of byLeague) {
    try {
      const { zone } = await placeOf(svc, 'leagues', leagueId);
      const today = dayIn(now, zone);
      const hour = Number(clockIn(now, zone).slice(0, 2));
      if (weekdayOf(today) !== 1 || hour < 8 || hour >= 12) continue;
      const to = await wanting(svc, 'league', leagueId, 'weekly');
      if (!to.length) continue;
      const summary = await weekSummary(svc, seasonIds, now);
      // A quiet week says nothing.
      if (!summary || !(await firstTime(svc, `weekly:${leagueId}:${today}`, now))) continue;
      await notifyUsers(to, 'league_weekly', { leagueId, name: (await loadLeague(svc, leagueId)).name, summary });
      out.roundups += 1;
    } catch {
      out.failed += 1;
    }
  }
  return out;
}

async function weekSummary(svc: SupabaseClient, seasonIds: string[], now: Date): Promise<string | null> {
  let results = 0;
  let coming = 0;
  let leader: string | null = null;
  const within = (iso: string | null | undefined, from: number, to: number) => {
    if (!iso) return false;
    const t = new Date(iso).getTime() - now.getTime();
    return t >= from && t <= to;
  };
  const week = 7 * 86_400_000;
  for (const id of seasonIds) {
    for (const c of await divisionsOf(svc, id)) {
      const fixtures = await fixturesOf(svc, c.id);
      results += fixtures.filter((f) => f.status === 'finished' && within(f.starts_at, -week, 0)).length;
      coming += fixtures.filter((f) => f.status === 'scheduled' && within(f.starts_at, 0, week)).length;
      if (!leader && (c.division_rank ?? 1) === 1) {
        const top = (await divisionTable(svc, c, { fixtures })).find((r) => r.played > 0);
        if (top) leader = `${(await teamsById(svc, [top.teamId])).get(top.teamId)?.name ?? 'Team'} lead with ${top.points} points.`;
      }
    }
  }
  if (!results && !coming) return null;
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  return [results ? `${n(results, 'result', 'results')} in.` : null, leader, coming ? `${n(coming, 'game', 'games')} this week.` : null].filter(Boolean).join(' ');
}
