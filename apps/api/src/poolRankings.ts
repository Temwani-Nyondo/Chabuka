import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  POOL_GAMES,
  canSeeProfile,
  finishingPlaces,
  isYouthLabel,
  poolRankingIdSchema,
  poolRecord,
  rankingPointsSchema,
  rankingTable,
  savePoolRankingSchema,
  tieRulesOf,
  turnedUp,
} from '@chabuka/shared';
import type { PlacedMatch, PoolResult, PoolSettings, ProfileVisibility, RankedResult, RankingPoints } from '@chabuka/shared';
import { ActionError } from './actions.js';
import { requireRunsAnOrganisation } from './plans.js';
import { isMinor } from './guardians.js';
import { entriesOf, matchesOf } from './pool.js';
import type { EntryRow, MatchRow } from './pool.js';
import type { Rating } from './poolRatings.js';
import { childMasks, shortName } from './roster.js';
import { relationBetween } from './social.js';
import { tiePlayers } from './ties.js';

// Pool over time: rankings an organiser builds from several tournaments, who leads each game by town, country or club,
// and a player's or a club's own record. Children's names and records follow the same rules as everywhere else.

const CHUNK = 100;
async function inChunks<T>(ids: string[], read: (some: string[]) => PromiseLike<{ data: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...(((await read(ids.slice(i, i + CHUNK))).data ?? []) as T[]));
  return out;
}

// --- Rankings from tournaments --------------------------------------------------------------------------------------------

interface RankingRowDb {
  id: string;
  organiser_id: string;
  name: string;
  points: unknown;
  best: number | null;
}
interface Event {
  id: string;
  name: string;
  status: string;
  visibility?: string | null;
  organiser_id: string;
  pool_settings: PoolSettings | null;
}

async function loadRanking(svc: SupabaseClient, id: string): Promise<RankingRowDb> {
  const { data } = await svc.from('pool_rankings').select('*').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Ranking not found.');
  return data as RankingRowDb;
}

/** Make a ranking, or change its name, points, best-few rule or tournaments. Only tournaments they run can be in it. */
export async function saveRanking(svc: SupabaseClient, userId: string, raw: unknown) {
  const parsed = savePoolRankingSchema.safeParse(raw);
  if (!parsed.success) throw new ActionError(400, parsed.error.issues[0]?.message ?? 'Check the ranking.');
  const input = parsed.data;
  if (input.id && (await loadRanking(svc, input.id)).organiser_id !== userId) throw new ActionError(403, 'Only the organiser can change this ranking.');
  if (!input.id && (await isMinor(svc, userId))) throw new ActionError(403, 'An adult has to set up a ranking.');
  if (!input.id) await requireRunsAnOrganisation(svc, userId, 'rank players across several nights');
  const events = [...new Set(input.events)];
  const theirs = await inChunks<Event & { kind: string }>(events, (some) => svc.from('competitions').select('id,organiser_id,kind').in('id', some));
  if (events.some((id) => !theirs.some((c) => c.id === id && c.kind === 'pool' && c.organiser_id === userId))) throw new ActionError(403, 'You can only count pool tournaments you run.');
  const id = input.id ?? crypto.randomUUID();
  const row = { name: input.name, points: input.points, best: input.best, updated_at: new Date().toISOString() };
  const { error } = input.id ? await svc.from('pool_rankings').update(row).eq('id', id) : await svc.from('pool_rankings').insert({ id, organiser_id: userId, ...row });
  if (error) throw new ActionError(500, 'Could not save the ranking.');
  const { data: now } = await svc.from('pool_ranking_events').select('competition_id').eq('ranking_id', id);
  const had = ((now ?? []) as { competition_id: string }[]).map((x) => x.competition_id);
  const gone = had.filter((x) => !events.includes(x));
  const fresh = events.filter((x) => !had.includes(x));
  if (gone.length) await svc.from('pool_ranking_events').delete().eq('ranking_id', id).in('competition_id', gone);
  if (fresh.length) {
    const { error: e2 } = await svc.from('pool_ranking_events').upsert(fresh.map((competition_id) => ({ ranking_id: id, competition_id })), { onConflict: 'ranking_id,competition_id' });
    if (e2) throw new ActionError(500, 'Could not add the tournaments.');
  }
  return { state: 'saved' as const, rankingId: id };
}

/** Takes the ranking away. The tournaments and their results stay. */
export async function removeRanking(svc: SupabaseClient, userId: string, raw: unknown) {
  const { rankingId } = poolRankingIdSchema.parse(raw);
  if ((await loadRanking(svc, rankingId)).organiser_id !== userId) throw new ActionError(403, 'Only the organiser can remove this ranking.');
  const { error } = await svc.from('pool_rankings').delete().eq('id', rankingId);
  if (error) throw new ActionError(500, 'Could not remove the ranking.');
  return { state: 'removed' as const };
}

const placed = (m: MatchRow): PlacedMatch & { walkover: boolean } => ({
  stage: m.stage, bracket: m.bracket, round: m.round, group: m.group_label, a: m.entry_a, b: m.entry_b, framesA: m.frames_a, framesB: m.frames_b,
  winner: m.status === 'finished' ? m.winner_side : null, finished: m.status === 'finished', winnerTo: m.winner_to, loserTo: m.loser_to, walkover: m.result_kind === 'walkover',
});
const clean = (name: string) => name.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Who each entry is. Someone with an account is that account. A typed name is the same person whenever the name is the
 * same, and is an account's when exactly one account played under that name here.
 */
function whoIsWho(entries: EntryRow[]): (name: string, userId: string | null) => string {
  const accounts = new Map<string, Set<string>>();
  for (const e of entries) if (e.user_id) accounts.set(clean(e.player_name), (accounts.get(clean(e.player_name)) ?? new Set()).add(e.user_id));
  return (name, userId) => {
    if (userId) return userId;
    const known = accounts.get(clean(name));
    return known?.size === 1 ? [...known][0]! : `name:${clean(name)}`;
  };
}

export async function rankingView(svc: SupabaseClient, userId: string | null, id: string) {
  const r = await loadRanking(svc, id);
  const organiser = r.organiser_id === userId;
  const { data: links } = await svc.from('pool_ranking_events').select('competition_id').eq('ranking_id', id);
  const events = (await inChunks<Event>(((links ?? []) as { competition_id: string }[]).map((l) => l.competition_id), (some) => svc.from('competitions').select('id,name,status,visibility,organiser_id,pool_settings').in('id', some)))
    // A private tournament's names stay inside it.
    .filter((c) => c.status !== 'cancelled' && (organiser || c.visibility !== 'private'))
    .sort((a, b) => String(a.pool_settings?.startsAt ?? '').localeCompare(String(b.pool_settings?.startsAt ?? '')));
  const over = events.filter((c) => c.status === 'finished');
  const played: { event: Event; entries: EntryRow[]; matches: MatchRow[] }[] = [];
  for (let i = 0; i < over.length; i += 5) {
    played.push(...(await Promise.all(over.slice(i, i + 5).map(async (event) => {
      const [entries, matches] = await Promise.all([entriesOf(svc, event.id), matchesOf(svc, event.id)]);
      return { event, entries, matches };
    }))));
  }
  const keyOf = whoIsWho(played.flatMap((p) => p.entries));
  const names = new Map<string, string>();
  const results: RankedResult[] = [];
  for (const p of played) {
    const rows = p.matches.map(placed);
    const places = finishingPlaces(rows);
    const came = turnedUp(rows);
    for (const e of p.entries) {
      const place = places.get(e.id);
      if (!place || !came.has(e.id)) continue;
      // Both players of a doubles pair earn its place.
      for (const [name, who] of [[e.player_name, e.user_id], [e.partner_name, null]] as const) {
        if (!name) continue;
        const key = keyOf(name, who);
        names.set(key, name);
        results.push({ eventId: p.event.id, key, place });
      }
    }
  }
  const parsed = rankingPointsSchema.safeParse(r.points);
  const points: RankingPoints = parsed.success ? parsed.data : [{ place: 1, points: 0 }];
  const rows = rankingTable(results, points, r.best);
  const masks = organiser ? new Map<string, { name: string | null }>() : await childMasks(svc, rows.map((x) => x.key).filter((k) => !k.startsWith('name:')), userId);
  return {
    id: r.id,
    name: r.name,
    organiser,
    points,
    best: r.best,
    events: events.map((c) => ({ id: c.id, name: c.name, status: c.status, startsAt: c.pool_settings?.startsAt ?? null })),
    rows: rows.map((x) => {
      const account = x.key.startsWith('name:') ? null : x.key;
      const name = names.get(x.key) ?? 'Player';
      return { ...x, key: account ?? x.key, userId: account, name: account && masks.get(account)?.name ? shortName(name) || 'Player' : name, mine: !!account && account === userId };
    }),
  };
}

/** Rankings this person runs, and those counting a tournament they entered. */
export async function myRankings(svc: SupabaseClient, userId: string) {
  const [{ data: own }, { data: es }] = await Promise.all([
    svc.from('pool_rankings').select('id,name,organiser_id').eq('organiser_id', userId),
    svc.from('pool_entries').select('competition_id').eq('user_id', userId).eq('status', 'confirmed'),
  ]);
  const mine = (own ?? []) as { id: string; name: string }[];
  const entered = [...new Set(((es ?? []) as { competition_id: string }[]).map((e) => e.competition_id))];
  const links = await inChunks<{ ranking_id: string }>(entered, (some) => svc.from('pool_ranking_events').select('ranking_id').in('competition_id', some));
  const others = [...new Set(links.map((l) => l.ranking_id))].filter((id) => !mine.some((r) => r.id === id));
  const more = await inChunks<{ id: string; name: string }>(others, (some) => svc.from('pool_rankings').select('id,name').in('id', some));
  return { rankings: [...mine.map((r) => ({ id: r.id, name: r.name, runs: true })), ...more.map((r) => ({ id: r.id, name: r.name, runs: false }))] };
}

// --- Who leads each game --------------------------------------------------------------------------------------------------

const LISTED_AFTER = 3;
/** A town is only offered once this many rated players live there, so a list never says where one person lives. */
const TOWN_FROM = 3;

/** The best rated players in one game: everyone, or one country, town or club. */
export async function poolLeaderboard(svc: SupabaseClient, userId: string | null = null, q: { game?: string; country?: string; town?: string; club?: string } = {}) {
  const game = (POOL_GAMES as readonly string[]).includes(q.game ?? '') ? q.game! : '8-ball';
  const rated: (Rating & { user_id: string })[] = [];
  for (let from = 0; from < 5000; from += 1000) {
    const { data } = await svc.from('pool_ratings').select('user_id,rating,played,won').eq('game', game).gte('played', LISTED_AFTER).order('rating', { ascending: false }).order('user_id').range(from, from + 999);
    rated.push(...((data ?? []) as typeof rated));
    if ((data ?? []).length < 1000) break;
  }
  const homes = new Map((await inChunks<{ id: string; country_code: string | null; city: string | null }>(rated.map((r) => r.user_id), (some) => svc.from('profiles').select('id,country_code,city').in('id', some))).map((p) => [p.id, p]));
  const town = (id: string) => (homes.get(id)?.city ?? '').trim();
  const { data: memberships } = userId ? await svc.from('team_members').select('team_id').eq('user_id', userId) : { data: [] };
  const teamIds = ((memberships ?? []) as { team_id: string }[]).map((m) => m.team_id);
  const [clubs, members] = await Promise.all([
    inChunks<{ id: string; name: string }>(teamIds, (some) => svc.from('teams').select('id,name').in('id', some)),
    q.club ? svc.from('team_members').select('user_id').eq('team_id', q.club).then(({ data }) => new Set(((data ?? []) as { user_id: string }[]).map((m) => m.user_id))) : null,
  ]);
  const towns = new Map<string, { name: string; n: number }>();
  for (const r of rated) {
    const t = town(r.user_id);
    if (t) towns.set(t.toLowerCase(), { name: towns.get(t.toLowerCase())?.name ?? t, n: (towns.get(t.toLowerCase())?.n ?? 0) + 1 });
  }
  const offered = [...towns.values()].filter((t) => t.n >= TOWN_FROM).map((t) => t.name).sort();
  const wanted = q.town && offered.some((t) => t.toLowerCase() === q.town!.toLowerCase()) ? q.town.toLowerCase() : null;
  if (q.town && !wanted) return { game, players: [], towns: offered, countries: [], clubs };
  const listed = rated
    .filter((r) => (!q.country || homes.get(r.user_id)?.country_code === q.country) && (!wanted || town(r.user_id).toLowerCase() === wanted) && (!members || members.has(r.user_id)))
    .slice(0, 50);
  // Names through the public view, so a minor (in a junior event) shows only as first name and initial.
  const { data: people } = listed.length ? await svc.from('public_profiles').select('id,name').in('id', listed.map((r) => r.user_id)) : { data: [] };
  const name = new Map(((people ?? []) as { id: string; name: string | null }[]).map((p) => [p.id, p.name ?? 'Player']));
  return {
    game,
    players: listed.map((r, i) => ({ rank: i + 1, userId: r.user_id, name: name.get(r.user_id) ?? 'Player', rating: r.rating, played: r.played, won: r.won })),
    towns: offered,
    countries: [...new Set(rated.map((r) => homes.get(r.user_id)?.country_code).filter((x): x is string => !!x))].sort(),
    clubs,
  };
}

// --- One player ------------------------------------------------------------------------------------------------------------

async function allowed(svc: SupabaseClient, viewer: string, playerId: string): Promise<boolean> {
  if (viewer === playerId) return true;
  const { data } = await svc.from('profiles').select('id,visibility').eq('id', playerId).maybeSingle();
  if (!data) throw new ActionError(404, 'Player not found.');
  const [b1, b2, relation, guardian] = await Promise.all([
    svc.from('blocks').select('blocker_id').eq('blocker_id', viewer).eq('blocked_user_id', playerId).maybeSingle(),
    svc.from('blocks').select('blocker_id').eq('blocker_id', playerId).eq('blocked_user_id', viewer).maybeSingle(),
    relationBetween(svc, viewer, playerId),
    svc.from('guardianships').select('child_id').eq('guardian_id', viewer).eq('child_id', playerId).maybeSingle(),
  ]);
  if (guardian.data) return true;
  // A child's record is for the child and their guardians.
  if (await isMinor(svc, playerId)) return false;
  return canSeeProfile((data as { visibility: ProfileVisibility | null }).visibility, relation, !!b1.data || !!b2.data);
}

interface SquadPlace {
  id: string;
  user_id: string | null;
  player_name: string;
  team_id: string;
  competition_id: string;
}
interface TeamGame {
  id: string;
  fixture_id: string;
  game: string | null;
  players: number;
  home_squad: string[];
  away_squad: string[];
  home_score: number;
  away_score: number;
  winner_side: 'home' | 'away' | null;
  forfeit?: boolean;
  frames?: { side: 'home' | 'away'; runout?: boolean }[];
  scored_at?: string | null;
}

/** Their rating in each game, form, run-outs, who they have played, and their latest results. */
export async function playerPool(svc: SupabaseClient, viewer: string, playerId: string) {
  if (!(await allowed(svc, viewer, playerId))) return { visible: false as const };
  const self = viewer === playerId;
  const [{ data: rs }, { data: es }, { data: asA }, { data: asB }, { data: sq }] = await Promise.all([
    svc.from('pool_ratings').select('game,rating,played,won').eq('user_id', playerId),
    svc.from('pool_entries').select('id,competition_id').eq('user_id', playerId).eq('status', 'confirmed'),
    svc.from('pool_matches').select('*').eq('player_a', playerId).eq('status', 'finished'),
    svc.from('pool_matches').select('*').eq('player_b', playerId).eq('status', 'finished'),
    svc.from('competition_squads').select('id').eq('user_id', playerId),
  ]);
  const entryIds = ((es ?? []) as { id: string }[]).map((e) => e.id);
  const places = ((sq ?? []) as { id: string }[]).map((s) => s.id);
  const [inA, inB, home, away] = await Promise.all([
    inChunks<MatchRow>(entryIds, (some) => svc.from('pool_matches').select('*').in('entry_a', some).eq('status', 'finished')),
    inChunks<MatchRow>(entryIds, (some) => svc.from('pool_matches').select('*').in('entry_b', some).eq('status', 'finished')),
    inChunks<TeamGame>(places, (some) => svc.from('fixture_games').select('*').overlaps('home_squad', some).eq('status', 'finished')),
    inChunks<TeamGame>(places, (some) => svc.from('fixture_games').select('*').overlaps('away_squad', some).eq('status', 'finished')),
  ]);
  const matches = [...new Map([...((asA ?? []) as MatchRow[]), ...((asB ?? []) as MatchRow[]), ...inA, ...inB].filter((m) => (m.result_kind ?? 'played') !== 'walkover').map((m) => [m.id, m])).values()];
  const games = [...new Map([...home, ...away].filter((g) => !g.forfeit && g.winner_side).map((g) => [g.id, g])).values()];

  const fixtures = new Map((await inChunks<{ id: string; competition_id: string; starts_at: string | null; status: string }>([...new Set(games.map((g) => g.fixture_id))], (some) => svc.from('fixtures').select('id,competition_id,starts_at,status').in('id', some))).map((f) => [f.id, f]));
  const compIds = [...new Set([...matches.flatMap((m) => (m.competition_id ? [m.competition_id] : [])), ...[...fixtures.values()].map((f) => f.competition_id)])];
  type Comp = { id: string; name: string; kind: string; visibility: string | null; category: string | null; division_name: string | null; tie_rules: unknown; sport_id: string | null; pool_settings: PoolSettings | null };
  const comps = new Map((await inChunks<Comp>(compIds, (some) => svc.from('competitions').select('id,name,kind,visibility,category,division_name,tie_rules,sport_id,pool_settings').in('id', some))).map((c) => [c.id, c]));
  const sportIds = [...new Set([...comps.values()].map((c) => c.sport_id).filter((x): x is string => !!x))];
  const cue = new Set((await inChunks<{ id: string; name: string }>(sportIds, (some) => svc.from('sports').select('id,name').in('id', some))).filter((s) => /pool|snooker|billiard/i.test(s.name)).map((s) => s.id));
  /** Team games show what their competition shows: never a school's or a youth side's, and only when its organiser lists players. */
  const showsGames = (c: Comp | undefined): boolean =>
    !!c && !!c.sport_id && cue.has(c.sport_id) && (self || (c.visibility !== 'private' && c.category !== 'school' && !isYouthLabel(c.name, c.division_name) && tieRulesOf(c.tie_rules).showPlayers));

  const theirEntries = new Map((await inChunks<EntryRow>([...new Set(matches.flatMap((m) => [m.entry_a, m.entry_b]).filter((x): x is string => !!x))], (some) => svc.from('pool_entries').select('*').in('id', some))).map((e) => [e.id, e]));
  const squad = new Map((await inChunks<SquadPlace>([...new Set(games.flatMap((g) => [...g.home_squad, ...g.away_squad]))], (some) => svc.from('competition_squads').select('id,user_id,player_name,team_id,competition_id').in('id', some))).map((s) => [s.id, s]));
  // Run-outs are marked on the scoreboard, frame by frame.
  const boards = new Map((await inChunks<{ id: string; pool_match_id: string }>(matches.map((m) => m.id), (some) => svc.from('scoreboards').select('id,pool_match_id').in('pool_match_id', some))).map((b) => [b.id, b.pool_match_id]));
  const cleared = new Map<string, { home: number; away: number }>();
  for (const e of await inChunks<{ scoreboard_id: string; payload: { side?: 'home' | 'away'; runout?: boolean } }>([...boards.keys()], (some) => svc.from('scoreboard_events').select('scoreboard_id,payload').in('scoreboard_id', some).eq('type', 'frame').eq('voided', false).contains('payload', { runout: true }))) {
    const match = boards.get(e.scoreboard_id)!;
    const n = cleared.get(match) ?? { home: 0, away: 0 };
    if (e.payload.side) n[e.payload.side] += 1;
    cleared.set(match, n);
  }
  const people = [...new Set([...matches.flatMap((m) => [m.player_a, m.player_b]), ...[...theirEntries.values()].map((e) => e.user_id), ...[...squad.values()].map((s) => s.user_id)].filter((x): x is string => !!x && x !== playerId))];
  const [profiles, masks] = await Promise.all([
    inChunks<{ id: string; name: string | null }>(people, (some) => svc.from('profiles').select('id,name').in('id', some)),
    childMasks(svc, people, viewer),
  ]);
  const nameOf = new Map(profiles.map((p) => [p.id, p.name ?? 'Player']));
  const shown = (id: string | null, typed: string) => (id && masks.get(id)?.name) || typed;

  const results: (PoolResult & { at: string })[] = [];
  for (const m of matches) {
    const c = m.competition_id ? comps.get(m.competition_id) : undefined;
    if (m.competition_id && (!c || (c.visibility === 'private' && !self))) continue;
    const ea = m.entry_a ? theirEntries.get(m.entry_a) : undefined;
    const eb = m.entry_b ? theirEntries.get(m.entry_b) : undefined;
    const iAmA = m.competition_id ? ea?.user_id === playerId : m.player_a === playerId;
    const them = iAmA ? eb : ea;
    const themId = m.competition_id ? them?.user_id ?? null : iAmA ? m.player_b : m.player_a;
    const themName = shown(themId, them?.player_name ?? (themId ? nameOf.get(themId) : null) ?? 'Player');
    const at = m.reported_at ?? m.started_at ?? m.starts_at ?? '';
    results.push({
      id: m.id,
      at,
      when: at || null,
      game: m.game,
      opponent: { id: themId, name: them?.partner_name ? `${themName} & ${them.partner_name}` : themName },
      mine: iAmA ? m.frames_a : m.frames_b,
      theirs: iAmA ? m.frames_b : m.frames_a,
      won: (m.winner_side === 'a') === iAmA,
      runouts: cleared.get(m.id)?.[iAmA ? 'home' : 'away'] ?? 0,
      event: c ? { name: c.name, to: `/match/pool/${m.id}` } : null,
      doubles: !!them?.partner_name,
    });
  }
  const mine = new Set(places);
  for (const g of games) {
    const f = fixtures.get(g.fixture_id);
    const c = f ? comps.get(f.competition_id) : undefined;
    if (!f || f.status !== 'finished' || !showsGames(c)) continue;
    const side = g.home_squad.some((x) => mine.has(x)) ? 'home' : 'away';
    const against = (side === 'home' ? g.away_squad : g.home_squad).flatMap((x) => squad.get(x) ?? []);
    const at = g.scored_at ?? f.starts_at ?? '';
    results.push({
      id: g.id,
      at,
      when: at || null,
      game: g.game ?? 'pool',
      opponent: { id: against.length === 1 ? against[0]!.user_id : null, name: against.map((s) => shown(s.user_id, s.player_name)).join(' & ') || 'Player' },
      mine: side === 'home' ? g.home_score : g.away_score,
      theirs: side === 'home' ? g.away_score : g.home_score,
      won: g.winner_side === side,
      runouts: (g.frames ?? []).filter((x) => x.side === side && x.runout).length,
      event: { name: c!.name, to: `/match/fixture/${f.id}` },
      doubles: g.players === 2,
    });
  }
  results.sort((a, b) => b.at.localeCompare(a.at));
  const record = poolRecord(results);
  return {
    visible: true as const,
    ratings: ((rs ?? []) as (Rating & { game: string })[]).filter((r) => r.played > 0).sort((a, b) => b.played - a.played),
    record: { ...record, opponents: record.opponents.slice(0, 100) },
    results: results.slice(0, 100).map(({ at: _, ...r }) => r),
  };
}

// --- One club ---------------------------------------------------------------------------------------------------------------

/** A club's players across its competitions made of games, from the player tables their organisers show. */
export async function clubPool(svc: SupabaseClient, viewer: string, teamId: string) {
  const { data: es } = await svc.from('competition_entries').select('competition_id,status').eq('team_id', teamId).eq('status', 'approved');
  const comps = (await inChunks<{ id: string; name: string; ties: unknown; tie_rules: unknown; created_at: string }>([...new Set(((es ?? []) as { competition_id: string }[]).map((e) => e.competition_id))], (some) =>
    svc.from('competitions').select('id,name,ties,tie_rules,created_at').in('id', some)))
    .filter((c) => Array.isArray(c.ties) && c.ties.length > 0)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, 10);
  const people = new Map<string, { name: string; userId: string | null; played: number; won: number; lost: number; framesFor: number; framesAgainst: number; runouts: number }>();
  for (const c of comps) {
    const { players } = await tiePlayers(svc, viewer, c.id).catch((err: unknown) => {
      if (err instanceof ActionError) return { players: [] };
      throw err;
    });
    for (const p of players.filter((x) => x.teamId === teamId)) {
      const key = p.userId ?? `name:${clean(p.name)}`;
      const had = people.get(key) ?? { name: p.name, userId: p.userId, played: 0, won: 0, lost: 0, framesFor: 0, framesAgainst: 0, runouts: 0 };
      for (const k of ['played', 'won', 'lost', 'framesFor', 'framesAgainst', 'runouts'] as const) had[k] += p[k];
      people.set(key, had);
    }
  }
  return {
    competitions: comps.length,
    players: [...people.entries()].map(([id, p]) => ({ id, ...p, rate: p.played ? Math.round((100 * p.won) / p.played) : 0 })).sort((a, b) => b.won - a.won || b.rate - a.rate || a.name.localeCompare(b.name)),
  };
}
