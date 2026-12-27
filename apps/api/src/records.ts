import type { SupabaseClient } from '@supabase/supabase-js';
import {
  BAND_LABELS,
  RATING_START,
  activityGrid,
  buildRecord,
  distanceKm,
  eloUpdate,
  dayIn,
  zoneOr,
  myWeekSchema,
  slotOf,
  gameScore,
  headToHead,
  notifyFreePlayersSchema,
  opponentScore,
  ratingBand,
  seasonRecap,
  sharedFreeSlots,
  teamRecord,
  weekStreak,
  type Band,
  type GameResult,
  type StatLine,
  type TeamGame,
} from '@chabuka/shared';
import { placeOf } from './place.js';
import { ActionError, notifyUsers } from './actions.js';
import { refuseIfMinor, isMinor, onlyThoseWhoFit } from './guardians.js';
import { DbError, StaleError, applyChange, change } from './lifecycle.js';
import type { Json, Write } from './lifecycle.js';
import { requireAdmin } from './venues.js';
import { withoutHidden } from './roster.js';

// Phase 6: records from games only, team ratings shown as bands, matchmaking, Free tonight.
// onGameFinished is the one place a finished game turns into player lines and a rating change. Running it again is
// harmless: it rebuilds that game's lines from scratch and, if the score changed, gives back the old rating change first.

type Source = 'match' | 'fixture';
type Deps = { now?: Date };

interface Facts {
  source: Source;
  id: string;
  sportId: string | null;
  playedAt: string;
  finished: boolean;
  homeTeam: string | null;
  awayTeam: string | null;
  homeName: string | null;
  awayName: string | null;
  homeScore: number | null;
  awayScore: number | null;
  participants: string[];
}

async function teamNames(svc: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  const u = [...new Set(ids.filter(Boolean))];
  if (!u.length) return m;
  const { data } = await svc.from('teams').select('id,name').in('id', u);
  for (const t of (data ?? []) as { id: string; name: string }[]) m.set(t.id, t.name);
  return m;
}

async function factsOf(svc: SupabaseClient, source: Source, id: string): Promise<Facts | null> {
  if (source === 'match') {
    const { data } = await svc.from('matches').select('id,sport_id,starts_at,status,home_score,away_score').eq('id', id).maybeSingle();
    const m = data as { id: string; sport_id: string; starts_at: string; status: string; home_score: number | null; away_score: number | null } | null;
    if (!m) return null;
    let home: string | null = null;
    let away: string | null = null;
    const { data: ch } = await svc.from('challenges').select('team_id,opponent_team_id').eq('match_id', id).maybeSingle();
    if (ch) {
      home = (ch as { team_id: string }).team_id;
      away = (ch as { opponent_team_id: string | null }).opponent_team_id;
    } else {
      const { data: b } = await svc.from('scoreboards').select('home_team_id,away_team_id').eq('match_id', id).maybeSingle();
      home = (b as { home_team_id: string | null } | null)?.home_team_id ?? null;
      away = (b as { away_team_id: string | null } | null)?.away_team_id ?? null;
    }
    const { data: parts } = await svc.from('match_participants').select('user_id,status').eq('match_id', id);
    const names = await teamNames(svc, [home ?? '', away ?? '']);
    return {
      source,
      id,
      sportId: m.sport_id,
      playedAt: m.starts_at,
      finished: m.status === 'finished',
      homeTeam: home,
      awayTeam: away,
      homeName: home ? (names.get(home) ?? null) : null,
      awayName: away ? (names.get(away) ?? null) : null,
      homeScore: m.home_score,
      awayScore: m.away_score,
      participants: ((parts ?? []) as { user_id: string; status: string }[]).filter((p) => p.status === 'joined').map((p) => p.user_id),
    };
  }
  const { data } = await svc.from('fixtures').select('id,competition_id,home_team_id,away_team_id,home_score,away_score,status,result_kind,starts_at,created_at').eq('id', id).maybeSingle();
  const f = data as { id: string; competition_id: string; home_team_id: string | null; away_team_id: string | null; home_score: number | null; away_score: number | null; status: string; result_kind?: string | null; starts_at: string | null; created_at: string } | null;
  if (!f) return null;
  const { data: c } = await svc.from('competitions').select('sport_id').eq('id', f.competition_id).maybeSingle();
  const names = await teamNames(svc, [f.home_team_id ?? '', f.away_team_id ?? '']);
  return {
    source,
    id,
    sportId: (c as { sport_id: string } | null)?.sport_id ?? null,
    playedAt: f.starts_at ?? f.created_at,
    // A walkover or a decision by the organiser was not played: nobody's record or rating moves.
    finished: f.status === 'finished' && (f.result_kind ?? 'played') === 'played',
    homeTeam: f.home_team_id,
    awayTeam: f.away_team_id,
    homeName: f.home_team_id ? (names.get(f.home_team_id) ?? null) : null,
    awayName: f.away_team_id ? (names.get(f.away_team_id) ?? null) : null,
    homeScore: f.home_score,
    awayScore: f.away_score,
    participants: [],
  };
}

/** Goals, assists, cards and best player per user, from a scoreboard that ran on this game (if any). */
async function boardStats(svc: SupabaseClient, source: Source, id: string) {
  const { data } = await svc.from('scoreboards').select('id,mvp_player_id,result_posted').eq(source === 'match' ? 'match_id' : 'fixture_id', id).maybeSingle();
  const board = data as { id: string; mvp_player_id: string | null; result_posted: boolean } | null;
  if (!board) return null;
  const { data: players } = await svc.from('scoreboard_players').select('id,user_id,side').eq('scoreboard_id', board.id);
  const { data: events } = await svc.from('scoreboard_events').select('type,payload,voided').eq('scoreboard_id', board.id);
  const byPlayer = new Map<string, { userId: string | null; side: 'home' | 'away'; goals: number; assists: number; cards: number; mvp: boolean }>();
  for (const p of (players ?? []) as { id: string; user_id: string | null; side: 'home' | 'away' }[]) {
    byPlayer.set(p.id, { userId: p.user_id, side: p.side, goals: 0, assists: 0, cards: 0, mvp: p.id === board.mvp_player_id });
  }
  for (const e of (events ?? []) as { type: string; payload: Record<string, unknown> | null; voided: boolean }[]) {
    if (e.voided) continue;
    const p = e.payload ?? {};
    if (e.type === 'goal' && !p['ownGoal']) {
      const scorer = byPlayer.get(String(p['playerId'] ?? ''));
      if (scorer) scorer.goals += typeof p['points'] === 'number' ? (p['points'] as number) : 1;
      const assist = byPlayer.get(String(p['assistId'] ?? ''));
      if (assist) assist.assists += 1;
    }
    if (e.type === 'card') {
      const carded = byPlayer.get(String(p['playerId'] ?? ''));
      if (carded) carded.cards += 1;
    }
  }
  return [...byPlayer.values()].filter((x): x is typeof x & { userId: string } => !!x.userId);
}

function resultOf(side: 'home' | 'away', hs: number, as: number): GameResult {
  const mine = side === 'home' ? hs : as;
  const theirs = side === 'home' ? as : hs;
  return mine > theirs ? 'W' : mine < theirs ? 'L' : 'D';
}

async function sportRatings(svc: SupabaseClient, sportId: string): Promise<{ team_id: string; rating: number; games: number; last_delta: number }[]> {
  const { data } = await svc.from('team_ratings').select('team_id,rating,games,last_delta').eq('sport_id', sportId);
  return (data ?? []) as { team_id: string; rating: number; games: number; last_delta: number }[];
}

function bandOf(team: { rating: number; games: number }, all: { rating: number; games: number }[]): Band {
  return ratingBand(team.rating, team.games, all.filter((r) => r.games >= 5).map((r) => r.rating));
}

interface RatingEvent {
  sport_id: string;
  home_team_id: string;
  away_team_id: string;
  home_before: number;
  away_before: number;
  home_after: number;
  away_after: number;
  home_score: number;
  away_score: number;
}

/** A team's rating as read, and the write that changes it only if nobody else has since. */
async function ratingStep(svc: SupabaseClient, teamId: string, sportId: string) {
  const { data } = await svc.from('team_ratings').select('*').eq('team_id', teamId).eq('sport_id', sportId).maybeSingle();
  const row = data as { rating: number; games: number } | null;
  const at = new Date().toISOString();
  return {
    rating: row?.rating ?? RATING_START,
    games: row?.games ?? 0,
    write: (rating: number, games: number, lastDelta: number): Write =>
      row
        ? { op: 'update', table: 'team_ratings', where: { team_id: teamId, sport_id: sportId, rating: row.rating, games: row.games }, set: { rating, games, last_delta: lastDelta, updated_at: at }, expect: 1 }
        : { op: 'insert', table: 'team_ratings', row: { team_id: teamId, sport_id: sportId, rating, games, last_delta: lastDelta, updated_at: at } },
  };
}

/**
 * People who follow a team (and are not in either squad, who already know) hear its result once, when it is first scored.
 * Someone following both teams gets one notification. Best effort.
 */
async function tellTeamFollowers(svc: SupabaseClient, homeId: string, awayId: string, score: string, homeName: string | null, awayName: string | null) {
  try {
    const { data: follows } = await svc.from('user_follows').select('user_id,subject_id').eq('subject_type', 'team').in('subject_id', [homeId, awayId]);
    const rows = (follows ?? []) as { user_id: string; subject_id: string }[];
    if (!rows.length) return;
    const { data: members } = await svc.from('team_members').select('user_id').in('team_id', [homeId, awayId]);
    const squad = new Set(((members ?? []) as { user_id: string }[]).map((m) => m.user_id));
    const byTeam = new Map<string, string[]>();
    const told = new Set<string>();
    for (const r of rows) {
      if (squad.has(r.user_id) || told.has(r.user_id)) continue;
      told.add(r.user_id);
      byTeam.set(r.subject_id, [...(byTeam.get(r.subject_id) ?? []), r.user_id]);
    }
    for (const [teamId, users] of byTeam) {
      await notifyUsers(users, 'followed_team_result', { teamId, title: (teamId === homeId ? homeName : awayName) ?? 'A team you follow', score });
    }
  } catch {
    // Never blocks the result.
  }
}

/** A game's state or score changed: rebuild its player lines and its rating change to match, in one piece. */
export async function onGameFinished(svc: SupabaseClient, source: Source, id: string): Promise<void> {
  const told = await change(async () => {
    const f = await factsOf(svc, source, id);
    if (!f) return null;
    const writes: Write[] = [{ op: 'delete', table: 'player_stats', where: { source, source_id: id } }];
    const scored = f.finished && f.homeScore != null && f.awayScore != null;
    const teamGame = !!f.homeTeam && !!f.awayTeam && f.homeTeam !== f.awayTeam;
    const lines = f.finished ? await playerLines(svc, f, teamGame, scored) : [];
    if (lines.length) writes.push({ op: 'insert', table: 'player_stats', rows: lines });

    // Rating: team against team, with a score, once per game. A changed or withdrawn score gives back what it moved.
    const { data: existing } = await svc.from('rating_events').select('*').eq('source_id', id).maybeSingle();
    const ex = existing as RatingEvent | null;
    const counts = teamGame && scored && !!f.sportId;
    if (counts && ex && ex.home_team_id === f.homeTeam && ex.away_team_id === f.awayTeam && ex.home_score === f.homeScore && ex.away_score === f.awayScore) {
      await applyChange(svc, { writes });
      return null;
    }
    const teams = new Map<string, Awaited<ReturnType<typeof ratingStep>> & { now: number; played: number; last: number }>();
    const get = async (team: string, sport: string) => {
      const k = `${team}:${sport}`;
      if (!teams.has(k)) {
        const r = await ratingStep(svc, team, sport);
        teams.set(k, { ...r, now: r.rating, played: r.games, last: 0 });
      }
      return teams.get(k)!;
    };
    if (ex) {
      for (const [team, before, after] of [[ex.home_team_id, ex.home_before, ex.home_after], [ex.away_team_id, ex.away_before, ex.away_after]] as const) {
        const t = await get(team, ex.sport_id);
        t.now -= after - before;
        t.played = Math.max(0, t.played - 1);
      }
      writes.push({ op: 'delete', table: 'rating_events', where: { source_id: id }, expect: 1 });
    }
    let bands: { before: Record<string, Band>; h: number; a: number; hGames: number; aGames: number } | null = null;
    if (counts) {
      const h = await get(f.homeTeam!, f.sportId!);
      const a = await get(f.awayTeam!, f.sportId!);
      const all = await sportRatings(svc, f.sportId!);
      bands = { before: { [f.homeTeam!]: bandOf({ rating: h.now, games: h.played }, all), [f.awayTeam!]: bandOf({ rating: a.now, games: a.played }, all) }, h: h.now, a: a.now, hGames: h.played, aGames: a.played };
      const next = eloUpdate({ rating: h.now, games: h.played }, { rating: a.now, games: a.played }, resultOf('home', f.homeScore!, f.awayScore!), { goalDiff: f.homeScore! - f.awayScore! });
      writes.push({
        op: 'insert',
        table: 'rating_events',
        row: {
          sport_id: f.sportId,
          source,
          source_id: id,
          home_team_id: f.homeTeam,
          away_team_id: f.awayTeam,
          home_before: h.now,
          away_before: a.now,
          home_after: next.home,
          away_after: next.away,
          home_score: f.homeScore,
          away_score: f.awayScore,
        },
      });
      for (const [t, to] of [[h, next.home], [a, next.away]] as const) {
        t.last = to - t.now;
        t.now = to;
        t.played += 1;
      }
    }
    for (const t of teams.values()) writes.push(t.write(t.now, t.played, t.last));
    try {
      await applyChange(svc, { writes });
    } catch (err) {
      // Two first games of the same team at once: both tried to start its rating.
      if (err instanceof DbError && err.code === '23505') throw new StaleError();
      throw err;
    }
    return bands ? { f, first: !ex, bands, home: teams.get(`${f.homeTeam}:${f.sportId}`)!, away: teams.get(`${f.awayTeam}:${f.sportId}`)! } : null;
  });
  if (!told) return;
  const { f, bands } = told;
  if (told.first) await tellTeamFollowers(svc, f.homeTeam!, f.awayTeam!, `${f.homeName ?? 'Home'} ${f.homeScore}-${f.awayScore} ${f.awayName ?? 'Away'}`, f.homeName, f.awayName);
  const after = await sportRatings(svc, f.sportId!);
  for (const [team, was, row] of [
    [f.homeTeam!, bands.h, { rating: told.home.now, games: told.home.played }],
    [f.awayTeam!, bands.a, { rating: told.away.now, games: told.away.played }],
  ] as const) {
    const band = bandOf(row, after);
    if (band === bands.before[team] || band === 'new') continue;
    const { data: members } = await svc.from('team_members').select('user_id').eq('team_id', team);
    const names = await teamNames(svc, [team]);
    await notifyUsers(((members ?? []) as { user_id: string }[]).map((m) => m.user_id), 'team_band_changed', {
      teamId: team,
      title: names.get(team) ?? 'Your team',
      band,
      label: BAND_LABELS[band],
      up: row.rating > was,
    });
  }
}

async function playerLines(svc: SupabaseClient, f: Facts, teamGame: boolean, scored: boolean): Promise<Json[]> {
  const { source, id } = f;
  // Player lines: scoreboard roster when one ran, otherwise the players who joined the game.
  const stats = await boardStats(svc, source, id);
  const lines: Json[] = [];
  if (stats && stats.length) {
    for (const s of stats) {
      lines.push({
        user_id: s.userId,
        source,
        source_id: id,
        sport_id: f.sportId,
        team_id: s.side === 'home' ? f.homeTeam : f.awayTeam,
        opponent: s.side === 'home' ? f.awayName : f.homeName,
        played_at: f.playedAt,
        result: scored ? resultOf(s.side, f.homeScore!, f.awayScore!) : null,
        goals: s.goals,
        assists: s.assists,
        cards: s.cards,
        mvp: s.mvp,
      });
    }
  } else if (f.participants.length) {
    let homeMembers = new Set<string>();
    let awayMembers = new Set<string>();
    if (teamGame) {
      const { data: hm } = await svc.from('team_members').select('user_id').eq('team_id', f.homeTeam!);
      const { data: am } = await svc.from('team_members').select('user_id').eq('team_id', f.awayTeam!);
      homeMembers = new Set(((hm ?? []) as { user_id: string }[]).map((m) => m.user_id));
      awayMembers = new Set(((am ?? []) as { user_id: string }[]).map((m) => m.user_id));
    }
    for (const u of [...new Set(f.participants)]) {
      const side: 'home' | 'away' | null = homeMembers.has(u) ? 'home' : awayMembers.has(u) ? 'away' : null;
      lines.push({
        user_id: u,
        source,
        source_id: id,
        sport_id: f.sportId,
        team_id: side === 'home' ? f.homeTeam : side === 'away' ? f.awayTeam : null,
        opponent: side === 'home' ? f.awayName : side === 'away' ? f.homeName : null,
        played_at: f.playedAt,
        result: side && scored ? resultOf(side, f.homeScore!, f.awayScore!) : null,
        goals: 0,
        assists: 0,
        cards: 0,
        mvp: false,
      });
    }
  }
  return [...new Map(lines.map((l) => [l['user_id'], l])).values()];
}

// --- Reads: player records ----------------------------------------------------------------------

export async function recordFor(svc: SupabaseClient, userId: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const { data } = await svc.from('player_stats').select('*').eq('user_id', userId).order('played_at', { ascending: false }).limit(1000);
  const rows = (data ?? []) as { source_id: string; sport_id: string | null; played_at: string; result: GameResult | null; goals: number; assists: number; cards: number; mvp: boolean; opponent: string | null }[];
  const sportIds = [...new Set(rows.map((r) => r.sport_id).filter((s): s is string => !!s))];
  const { data: sports } = sportIds.length ? await svc.from('sports').select('id,name').in('id', sportIds) : { data: [] };
  const sportName = new Map(((sports ?? []) as { id: string; name: string }[]).map((s) => [s.id, s.name]));
  const lines: StatLine[] = rows.map((r) => ({
    sourceId: r.source_id,
    sport: sportName.get(r.sport_id ?? '') ?? 'Other',
    playedAt: r.played_at,
    result: r.result,
    goals: r.goals,
    assists: r.assists,
    cards: r.cards,
    mvp: r.mvp,
    opponent: r.opponent,
  }));
  // Races count as activity too (only published results, only the runner's own entries).
  const { data: entries } = await svc.from('race_entries').select('id,distance_id,status').eq('user_id', userId);
  const conf = ((entries ?? []) as { id: string; distance_id: string; status: string }[]).filter((e) => e.status === 'confirmed');
  const { data: dists } = conf.length ? await svc.from('race_distances').select('id,starts_at,results_published').in('id', [...new Set(conf.map((e) => e.distance_id))]) : { data: [] };
  const raceDates = ((dists ?? []) as { starts_at: string; results_published: boolean }[]).filter((d) => d.results_published).map((d) => d.starts_at);
  const dates = [...lines.map((l) => l.playedAt), ...raceDates];
  return {
    record: buildRecord(lines),
    grid: activityGrid(dates, 52, now),
    streak: weekStreak(dates, now),
    season: seasonRecap(lines, now.getUTCFullYear()),
    recent: lines.slice(0, 10),
  };
}

// --- Reads: teams -------------------------------------------------------------------------------

async function teamGames(svc: SupabaseClient, teamIds: string[]): Promise<TeamGame[]> {
  if (!teamIds.length) return [];
  const games: TeamGame[] = [];
  const [fh, fa] = await Promise.all([
    svc.from('fixtures').select('id,home_team_id,away_team_id,home_score,away_score,status,starts_at,created_at').in('home_team_id', teamIds),
    svc.from('fixtures').select('id,home_team_id,away_team_id,home_score,away_score,status,starts_at,created_at').in('away_team_id', teamIds),
  ]);
  const seen = new Set<string>();
  for (const f of [...((fh.data ?? []) as Record<string, unknown>[]), ...((fa.data ?? []) as Record<string, unknown>[])]) {
    if (seen.has(String(f['id'])) || f['status'] !== 'finished' || f['home_score'] == null || !f['home_team_id'] || !f['away_team_id']) continue;
    seen.add(String(f['id']));
    games.push({ id: String(f['id']), playedAt: String(f['starts_at'] ?? f['created_at']), homeId: String(f['home_team_id']), awayId: String(f['away_team_id']), homeScore: Number(f['home_score']), awayScore: Number(f['away_score']) });
  }
  const [ch, co] = await Promise.all([
    svc.from('challenges').select('team_id,opponent_team_id,match_id').in('team_id', teamIds),
    svc.from('challenges').select('team_id,opponent_team_id,match_id').in('opponent_team_id', teamIds),
  ]);
  const links = [...((ch.data ?? []) as { team_id: string; opponent_team_id: string | null; match_id: string | null }[]), ...((co.data ?? []) as { team_id: string; opponent_team_id: string | null; match_id: string | null }[])].filter(
    (c) => c.match_id && c.opponent_team_id,
  );
  const mids = [...new Set(links.map((l) => l.match_id!))];
  if (mids.length) {
    const { data: ms } = await svc.from('matches').select('id,starts_at,status,home_score,away_score').in('id', mids);
    for (const m of (ms ?? []) as { id: string; starts_at: string; status: string; home_score: number | null; away_score: number | null }[]) {
      if (m.status !== 'finished' || m.home_score == null || m.away_score == null || seen.has(m.id)) continue;
      const l = links.find((x) => x.match_id === m.id)!;
      seen.add(m.id);
      games.push({ id: m.id, playedAt: m.starts_at, homeId: l.team_id, awayId: l.opponent_team_id!, homeScore: m.home_score, awayScore: m.away_score });
    }
  }
  return games.sort((a, b) => a.playedAt.localeCompare(b.playedAt));
}

export async function bandsFor(svc: SupabaseClient, sportId: string, teamIds: string[]): Promise<Map<string, { band: Band; label: string; trend: number }>> {
  const all = await sportRatings(svc, sportId);
  const out = new Map<string, { band: Band; label: string; trend: number }>();
  for (const t of teamIds) {
    const r = all.find((x) => x.team_id === t) ?? { rating: RATING_START, games: 0, last_delta: 0 };
    const band = bandOf(r, all);
    out.set(t, { band, label: BAND_LABELS[band], trend: Math.sign(r.last_delta) });
  }
  return out;
}

export async function getTeamRecord(svc: SupabaseClient, teamId: string) {
  const { data: t } = await svc.from('teams').select('id,name,sport_id').eq('id', teamId).maybeSingle();
  const team = t as { id: string; name: string; sport_id: string } | null;
  if (!team) throw new ActionError(404, 'Team not found.');
  const games = await teamGames(svc, [teamId]);
  const rec = teamRecord(teamId, games);
  const opponents = [...new Set(games.map((g) => (g.homeId === teamId ? g.awayId : g.homeId)))];
  const names = await teamNames(svc, opponents);
  const recentOpp = [...games].reverse().map((g) => (g.homeId === teamId ? g.awayId : g.homeId)).filter((v, i, arr) => arr.indexOf(v) === i).slice(0, 5);
  const band = (await bandsFor(svc, team.sport_id, [teamId])).get(teamId)!;
  return {
    team: { id: team.id, name: team.name },
    band,
    record: { ...rec, biggestWin: rec.biggestWin ? { ...rec.biggestWin, opponent: names.get(rec.biggestWin.homeId === teamId ? rec.biggestWin.awayId : rec.biggestWin.homeId) ?? 'Opponent' } : null },
    headToHead: recentOpp.map((o) => ({ teamId: o, name: names.get(o) ?? 'Opponent', ...headToHead(games, teamId, o) })),
  };
}

/** Head-to-head and both bands for a versus header. */
export async function versus(svc: SupabaseClient, homeId: string, awayId: string) {
  const { data: t } = await svc.from('teams').select('id,sport_id').eq('id', homeId).maybeSingle();
  const sportId = (t as { sport_id: string } | null)?.sport_id;
  if (!sportId) throw new ActionError(404, 'Team not found.');
  const games = await teamGames(svc, [homeId]);
  const bands = await bandsFor(svc, sportId, [homeId, awayId]);
  return { home: bands.get(homeId), away: bands.get(awayId), headToHead: headToHead(games, homeId, awayId) };
}

async function teamSlots(svc: SupabaseClient, teamId: string): Promise<Set<string>> {
  const { data: members } = await svc.from('team_members').select('user_id').eq('team_id', teamId);
  const ids = ((members ?? []) as { user_id: string }[]).map((m) => m.user_id);
  if (!ids.length) return new Set();
  const { data } = await svc.from('user_availability').select('user_id,day,time_band').in('user_id', ids);
  // A slot counts when at least a third of the squad (and at least two people) is free then.
  const counts = new Map<string, number>();
  for (const r of (data ?? []) as { day: number; time_band: string }[]) counts.set(`${r.day}-${r.time_band}`, (counts.get(`${r.day}-${r.time_band}`) ?? 0) + 1);
  const need = Math.max(2, Math.ceil(ids.length / 3));
  return new Set([...counts.entries()].filter(([, n]) => n >= Math.min(need, ids.length)).map(([k]) => k));
}

export async function suggestOpponents(svc: SupabaseClient, userId: string, teamId: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const { data: t } = await svc.from('teams').select('id,name,sport_id,area,lat,lng').eq('id', teamId).maybeSingle();
  const team = t as { id: string; name: string; sport_id: string; area: string | null; lat: number | null; lng: number | null } | null;
  if (!team) throw new ActionError(404, 'Team not found.');
  const { data: me } = await svc.from('team_members').select('role').eq('team_id', teamId).eq('user_id', userId).maybeSingle();
  if (!me) throw new ActionError(403, 'Only team members can see suggestions.');
  const { data: cands } = await svc.from('teams').select('id,name,logo_url,area,lat,lng,sport_id').eq('sport_id', team.sport_id).limit(300);
  const others = await withoutHidden(svc, ((cands ?? []) as { id: string; name: string; logo_url: string | null; area: string | null; lat: number | null; lng: number | null }[]).filter((c) => c.id !== teamId), userId);
  if (!others.length) return { suggestions: [] };
  const ratings = await sportRatings(svc, team.sport_id);
  const mine = ratings.find((r) => r.team_id === teamId);
  const games = await teamGames(svc, [teamId]);
  const mySlots = await teamSlots(svc, teamId);
  const bands = await bandsFor(svc, team.sport_id, others.map((o) => o.id));
  const recentCut = now.getTime() - 14 * 86_400_000;
  const scored = [];
  for (const o of others.slice(0, 60)) {
    const r = ratings.find((x) => x.team_id === o.id);
    const gap = mine && r && mine.games >= 3 && r.games >= 3 ? r.rating - mine.rating : null;
    const km = team.lat != null && team.lng != null && o.lat != null && o.lng != null ? distanceKm({ lat: team.lat, lng: team.lng }, { lat: o.lat, lng: o.lng }) : null;
    const sameArea = !!team.area && !!o.area && team.area.toLowerCase() === o.area.toLowerCase();
    const playedRecently = games.some((g) => (g.homeId === o.id || g.awayId === o.id) && new Date(g.playedAt).getTime() > recentCut);
    const shared = sharedFreeSlots(mySlots, await teamSlots(svc, o.id));
    const s = opponentScore({ ratingGap: gap, km, sameArea, sharedSlots: shared, playedRecently });
    scored.push({ team: o, ...s, band: bands.get(o.id)!, sharedSlots: shared });
  }
  return { suggestions: scored.sort((a, b) => b.score - a.score).slice(0, 8) };
}

// --- Reads: games for you -----------------------------------------------------------------------

export async function gamesForYou(svc: SupabaseClient, userId: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const [{ data: prof }, { data: mySports }, { data: avail }, { data: games }, { data: joined }] = await Promise.all([
    svc.from('profiles').select('lat,lng,area,gender').eq('id', userId).maybeSingle(),
    svc.from('user_sports').select('sport_id,level').eq('user_id', userId),
    svc.from('user_availability').select('day,time_band').eq('user_id', userId),
    svc.from('matches').select('id,sport_id,starts_at,lat,lng,area,level,capacity,status,visibility,crowd').eq('status', 'open').gt('starts_at', now.toISOString()).limit(300),
    svc.from('match_participants').select('match_id,status').eq('user_id', userId),
  ]);
  if (await isMinor(svc, userId, now)) return { ranked: [] };
  const { data: perSport } = await svc.from('play_times').select('sport_id,day,time_band').eq('user_id', userId);
  const p = (prof ?? {}) as { lat: number | null; lng: number | null; area: string | null; gender?: string | null };
  const gender = (p.gender ?? '').trim().toLowerCase();
  const forMe = (crowd: string | null | undefined) => !crowd || crowd === 'adults' || (crowd === 'women' ? /^(w|f)/.test(gender) : /^m/.test(gender));
  const sports = new Map(((mySports ?? []) as { sport_id: string; level: string }[]).map((s) => [s.sport_id, s.level]));
  const slots = new Set(((avail ?? []) as { day: number; time_band: string }[]).map((a) => `${a.day}-${a.time_band}`));
  const mine = new Set(((joined ?? []) as { match_id: string; status: string }[]).filter((j) => j.status === 'joined').map((j) => j.match_id));
  const list = ((games ?? []) as { id: string; sport_id: string; starts_at: string; lat: number | null; lng: number | null; area: string | null; level: string | null; capacity: number | null; visibility: string; crowd?: string | null }[]).filter(
    (g) => g.visibility !== 'private' && !mine.has(g.id) && forMe(g.crowd),
  );
  const times = (perSport ?? []) as Slot[];
  const ids = list.map((g) => g.id);
  const { data: parts } = ids.length ? await svc.from('match_participants').select('match_id,status').in('match_id', ids) : { data: [] };
  const counts = new Map<string, number>();
  for (const r of (parts ?? []) as { match_id: string; status: string }[]) if (r.status === 'joined') counts.set(r.match_id, (counts.get(r.match_id) ?? 0) + 1);
  const ranked = list.map((g) => {
    const local = new Date(new Date(g.starts_at).getTime() + 2 * 3_600_000);
    const h = local.getUTCHours();
    const band = h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
    const s = gameScore({
      sportMatch: sports.has(g.sport_id),
      levelMatch: g.level && sports.has(g.sport_id) ? sports.get(g.sport_id) === g.level : null,
      km: p.lat != null && p.lng != null && g.lat != null && g.lng != null ? distanceKm({ lat: p.lat, lng: p.lng }, { lat: g.lat, lng: g.lng }) : null,
      sameArea: !!p.area && !!g.area && p.area.toLowerCase() === g.area.toLowerCase(),
      // The times given for this sport; for a sport with none, the times given in general.
      slotMatch: times.some((t) => t.sport_id === g.sport_id)
        ? times.some((t) => t.sport_id === g.sport_id && t.day === local.getUTCDay() && t.time_band === band)
        : slots.has(`${local.getUTCDay()}-${band}`),
      spotsLeft: g.capacity == null ? Number.MAX_SAFE_INTEGER : Math.max(0, g.capacity - (counts.get(g.id) ?? 0)),
      hoursAway: (new Date(g.starts_at).getTime() - now.getTime()) / 3_600_000,
    });
    return { matchId: g.id, ...s };
  });
  return { ranked: ranked.sort((a, b) => b.score - a.score).slice(0, 30) };
}

// --- My week ------------------------------------------------------------------------------------

type Slot = { sport_id: string; day: number; time_band: string };

export async function setMyWeek(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = myWeekSchema.parse(raw);
  await refuseIfMinor(svc, userId, "My week is for adults' pickup games. Under-18s play through their team, school or club.");
  const { data: was } = await svc.from('play_invites').select('lat,lng').eq('user_id', userId).maybeSingle();
  let lat = input.lat ?? (was as { lat: number | null } | null)?.lat ?? null;
  let lng = input.lng ?? (was as { lng: number | null } | null)?.lng ?? null;
  if (lat == null || lng == null) {
    const { data } = await svc.from('profiles').select('lat,lng').eq('id', userId).maybeSingle();
    lat = (data as { lat: number | null } | null)?.lat ?? null;
    lng = (data as { lng: number | null } | null)?.lng ?? null;
  }
  // The profile's area is only a name; use a pinned place of theirs (home ground, a usual pitch) before giving up.
  if (lat == null || lng == null) {
    const { data: places } = await svc.from('user_places').select('lat,lng').eq('user_id', userId);
    const pinned = ((places ?? []) as { lat: number | null; lng: number | null }[]).find((p) => p.lat != null && p.lng != null);
    if (pinned) ({ lat, lng } = pinned);
  }
  if (input.invite && input.slots.length && (lat == null || lng == null)) {
    throw new ActionError(400, 'Allow your location, or pin your usual place to play under You, so nearby organisers can find you. Or save without invites.');
  }
  await svc.from('play_times').delete().eq('user_id', userId).eq('sport_id', input.sportId);
  if (input.slots.length) {
    const { error } = await svc.from('play_times').insert(input.slots.map((s) => ({ user_id: userId, sport_id: input.sportId, day: s.day, time_band: s.timeBand })));
    if (error) throw new ActionError(500, 'Could not save your week.');
  }
  await svc.from('play_invites').upsert({ user_id: userId, invite: input.invite, radius_km: Math.round(input.radiusKm), lat, lng }, { onConflict: 'user_id' });
  // Suggestions elsewhere read the times without the sport: keep them the sum of every sport's week.
  const { data: all } = await svc.from('play_times').select('day,time_band').eq('user_id', userId);
  const union = new Map(((all ?? []) as Slot[]).map((s) => [`${s.day}-${s.time_band}`, { user_id: userId, day: s.day, time_band: s.time_band }]));
  if (union.size) {
    await svc.from('user_availability').delete().eq('user_id', userId);
    await svc.from('user_availability').insert([...union.values()]);
  }
  return { state: 'saved' };
}

export async function myWeek(svc: SupabaseClient, userId: string) {
  const [{ data: times }, { data: prefs }, { data: general }] = await Promise.all([
    svc.from('play_times').select('sport_id,day,time_band').eq('user_id', userId),
    svc.from('play_invites').select('invite,radius_km').eq('user_id', userId).maybeSingle(),
    svc.from('user_availability').select('day,time_band').eq('user_id', userId),
  ]);
  const slot = (s: { day: number; time_band: string }) => ({ day: s.day, timeBand: s.time_band });
  const bySport = new Map<string, { day: number; timeBand: string }[]>();
  for (const t of (times ?? []) as Slot[]) bySport.set(t.sport_id, [...(bySport.get(t.sport_id) ?? []), slot(t)]);
  const p = prefs as { invite: boolean; radius_km: number } | null;
  return {
    sports: [...bySport].map(([sportId, slots]) => ({ sportId, slots })),
    invite: p?.invite ?? true,
    radiusKm: p?.radius_km ?? 10,
    general: ((general ?? []) as Slot[]).map(slot),
  };
}

async function organiserGame(svc: SupabaseClient, userId: string, matchId: string) {
  const { data } = await svc.from('matches').select('id,title,organiser_id,sport_id,starts_at,lat,lng,venue_id,status,free_notified_at,time_zone,crowd').eq('id', matchId).maybeSingle();
  const m = data as { id: string; title: string; organiser_id: string; sport_id: string; starts_at: string; lat: number | null; lng: number | null; venue_id: string | null; status: string; free_notified_at: string | null; time_zone?: string | null; crowd?: string } | null;
  if (!m) throw new ActionError(404, 'Game not found.');
  if (m.organiser_id !== userId) throw new ActionError(403, 'Only the organiser can see this.');
  let { lat, lng } = m;
  if ((lat == null || lng == null) && m.venue_id) {
    const { data: v } = await svc.from('venues').select('lat,lng').eq('id', m.venue_id).maybeSingle();
    lat = (v as { lat: number | null } | null)?.lat ?? null;
    lng = (v as { lng: number | null } | null)?.lng ?? null;
  }
  return { ...m, lat, lng };
}

/** Adults who usually play this sport then, near enough, open to invites and not yet invited today. */
async function playersFor(svc: SupabaseClient, game: { id: string; organiser_id: string; sport_id: string; starts_at: string; lat: number | null; lng: number | null; time_zone?: string | null; crowd?: string }, now: Date) {
  if (game.lat == null || game.lng == null) return [];
  const zone = zoneOr(game.time_zone);
  const { day, timeBand } = slotOf(game.starts_at, zone);
  const { data: times } = await svc.from('play_times').select('user_id').eq('sport_id', game.sport_id).eq('day', day).eq('time_band', timeBand);
  const { data: parts } = game.id ? await svc.from('match_participants').select('user_id,status').eq('match_id', game.id) : { data: [] };
  const out = new Set(((parts ?? []) as { user_id: string; status: string }[]).filter((p) => p.status === 'joined').map((p) => p.user_id));
  out.add(game.organiser_id);
  const free = ((times ?? []) as { user_id: string }[]).map((t) => t.user_id).filter((id) => !out.has(id));
  const ids = await onlyThoseWhoFit(svc, game.crowd, free);
  if (!ids.length) return [];
  const { data } = await svc.from('play_invites').select('user_id,invite,radius_km,lat,lng,last_invited_on').in('user_id', ids);
  const today = dayIn(now, zone);
  return ((data ?? []) as { user_id: string; invite: boolean; radius_km: number; lat: number | null; lng: number | null; last_invited_on: string | null }[])
    .filter((f) => f.invite && f.lat != null && f.lng != null && f.last_invited_on !== today && distanceKm({ lat: f.lat, lng: f.lng }, { lat: game.lat!, lng: game.lng! }) <= f.radius_km)
    .map((f) => f.user_id);
}

/** A game this far ahead or less can be offered to people who usually play then. */
const INVITE_DAYS = 7;
const inReach = (startsAt: string | Date, now: Date) => {
  const at = new Date(startsAt).getTime();
  return at > now.getTime() && at <= now.getTime() + INVITE_DAYS * 86_400_000;
};

/** How many nearby players usually play at this game's time. A count only: organisers never see who. */
export async function freeNearby(svc: SupabaseClient, userId: string, matchId: string, deps: Deps = {}) {
  const now = deps.now ?? new Date();
  const game = await organiserGame(svc, userId, matchId);
  if (!inReach(game.starts_at, now)) return { count: 0, eligible: false, reason: 'Invites are for the next week only.' };
  if (game.lat == null) return { count: 0, eligible: false, reason: 'Set the game location to see who plays then nearby.' };
  if (game.free_notified_at) return { count: 0, eligible: true, alreadyTold: true };
  return { count: (await playersFor(svc, game, now)).length, eligible: true, alreadyTold: false };
}

/** Below this, the preview says nothing: moving a pin around must never reveal where one person is. */
export const FREE_PREVIEW_MIN = 3;

/**
 * While a game is being created (so there is no game yet): roughly how many nearby players usually play this sport
 * then. A count only, and only when there are at least FREE_PREVIEW_MIN, so it can't locate anyone.
 */
export async function freeNearbyPreview(
  svc: SupabaseClient,
  userId: string,
  q: { sportId?: string; startsAt?: string; lat?: number | null; lng?: number | null; venueId?: string | null },
  deps: Deps = {},
) {
  const now = deps.now ?? new Date();
  if (!q.sportId || !q.startsAt) return { count: 0, eligible: false };
  const starts = new Date(q.startsAt);
  if (Number.isNaN(starts.getTime()) || !inReach(starts, now)) return { count: 0, eligible: false };
  let lat = q.lat ?? null;
  let lng = q.lng ?? null;
  if ((lat == null || lng == null) && q.venueId) {
    const { data: v } = await svc.from('venues').select('lat,lng').eq('id', q.venueId).maybeSingle();
    lat = (v as { lat: number | null } | null)?.lat ?? null;
    lng = (v as { lng: number | null } | null)?.lng ?? null;
  }
  if (lat == null || lng == null) return { count: 0, eligible: false };
  const zone = (await placeOf(svc, 'profiles', userId)).zone;
  const found = await playersFor(svc, { id: '', organiser_id: userId, sport_id: q.sportId, starts_at: starts.toISOString(), lat, lng, time_zone: zone }, now);
  return found.length >= FREE_PREVIEW_MIN ? { count: found.length, eligible: true } : { count: 0, eligible: true };
}

export async function notifyFreePlayers(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { matchId } = notifyFreePlayersSchema.parse(raw);
  const now = deps.now ?? new Date();
  const game = await organiserGame(svc, userId, matchId);
  if (game.status !== 'open') throw new ActionError(409, 'This is not open for players.');
  if (!inReach(game.starts_at, now)) throw new ActionError(409, 'Invites are for the next week only.');
  if (game.free_notified_at) throw new ActionError(409, 'You have already told nearby players about this.');
  const ids = await playersFor(svc, game, now);
  await notifyUsers(ids, 'free_tonight_game', { matchId: game.id, title: game.title, startsAt: game.starts_at });
  const today = dayIn(now, zoneOr(game.time_zone));
  for (const id of ids) await svc.from('play_invites').update({ last_invited_on: today }).eq('user_id', id);
  await svc.from('matches').update({ free_notified_at: now.toISOString() }).eq('id', game.id);
  return { state: 'told', count: ids.length };
}

// --- Backfill (once, by a platform admin) ----------------------------------------------------------

export async function backfillRecords(svc: SupabaseClient, adminId: string) {
  await requireAdmin(svc, adminId);
  const { data: ms } = await svc.from('matches').select('id,starts_at').eq('status', 'finished');
  const { data: fs } = await svc.from('fixtures').select('id,starts_at,created_at').eq('status', 'finished');
  const all = [
    ...((ms ?? []) as { id: string; starts_at: string }[]).map((m) => ({ source: 'match' as const, id: m.id, at: m.starts_at })),
    ...((fs ?? []) as { id: string; starts_at: string | null; created_at: string }[]).map((f) => ({ source: 'fixture' as const, id: f.id, at: f.starts_at ?? f.created_at })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  for (const g of all) await onGameFinished(svc, g.source, g.id);
  return { state: 'done', games: all.length };
}
