import { isEventAdmin, leagueRole } from './competitions.js';
import { recordFixture, reopenFixture } from './fixtures.js';
import { recordMatchResult, reopenMatch } from './games.js';
import { childMasks } from './roster.js';
import { DbError, StaleError, applyChange, change, commit, follows, versionOf } from './lifecycle.js';
import type { Json, Write } from './lifecycle.js';
import crypto from 'node:crypto';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  BOARD_CONTINUE_MS,
  BOARD_EARLY_MS,
  BOARD_QUIET_MS,
  boardCare,
  finalScore,
  presetFor,
  reduceScoreboard,
  scoreboardEventInputSchema,
  scoreboardSportFor,
  validateScoreboardEvent,
} from '@chabuka/shared';
import type {
  BoardCare,
  RosterPlayer,
  ScoreboardConfig,
  ScoreboardEventInput,
  ScoreboardEventRecord,
  ScoreboardSport,
  ScoreboardState,
} from '@chabuka/shared';
import { ActionError, notifyUsers } from './actions.js';
import { recordFrames, reopenFrames } from './pool.js';

// Scoreboard: the API is the only door. Tables have no client policies, so every
// permission check lives here. The live state is always computed by the shared
// reducer from the event log, never stored by hand.

const STARTERS: Record<ScoreboardSport, number> = {
  football: 11, futsal: 5, basketball: 5, netball: 7, tennis: 0, padel: 0, pool: 0,
};
const MAX_BACKDATE_MS = 6 * 60 * 60 * 1000;
const MAX_FUTURE_MS = 30_000;

// --- Row types ----------------------------------------------------------------

interface BoardRow {
  id: string;
  share_code: string;
  fixture_id: string | null;
  match_id: string | null;
  sport: ScoreboardSport;
  config: ScoreboardConfig;
  home_name: string;
  away_name: string;
  home_team_id: string | null;
  away_team_id: string | null;
  status: 'setup' | 'live' | 'paused' | 'break' | 'ended';
  official_id: string | null;
  /** Runs the clock only (start/end periods, pause/resume, timeouts). */
  timekeeper_id?: string | null;
  appointed_by: string | null;
  created_by: string;
  pool_match_id?: string | null;
  court_id?: string | null;
  home_score: number;
  away_score: number;
  mvp_player_id: string | null;
  result_posted: boolean;
  last_seq: number;
  started_at: string | null;
  ended_at: string | null;
  /** When it was last scored. */
  last_event_at?: string | null;
  /** Set once its game is settled: nothing more can be scored. */
  closed_reason?: string | null;
  version?: number | null;
}

/** Is anyone still tending this scoreboard, or is it waiting for someone to say what happened? */
const careOf = (b: BoardRow, now = Date.now()): BoardCare => boardCare({ status: b.status, lastEventAt: b.last_event_at ?? null, closedReason: b.closed_reason ?? null, sport: b.sport }, now);

interface PlayerRow {
  id: string;
  scoreboard_id: string;
  side: 'home' | 'away';
  user_id: string | null;
  name: string;
  number: number | null;
  starter: boolean;
}

interface EventRow {
  id: string;
  scoreboard_id: string;
  seq: number;
  client_id: string;
  type: ScoreboardEventRecord['type'];
  at: number | string;
  payload: Record<string, unknown>;
  voided: boolean;
}

export interface PublicBoard {
  shareCode: string;
  sport: ScoreboardSport;
  config: ScoreboardConfig;
  homeName: string;
  awayName: string;
  status: BoardRow['status'];
  homeScore: number;
  awayScore: number;
  officialName: string | null;
  mvpPlayerId: string | null;
  resultPosted: boolean;
  startedAt: string | null;
  endedAt: string | null;
  /** Server time when this was read, so viewers can correct their clocks. */
  serverNow: number;
  title: string | null;
  /** open: being scored. quiet: nobody has scored for hours. stopped: too old to carry on. closed: the game is settled. */
  care: BoardCare;
  closedReason: string | null;
  lastEventAt: string | null;
  /** The game's own final score, which is the truth however it was entered. */
  result: { home: number; away: number; confirmed: boolean } | null;
}

export interface BoardBundle {
  board: PublicBoard;
  roster: { id: string; side: 'home' | 'away'; name: string; number: number | null; starter: boolean }[];
  events: ScoreboardEventRecord[];
}

export interface ControlBundle extends BoardBundle {
  id: string;
  isOfficial: boolean;
  isTimekeeper: boolean;
  timekeeper: { userId: string; name: string } | null;
  canManage: boolean;
  fixtureId: string | null;
  matchId: string | null;
  competitionId: string | null;
  /** A level score needs a winner on penalties. */
  knockout: boolean;
  /** People who can be appointed straight from the line-ups (account holders only). */
  candidates: { userId: string; name: string }[];
  /** A pickup game: sides are chosen by hand, so players can swap sides before kickoff. */
  pickup: boolean;
}

// --- Loading ---------------------------------------------------------------------

export async function loadBoard(service: SupabaseClient, by: { id?: string; code?: string }): Promise<BoardRow> {
  const q = service.from('scoreboards').select('*');
  const { data, error } = await (by.id ? q.eq('id', by.id) : q.eq('share_code', by.code ?? '')).maybeSingle();
  if (error) throw new ActionError(500, 'Could not load the scoreboard.');
  if (!data) throw new ActionError(404, 'Scoreboard not found.');
  return data as BoardRow;
}

async function loadPlayers(service: SupabaseClient, boardId: string): Promise<PlayerRow[]> {
  const { data, error } = await service.from('scoreboard_players').select('*').eq('scoreboard_id', boardId).order('created_at');
  if (error) throw new ActionError(500, 'Could not load the line-ups.');
  const rows = (data ?? []) as PlayerRow[];
  // Anyone with the link can watch, so a child is named in short unless a guardian has allowed the full name.
  const masks = await childMasks(service, rows.flatMap((r) => (r.user_id ? [r.user_id] : [])), null);
  return rows.map((r) => ({ ...r, name: (r.user_id && masks.get(r.user_id)?.name) || r.name }));
}

async function loadEvents(service: SupabaseClient, boardId: string): Promise<EventRow[]> {
  const { data, error } = await service.from('scoreboard_events').select('*').eq('scoreboard_id', boardId).order('seq');
  if (error) throw new ActionError(500, 'Could not load the events.');
  return (data ?? []) as EventRow[];
}

function toRecord(row: EventRow): ScoreboardEventRecord {
  const p = row.payload ?? {};
  return {
    seq: row.seq,
    clientId: row.client_id,
    type: row.type,
    at: Number(row.at),
    ...(row.voided ? { voided: true } : {}),
    ...(p['side'] ? { side: p['side'] as 'home' | 'away' } : {}),
    ...(p['playerId'] ? { playerId: String(p['playerId']) } : {}),
    ...(p['assistId'] ? { assistId: String(p['assistId']) } : {}),
    ...(p['inId'] ? { inId: String(p['inId']) } : {}),
    ...(p['outId'] ? { outId: String(p['outId']) } : {}),
    ...(p['card'] ? { card: p['card'] as 'yellow' | 'red' } : {}),
    ...(p['foul'] ? { foul: p['foul'] as 'personal' | 'technical' | 'unsportsmanlike' } : {}),
    ...(typeof p['points'] === 'number' ? { points: p['points'] } : {}),
    ...(p['ownGoal'] ? { ownGoal: true } : {}),
    ...(p['note'] ? { note: String(p['note']) } : {}),
    ...(p['breaker'] ? { breaker: p['breaker'] as 'home' | 'away' } : {}),
    ...(p['runout'] ? { runout: true } : {}),
    ...(typeof p['innings'] === 'number' ? { innings: p['innings'] } : {}),
  };
}

function toRoster(rows: PlayerRow[]): RosterPlayer[] {
  return rows.map((p) => ({ id: p.id, side: p.side, name: p.name, number: p.number, starter: p.starter }));
}

function stateOf(board: BoardRow, players: PlayerRow[], events: ScoreboardEventRecord[]): ScoreboardState {
  return reduceScoreboard(board.config, toRoster(players), events);
}

async function gameTitle(service: SupabaseClient, board: BoardRow): Promise<string | null> {
  if (board.match_id) {
    const { data } = await service.from('matches').select('title').eq('id', board.match_id).maybeSingle();
    return (data as { title?: string } | null)?.title ?? null;
  }
  return `${board.home_name} vs ${board.away_name}`;
}

/** Which game this scoreboard belongs to. */
const gameOf = (b: BoardRow): { table: 'matches' | 'fixtures' | 'pool_matches'; id: string } =>
  b.match_id ? { table: 'matches', id: b.match_id } : b.fixture_id ? { table: 'fixtures', id: b.fixture_id } : { table: 'pool_matches', id: b.pool_match_id ?? '' };

async function resultOf(service: SupabaseClient, board: BoardRow): Promise<PublicBoard['result']> {
  if (!board.closed_reason) return null;
  const g = gameOf(board);
  const { data } = await service.from(g.table).select('*').eq('id', g.id).maybeSingle();
  const r = data as Record<string, unknown> | null;
  if (!r || r['status'] !== 'finished') return null;
  const [home, away] = g.table === 'pool_matches' ? [r['frames_a'], r['frames_b']] : [r['home_score'], r['away_score']];
  return typeof home === 'number' && typeof away === 'number' ? { home, away, confirmed: r['result_confirmed'] !== false } : null;
}

async function publicBoard(service: SupabaseClient, board: BoardRow): Promise<PublicBoard> {
  let officialName: string | null = null;
  if (board.official_id) {
    const { data } = await service.from('profiles').select('name').eq('id', board.official_id).maybeSingle();
    officialName = (data as { name?: string | null } | null)?.name ?? null;
  }
  return {
    shareCode: board.share_code,
    sport: board.sport,
    config: board.config,
    homeName: board.home_name,
    awayName: board.away_name,
    status: board.status,
    homeScore: board.home_score,
    awayScore: board.away_score,
    officialName,
    mvpPlayerId: board.mvp_player_id,
    resultPosted: board.result_posted,
    startedAt: board.started_at,
    endedAt: board.ended_at,
    serverNow: Date.now(),
    title: await gameTitle(service, board),
    care: careOf(board),
    closedReason: board.closed_reason ?? null,
    lastEventAt: board.last_event_at ?? null,
    result: await resultOf(service, board),
  };
}

export async function bundleOf(service: SupabaseClient, board: BoardRow): Promise<BoardBundle> {
  const [players, events, pub] = await Promise.all([loadPlayers(service, board.id), loadEvents(service, board.id), publicBoard(service, board)]);
  return {
    board: pub,
    roster: players.map((p) => ({ id: p.id, side: p.side, name: p.name, number: p.number, starter: p.starter })),
    events: events.map(toRecord),
  };
}

export async function getPublicScoreboard(service: SupabaseClient, code: string): Promise<BoardBundle> {
  if (!/^[A-Za-z0-9_-]{6,32}$/.test(code)) throw new ActionError(404, 'Scoreboard not found.');
  return bundleOf(service, await loadBoard(service, { code }));
}

// --- Permissions ------------------------------------------------------------------

interface GameContext {
  organiserId: string;
  /** The league this fixture belongs to: its organisers and scorers keep score too. */
  leagueId?: string | null;
  /** The school or club running it: its admins may too. */
  orgId?: string | null;
  teamIds: string[];
  sportId: string;
  title: string;
  homeTeamId: string | null;
  awayTeamId: string | null;
  homeName: string | null;
  awayName: string | null;
  fixtureId: string | null;
  matchId: string | null;
}

async function loadGameContext(
  service: SupabaseClient,
  target: { fixtureId?: string; matchId?: string },
  requireOpen = true,
): Promise<GameContext> {
  if (target.fixtureId) {
    const { data: f } = await service
      .from('fixtures')
      .select('id,competition_id,home_team_id,away_team_id,status')
      .eq('id', target.fixtureId)
      .maybeSingle();
    const fixture = f as { id: string; competition_id: string; home_team_id: string; away_team_id: string; status: string } | null;
    if (!fixture) throw new ActionError(404, 'Fixture not found.');
    const { data: c } = await service.from('competitions').select('organiser_id,org_id,sport_id,name,status,league_id').eq('id', fixture.competition_id).maybeSingle();
    const comp = c as { organiser_id: string; org_id?: string | null; sport_id: string; name: string; status: string; league_id?: string | null } | null;
    if (!comp) throw new ActionError(404, 'Tournament not found.');
    if (requireOpen && fixture.status !== 'scheduled') throw new ActionError(409, fixture.status === 'finished' ? 'This fixture already has a result.' : 'This fixture is not on the schedule right now.');
    if (requireOpen && comp.status !== 'live') throw new ActionError(409, 'This tournament is not live.');
    const { data: teams } = await service.from('teams').select('id,name').in('id', [fixture.home_team_id, fixture.away_team_id]);
    const names = new Map(((teams ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
    return {
      organiserId: comp.organiser_id,
      orgId: comp.org_id ?? null,
      leagueId: comp.league_id ?? null,
      teamIds: [fixture.home_team_id, fixture.away_team_id],
      sportId: comp.sport_id,
      title: comp.name,
      homeTeamId: fixture.home_team_id,
      awayTeamId: fixture.away_team_id,
      homeName: names.get(fixture.home_team_id) ?? 'Home',
      awayName: names.get(fixture.away_team_id) ?? 'Away',
      fixtureId: fixture.id,
      matchId: null,
    };
  }
  if (!target.matchId) throw new ActionError(400, 'Pick a fixture or a game.');
  const { data: m } = await service.from('matches').select('id,organiser_id,sport_id,title,kind,status').eq('id', target.matchId).maybeSingle();
  const match = m as { id: string; organiser_id: string; sport_id: string; title: string; kind: string; status: string } | null;
  if (!match) throw new ActionError(404, 'Game not found.');
  if (requireOpen && match.status === 'cancelled') throw new ActionError(409, 'This game was cancelled.');
  if (requireOpen && match.status === 'postponed') throw new ActionError(409, 'This game is postponed. Give it a new time first.');
  if (requireOpen && (match.status === 'finished' || match.status === 'no_result')) throw new ActionError(409, 'This game is already over.');
  let homeTeamId: string | null = null;
  let awayTeamId: string | null = null;
  let homeName: string | null = null;
  let awayName: string | null = null;
  if (match.kind === 'team-vs-team') {
    const { data: ch } = await service.from('challenges').select('team_id,opponent_team_id').eq('match_id', match.id).maybeSingle();
    const c = ch as { team_id: string; opponent_team_id: string | null } | null;
    if (c?.opponent_team_id) {
      homeTeamId = c.team_id;
      awayTeamId = c.opponent_team_id;
      const { data: teams } = await service.from('teams').select('id,name').in('id', [homeTeamId, awayTeamId]);
      const names = new Map(((teams ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
      homeName = names.get(homeTeamId) ?? 'Home';
      awayName = names.get(awayTeamId) ?? 'Away';
    }
  }
  return {
    organiserId: match.organiser_id,
    teamIds: [homeTeamId, awayTeamId].filter((x): x is string => !!x),
    sportId: match.sport_id,
    title: match.title,
    homeTeamId,
    awayTeamId,
    homeName,
    awayName,
    fixtureId: null,
    matchId: match.id,
  };
}

async function isTeamLeader(service: SupabaseClient, teamIds: string[], userId: string): Promise<boolean> {
  if (teamIds.length === 0) return false;
  const { data } = await service
    .from('team_members')
    .select('role')
    .in('team_id', teamIds)
    .eq('user_id', userId)
    .in('role', ['owner', 'captain']);
  return ((data ?? []) as unknown[]).length > 0;
}

async function canManageGame(service: SupabaseClient, ctx: GameContext, userId: string): Promise<boolean> {
  return ctx.organiserId === userId || (await isEventAdmin(service, { organiser_id: ctx.organiserId, org_id: ctx.orgId ?? null }, userId)) || !!(await leagueRole(service, ctx.leagueId, userId)) || (await isTeamLeader(service, ctx.teamIds, userId));
}

async function managerOf(service: SupabaseClient, board: BoardRow, userId: string): Promise<boolean> {
  if (board.created_by === userId) return true;
  const ctx = await loadGameContext(service, board.fixture_id ? { fixtureId: board.fixture_id } : { matchId: board.match_id ?? '' }, false).catch(() => null);
  if (ctx) return canManageGame(service, ctx, userId);
  return isTeamLeader(service, [board.home_team_id, board.away_team_id].filter((x): x is string => !!x), userId);
}

// --- Create ----------------------------------------------------------------------

export const createScoreboardSchema = z
  .object({
    fixtureId: z.string().uuid().optional(),
    matchId: z.string().uuid().optional(),
    homeName: z.string().trim().min(1).max(60).optional(),
    awayName: z.string().trim().min(1).max(60).optional(),
    home: z.array(z.string().uuid()).max(40).optional(),
    away: z.array(z.string().uuid()).max(40).optional(),
    config: z
      .object({
        periodMinutes: z.number().int().min(1).max(90).optional(),
        goldenPoint: z.boolean().optional(),
        matchTiebreak: z.boolean().optional(),
        bestOf: z.union([z.literal(3), z.literal(5)]).optional(),
      })
      .optional(),
    officialId: z.string().uuid().optional(),
  })
  .refine((v) => !!v.fixtureId !== !!v.matchId, { message: 'Pick a fixture or a game, not both.' });
export type CreateScoreboardInput = z.infer<typeof createScoreboardSchema>;

function applyOverrides(config: ScoreboardConfig, o: CreateScoreboardInput['config']): ScoreboardConfig {
  if (!o) return config;
  if (config.kind === 'periods') {
    return { ...config, ...(o.periodMinutes ? { periodMinutes: o.periodMinutes } : {}) };
  }
  if (config.kind === 'frames') return config;
  return {
    ...config,
    ...(o.goldenPoint !== undefined ? { goldenPoint: o.goldenPoint } : {}),
    ...(o.matchTiebreak !== undefined ? { matchTiebreak: o.matchTiebreak } : {}),
    ...(o.bestOf ? { bestOf: o.bestOf } : {}),
  };
}

async function namesFor(service: SupabaseClient, userIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (userIds.length === 0) return out;
  const { data } = await service.from('profiles').select('id,name').in('id', userIds);
  for (const p of (data ?? []) as { id: string; name: string | null }[]) out.set(p.id, p.name?.trim() || 'Player');
  return out;
}

export async function createScoreboard(
  service: SupabaseClient,
  userId: string,
  raw: CreateScoreboardInput,
): Promise<{ id: string; shareCode: string }> {
  const input = createScoreboardSchema.parse(raw);
  const gameVersion = await versionOf(service, input.fixtureId ? 'fixtures' : 'matches', input.fixtureId ?? input.matchId ?? '');
  const ctx = await loadGameContext(service, input.fixtureId ? { fixtureId: input.fixtureId } : { matchId: input.matchId ?? '' });
  if (!(await canManageGame(service, ctx, userId))) {
    throw new ActionError(403, 'Only the organiser or a team captain can set up the scoreboard.');
  }
  const { data: sportRow } = await service.from('sports').select('name').eq('id', ctx.sportId).maybeSingle();
  const sport = scoreboardSportFor((sportRow as { name?: string } | null)?.name);
  if (!sport) throw new ActionError(400, 'This sport does not have a scoreboard yet.');
  const config = applyOverrides(presetFor(sport), input.config);

  // Rosters: team members for team games; for a pickup game, the joined players split into sides.
  const sides: { side: 'home' | 'away'; userId: string }[] = [];
  if (ctx.homeTeamId && ctx.awayTeamId) {
    for (const [side, teamId] of [['home', ctx.homeTeamId], ['away', ctx.awayTeamId]] as const) {
      const { data } = await service.from('team_members').select('user_id').eq('team_id', teamId);
      for (const m of (data ?? []) as { user_id: string }[]) sides.push({ side, userId: m.user_id });
    }
  } else if (ctx.matchId) {
    const { data } = await service.from('match_participants').select('user_id').eq('match_id', ctx.matchId).eq('status', 'joined');
    const joined = ((data ?? []) as { user_id: string }[]).map((p) => p.user_id);
    const homePick = (input.home ?? []).filter((id) => joined.includes(id));
    const awayPick = (input.away ?? []).filter((id) => joined.includes(id) && !homePick.includes(id));
    if (homePick.length + awayPick.length > 0) {
      for (const id of homePick) sides.push({ side: 'home', userId: id });
      for (const id of awayPick) sides.push({ side: 'away', userId: id });
    } else {
      joined.forEach((id, i) => sides.push({ side: i % 2 === 0 ? 'home' : 'away', userId: id }));
    }
  }
  const names = await namesFor(service, sides.map((s) => s.userId));

  if (input.officialId) {
    const { data } = await service.from('profiles').select('id').eq('id', input.officialId).maybeSingle();
    if (!data) throw new ActionError(404, 'That person is not on Chabuka.');
  }

  const starters = STARTERS[sport];
  const target = ctx.fixtureId ? ({ table: 'fixtures', id: ctx.fixtureId } as const) : ({ table: 'matches', id: ctx.matchId! } as const);
  let created: { id: string; share_code: string } | null = null;
  for (let attempt = 0; attempt < 3 && !created; attempt++) {
    const id = crypto.randomUUID();
    const shareCode = crypto.randomBytes(6).toString('base64url');
    const lineUps = (['home', 'away'] as const).flatMap((side) =>
      sides
        .filter((s) => s.side === side)
        .map((s, i) => ({ id: crypto.randomUUID(), scoreboard_id: id, side, user_id: s.userId, name: names.get(s.userId) ?? 'Player', number: null as number | null, starter: i < starters, created_at: new Date(Date.now() + i).toISOString() })),
    );
    try {
      // The board and its line-ups arrive together, and only if the game is still there to be played.
      await applyChange(service, {
        checks: [{ ...target, version: gameVersion }],
        writes: [
          {
            op: 'insert',
            table: 'scoreboards',
            row: {
              id,
              share_code: shareCode,
              fixture_id: ctx.fixtureId,
              match_id: ctx.matchId,
              sport,
              config,
              home_name: input.homeName ?? ctx.homeName ?? 'Side A',
              away_name: input.awayName ?? ctx.awayName ?? 'Side B',
              home_team_id: ctx.homeTeamId,
              away_team_id: ctx.awayTeamId,
              official_id: input.officialId ?? null,
              appointed_by: input.officialId ? userId : null,
              created_by: userId,
              status: 'setup',
              home_score: 0,
              away_score: 0,
              result_posted: false,
              last_seq: 0,
            },
          },
          { op: 'insert', table: 'scoreboard_players', rows: lineUps },
        ],
      });
      created = { id, share_code: shareCode };
    } catch (err) {
      if (err instanceof StaleError) throw new ActionError(409, 'This game has just changed. Check it, then set up the scoreboard.');
      if (!(err instanceof DbError) || err.code !== '23505') throw err;
      const { data: existing } = await service.from('scoreboards').select('id').eq(ctx.fixtureId ? 'fixture_id' : 'match_id', target.id).maybeSingle();
      if (existing) throw new ActionError(409, 'This game already has a scoreboard.');
      // Share code clash: try another.
    }
  }
  if (!created) throw new ActionError(500, 'Could not create the scoreboard.');

  if (input.officialId && input.officialId !== userId) {
    await notifyUsers([input.officialId], 'scoreboard_appointed', {
      boardId: created.id,
      shareCode: created.share_code,
      title: `${input.homeName ?? ctx.homeName ?? 'Side A'} vs ${input.awayName ?? ctx.awayName ?? 'Side B'}`,
    });
  }
  return { id: created.id, shareCode: created.share_code };
}

// --- Reading for the control panel and entry points -------------------------------

/** Whether this game is a knockout tie, and the tournament it is in. */
export async function knockoutOf(service: SupabaseClient, board: BoardRow): Promise<{ competitionId: string | null; knockout: boolean }> {
  if (!board.fixture_id) return { competitionId: null, knockout: false };
  const { data } = await service.from('fixtures').select('competition_id,stage').eq('id', board.fixture_id).maybeSingle();
  const f = data as { competition_id: string; stage: string } | null;
  return { competitionId: f?.competition_id ?? null, knockout: f?.stage === 'knockout' };
}

export async function getControlScoreboard(service: SupabaseClient, userId: string, boardId: string): Promise<ControlBundle> {
  const board = await loadBoard(service, { id: boardId });
  const bundle = await bundleOf(service, board);
  const isOfficial = board.official_id === userId;
  const isTimekeeper = !!board.timekeeper_id && board.timekeeper_id === userId;
  const canManage = isOfficial || (await managerOf(service, board, userId));
  if (!canManage && !isTimekeeper) throw new ActionError(403, 'You are not part of this game.');
  const players = await loadPlayers(service, board.id);
  const candidates = players
    .filter((p): p is PlayerRow & { user_id: string } => !!p.user_id)
    .map((p) => ({ userId: p.user_id, name: p.name }));
  let timekeeper: ControlBundle['timekeeper'] = null;
  if (board.timekeeper_id) {
    const names = await namesFor(service, [board.timekeeper_id]);
    timekeeper = { userId: board.timekeeper_id, name: names.get(board.timekeeper_id) ?? 'Timekeeper' };
  }
  return {
    ...bundle,
    id: board.id,
    isOfficial,
    isTimekeeper,
    timekeeper,
    canManage,
    fixtureId: board.fixture_id,
    matchId: board.match_id,
    ...(await knockoutOf(service, board)),
    candidates,
    pickup: !board.home_team_id || !board.away_team_id,
  };
}

export interface TargetInfo {
  canCreate: boolean;
  board: {
    id: string;
    shareCode: string;
    status: BoardRow['status'];
    isOfficial: boolean;
    canManage: boolean;
    homeName: string;
    awayName: string;
    homeScore: number;
    awayScore: number;
    care: BoardCare;
    lastEventAt: string | null;
  } | null;
}

/** For the buttons on a fixture or game: is there a scoreboard, and may this person set one up or run it? */
export async function scoreboardForTarget(
  service: SupabaseClient,
  userId: string,
  target: { fixtureId?: string; matchId?: string },
): Promise<TargetInfo> {
  const col = target.fixtureId ? 'fixture_id' : 'match_id';
  const id = target.fixtureId ?? target.matchId;
  if (!id) throw new ActionError(400, 'Pick a fixture or a game.');
  const { data } = await service.from('scoreboards').select('*').eq(col, id).maybeSingle();
  const b = data as BoardRow | null;
  if (b) {
    const isOfficial = b.official_id === userId;
    return {
      canCreate: false,
      board: {
        id: b.id,
        shareCode: b.share_code,
        status: b.status,
        isOfficial,
        canManage: isOfficial || (await managerOf(service, b, userId)),
        homeName: b.home_name,
        awayName: b.away_name,
        homeScore: b.home_score,
        awayScore: b.away_score,
        care: careOf(b),
        lastEventAt: b.last_event_at ?? null,
      },
    };
  }
  const ctx = await loadGameContext(service, target).catch(() => null);
  return { canCreate: ctx ? await canManageGame(service, ctx, userId) : false, board: null };
}

// --- Appointment, line-ups --------------------------------------------------------

export async function appointOfficial(service: SupabaseClient, userId: string, boardId: string, officialId: string): Promise<void> {
  const board = await loadBoard(service, { id: boardId });
  if (!(await managerOf(service, board, userId))) {
    throw new ActionError(403, 'Only the organiser or a team captain can appoint the official.');
  }
  if (board.status === 'ended') throw new ActionError(409, 'This game has ended.');
  const { data } = await service.from('profiles').select('id').eq('id', officialId).maybeSingle();
  if (!data) throw new ActionError(404, 'That person is not on Chabuka.');
  const { error } = await service.from('scoreboards').update({ official_id: officialId, appointed_by: userId }).eq('id', board.id);
  if (error) throw new ActionError(500, 'Could not appoint the official.');
  const title = `${board.home_name} vs ${board.away_name}`;
  if (officialId !== userId) {
    await notifyUsers([officialId], 'scoreboard_appointed', { boardId: board.id, shareCode: board.share_code, title });
  }
  if (board.official_id && board.official_id !== officialId && board.official_id !== userId) {
    await notifyUsers([board.official_id], 'scoreboard_replaced', { shareCode: board.share_code, title });
  }
  await broadcast(service, board.share_code, { board: await publicBoard(service, { ...board, official_id: officialId }), add: [], voided: [] });
}

/** The clock-only official. Pass null to remove the timekeeper. */
export async function appointTimekeeper(service: SupabaseClient, userId: string, boardId: string, timekeeperId: string | null): Promise<void> {
  const board = await loadBoard(service, { id: boardId });
  if (board.official_id !== userId && !(await managerOf(service, board, userId))) {
    throw new ActionError(403, 'Only the organiser, a captain or the official can appoint the timekeeper.');
  }
  if (board.status === 'ended') throw new ActionError(409, 'This game has ended.');
  if (timekeeperId) {
    const { data } = await service.from('profiles').select('id').eq('id', timekeeperId).maybeSingle();
    if (!data) throw new ActionError(404, 'That person is not on Chabuka.');
  }
  const { error } = await service.from('scoreboards').update({ timekeeper_id: timekeeperId }).eq('id', board.id);
  if (error) throw new ActionError(500, 'Could not appoint the timekeeper.');
  if (timekeeperId && timekeeperId !== userId) {
    await notifyUsers([timekeeperId], 'timekeeper_appointed', { boardId: board.id, shareCode: board.share_code, title: `${board.home_name} vs ${board.away_name}` });
  }
}

/** Event types a timekeeper may record: the clock and timeouts, never the score. */
export const CLOCK_EVENT_TYPES: ReadonlySet<string> = new Set(['period_start', 'period_end', 'clock_pause', 'clock_resume', 'timeout']);

export const lineupSchema = z.object({ starters: z.array(z.string().uuid()).max(60) });
export const addPlayerSchema = z.object({
  side: z.enum(['home', 'away']),
  name: z.string().trim().min(1).max(60),
  number: z.number().int().min(0).max(999).optional(),
  starter: z.boolean().optional(),
});

async function requireRunner(service: SupabaseClient, userId: string, board: BoardRow): Promise<void> {
  if (board.official_id === userId) return;
  if (await managerOf(service, board, userId)) return;
  throw new ActionError(403, 'Only the official or a team captain can change the line-ups.');
}

export async function setLineup(service: SupabaseClient, userId: string, boardId: string, starters: string[]): Promise<void> {
  const board = await loadBoard(service, { id: boardId });
  await requireRunner(service, userId, board);
  if (board.status !== 'setup') throw new ActionError(409, 'The game has started. Use substitutions.');
  const players = await loadPlayers(service, board.id);
  const moved = players.filter((p) => starters.includes(p.id) !== p.starter);
  if (!moved.length) return;
  try {
    // Only while the game has not started: the first tap and a late line-up change can't both win.
    await applyChange(service, {
      checks: [{ table: 'scoreboards', id: board.id, version: board.version }],
      writes: moved.map((p) => ({ op: 'update', table: 'scoreboard_players', where: { id: p.id }, set: { starter: !p.starter }, expect: 1 })),
    });
  } catch (err) {
    if (err instanceof StaleError) throw new ActionError(409, 'The scoreboard has just changed. Check it and try again.');
    throw err;
  }
}

export async function addScoreboardPlayer(
  service: SupabaseClient,
  userId: string,
  boardId: string,
  input: z.infer<typeof addPlayerSchema>,
): Promise<{ id: string }> {
  const board = await loadBoard(service, { id: boardId });
  await requireRunner(service, userId, board);
  if (board.status === 'ended') throw new ActionError(409, 'This game has ended.');
  const { data, error } = await service
    .from('scoreboard_players')
    .insert({
      scoreboard_id: board.id,
      side: input.side,
      user_id: null,
      name: input.name,
      number: input.number ?? null,
      starter: board.status === 'setup' ? (input.starter ?? false) : false,
    })
    .select('id')
    .single();
  if (error) throw new ActionError(500, 'Could not add the player.');
  const bundle = await bundleOf(service, board);
  await broadcast(service, board.share_code, { board: bundle.board, roster: bundle.roster, add: [], voided: [] });
  return { id: (data as { id: string }).id };
}

/** Pickup games only: move a player to the other side before kickoff. */
export async function setPlayerSide(
  service: SupabaseClient,
  userId: string,
  boardId: string,
  playerId: string,
  side: 'home' | 'away',
): Promise<void> {
  const board = await loadBoard(service, { id: boardId });
  await requireRunner(service, userId, board);
  if (board.home_team_id && board.away_team_id) throw new ActionError(409, 'Team players stay on their own team.');
  if (board.status !== 'setup') throw new ActionError(409, 'The game has started.');
  const { data } = await service.from('scoreboard_players').select('id').eq('id', playerId).eq('scoreboard_id', board.id).maybeSingle();
  if (!data) throw new ActionError(404, 'Player not found.');
  const { error } = await service.from('scoreboard_players').update({ side, starter: false }).eq('id', playerId);
  if (error) throw new ActionError(500, 'Could not move the player.');
}

// --- Events --------------------------------------------------------------------------

export interface AddEventsResult {
  accepted: { clientId: string; seq: number }[];
  duplicates: number;
  error: { index: number; message: string } | null;
  status: BoardRow['status'];
  score: { home: number; away: number };
  care: BoardCare;
  /** These taps arrived after the game was settled: kept as history, not counted. */
  late?: { result: { home: number; away: number } | null };
}

/** The game's own time decides whether its scoreboard may be started now. */
async function refuseWrongDay(service: SupabaseClient, board: BoardRow, at: number): Promise<string | null> {
  const g = gameOf(board);
  if (g.table === 'pool_matches') return null; // called to its table by the organiser
  const { data } = await service.from(g.table).select('starts_at').eq('id', g.id).maybeSingle();
  const starts = (data as { starts_at?: string | null } | null)?.starts_at;
  if (!starts) return null;
  const from = new Date(starts).getTime();
  if (at < from - BOARD_EARLY_MS) return 'This game is on another day. Change its date first if you are playing now.';
  if (g.table === 'matches' && at > from + BOARD_CONTINUE_MS) return 'This game’s day has passed. Enter its result, or give it a new date.';
  return null;
}

function payloadOf(e: ScoreboardEventInput): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  for (const k of ['side', 'playerId', 'assistId', 'inId', 'outId', 'card', 'foul', 'points', 'ownGoal', 'note', 'breaker', 'runout', 'innings'] as const) {
    if (e[k] !== undefined) p[k] = e[k];
  }
  return p;
}

export async function addScoreboardEvents(
  service: SupabaseClient,
  userId: string,
  boardId: string,
  rawEvents: unknown[],
  now: number = Date.now(),
  /** Scoring through a court code: the court has already been checked against this board, so no account is needed. */
  via?: { sessionId: string },
): Promise<AddEventsResult> {
  // Two scorers at once take turns: whoever is second is worked out again on top of the first.
  const out = await change(() => addOnce(service, userId, boardId, rawEvents, now, via));
  if (out.added.length) await broadcast(service, out.board.share_code, { board: await publicBoard(service, out.board), add: out.added, voided: [] });
  // Someone kept scoring after the result was in, and it would have changed the score: the host should know.
  if (out.tellHost) await commit(service, { event: { entity: 'scoreboards', entity_id: boardId, type: 'late', key: `late:${boardId}`, data: out.tellHost }, writes: [] }).catch(() => null);
  return out.result;
}

async function addOnce(service: SupabaseClient, userId: string, boardId: string, rawEvents: unknown[], now: number, via?: { sessionId: string }) {
  const board = await loadBoard(service, { id: boardId });
  const clockOnly = rawEvents.every((e) => CLOCK_EVENT_TYPES.has(String((e as { type?: unknown } | null)?.type ?? '')));
  const isTimekeeper = !!board.timekeeper_id && board.timekeeper_id === userId;
  if (!via && board.official_id !== userId && !(isTimekeeper && clockOnly)) {
    throw new ActionError(403, isTimekeeper ? 'The timekeeper runs the clock; the scorekeeper records goals and cards.' : 'Only the appointed official can record events.');
  }
  const roster = toRoster(await loadPlayers(service, board.id));
  const existing = (await loadEvents(service, board.id)).map(toRecord);
  const known = new Set(existing.map((e) => e.clientId));
  const closed = !!board.closed_reason;
  let live = existing.filter((e) => !e.voided);
  let lastAt = live.length > 0 ? Math.max(...live.map((e) => e.at)) : 0;
  let lastSeq = board.last_seq;
  let tended = board.last_event_at ? new Date(board.last_event_at).getTime() : lastAt;

  const result: AddEventsResult = { accepted: [], duplicates: 0, error: null, status: board.status, score: { home: board.home_score, away: board.away_score }, care: careOf(board, now) };
  const added: ScoreboardEventRecord[] = [];
  const rows: Json[] = [];

  for (let i = 0; i < rawEvents.length; i++) {
    const parsed = scoreboardEventInputSchema.safeParse(rawEvents[i]);
    if (!parsed.success) {
      result.error = { index: i, message: parsed.error.issues[0]?.message ?? 'That event is not valid.' };
      break;
    }
    const input = parsed.data;
    if (known.has(input.clientId)) {
      result.duplicates += 1;
      continue;
    }
    // A queued tap keeps its own time, kept close to ours and never before the last event.
    const at = Math.max(Math.min(input.at, now + MAX_FUTURE_MS), now - MAX_BACKDATE_MS, lastAt);
    const event: ScoreboardEventInput = { ...input, at };
    if (!closed) {
      if (!live.length) {
        const why = await refuseWrongDay(service, board, at);
        if (why) {
          result.error = { index: i, message: why };
          break;
        }
      } else if (at - tended >= BOARD_QUIET_MS) {
        // Left alone for hours: someone has to say what happened before it counts anything more.
        result.error = { index: i, message: result.care === 'stopped' ? 'This scoreboard was left too long ago to carry on. Enter the result instead.' : 'Nobody has scored for a while. Continue the game first, or enter its result.' };
        break;
      }
      const problem = validateScoreboardEvent(board.config, roster, reduceScoreboard(board.config, roster, live), event);
      if (problem) {
        result.error = { index: i, message: problem };
        break;
      }
    }
    lastSeq += 1;
    rows.push({
      id: crypto.randomUUID(),
      scoreboard_id: board.id,
      seq: lastSeq,
      client_id: event.clientId,
      type: event.type,
      at,
      payload: { ...payloadOf(event), ...(closed ? { late: true } : {}) },
      voided: closed,
      created_by: via ? null : userId,
      created_at: new Date(now).toISOString(),
      ...(via ? { court_session_id: via.sessionId } : {}),
    });
    known.add(event.clientId);
    result.accepted.push({ clientId: event.clientId, seq: lastSeq });
    const record: ScoreboardEventRecord = { ...event, seq: lastSeq };
    live = [...live, record];
    if (!closed) added.push(record);
    lastAt = at;
    tended = at;
  }

  let after = board;
  let tellHost: Json | null = null;
  if (rows.length > 0) {
    const state = reduceScoreboard(board.config, roster, live);
    const score = finalScore(state);
    const patch: Json = { last_seq: lastSeq };
    if (closed) {
      if (score.home !== board.home_score || score.away !== board.away_score) tellHost = { home: score.home, away: score.away };
    } else {
      const first = added.find((e) => e.type === 'period_start');
      Object.assign(patch, { status: state.status, home_score: score.home, away_score: score.away, last_event_at: new Date(tended).toISOString() });
      if (first && !board.started_at) patch['started_at'] = new Date(first.at).toISOString();
      if (state.status === 'ended') patch['ended_at'] = new Date(lastAt).toISOString();
      result.status = state.status;
      result.score = score;
    }
    await saveTaps(service, board, [{ op: 'insert', table: 'scoreboard_events', rows }], patch);
    after = { ...board, ...(patch as Partial<BoardRow>) };
    result.care = careOf(after, now);
  }
  if (closed) result.late = { result: (await resultOf(service, board)) };
  return { result, added, board: after, tellHost };
}

/** Taps and the score they add up to are one change, saved only if nobody has touched the board since it was read. */
async function saveTaps(service: SupabaseClient, board: BoardRow, writes: Write[], patch: Json): Promise<void> {
  try {
    await applyChange(service, {
      checks: [{ table: 'scoreboards', id: board.id, version: board.version }],
      writes: [...writes, { op: 'update', table: 'scoreboards', where: { id: board.id }, set: patch, expect: 1 }],
    });
  } catch (err) {
    // The same tap arrived twice at once: read again, and it will be counted as a duplicate.
    if (err instanceof DbError && err.code === '23505') throw new StaleError();
    throw err;
  }
}

/** Withdraws the result this board posted, whichever kind of game it is, with the board put back as given. */
async function reopenGame(service: SupabaseClient, actor: string | null, board: BoardRow, boardSet: Json, writes: Write[]): Promise<void> {
  const opts = { boardSet, boardVersion: board.version ?? null, writes };
  const g = gameOf(board);
  if (g.table === 'matches') await reopenMatch(service, actor ?? board.created_by, g.id, opts);
  else if (g.table === 'fixtures') await reopenFixture(service, actor, g.id, opts);
  else await reopenFrames(service, actor, g.id, opts);
}

const SETTLED: Record<string, string> = {
  manual_result: 'This game’s result was entered by hand. Correct it on the game’s page.',
  awarded: 'This game was awarded by the organiser.',
  cancelled: 'This game was called off.',
  postponed: 'This game was postponed.',
  no_result: 'This game was closed without a result.',
};

export async function undoLastEvent(
  service: SupabaseClient,
  userId: string,
  boardId: string,
  via?: { sessionId: string },
): Promise<{ voidedSeq: number | null; status: BoardRow['status'] }> {
  const out = await change(async () => {
    const board = await loadBoard(service, { id: boardId });
    if (!via && board.official_id !== userId) throw new ActionError(403, 'Only the appointed official can undo.');
    if (board.closed_reason && board.closed_reason !== 'result') throw new ActionError(409, SETTLED[board.closed_reason] ?? 'This game is settled.');
    // An old game is not reopened by a stray tap on Undo.
    if (board.last_event_at && Date.now() - new Date(board.last_event_at).getTime() >= (board.closed_reason ? BOARD_CONTINUE_MS : BOARD_QUIET_MS)) {
      throw new ActionError(409, board.closed_reason ? 'This game finished a while ago. Correct its score on the game’s page.' : 'Nobody has scored for a while. Continue the game first, or enter its result.');
    }
    const players = await loadPlayers(service, board.id);
    const events = (await loadEvents(service, board.id)).map(toRecord);
    const last = [...events].reverse().find((e) => !e.voided);
    if (!last) return { board, voidedSeq: null };
    const remaining = events.filter((e) => !e.voided && e.seq !== last.seq);
    const state = stateOf(board, players, remaining);
    const score = finalScore(state);
    const patch: Json = {
      status: state.status,
      home_score: score.home,
      away_score: score.away,
      ...(state.status !== 'ended' ? { ended_at: null } : {}),
      last_event_at: remaining.length === 0 ? null : new Date().toISOString(),
      ...(remaining.length === 0 ? { started_at: null } : {}),
    };
    const write: Write = { op: 'update', table: 'scoreboard_events', where: { scoreboard_id: board.id, seq: last.seq }, set: { voided: true, voided_by: via ? null : userId }, expect: 1 };
    if (board.closed_reason) await reopenGame(service, via ? null : userId, board, patch, [write]);
    else await saveTaps(service, board, [write], patch);
    return { board: { ...board, ...(patch as Partial<BoardRow>), ...(board.closed_reason ? { closed_reason: null, result_posted: false, mvp_player_id: null } : {}) } as BoardRow, voidedSeq: last.seq };
  });
  if (out.voidedSeq !== null) await broadcast(service, out.board.share_code, { board: await publicBoard(service, out.board), add: [], voided: [out.voidedSeq] });
  return { voidedSeq: out.voidedSeq, status: out.board.status };
}

/** Carry on with a game nobody has scored for a few hours (a long break, rain). The clock stands where the last tap left it. */
export async function continueScoreboard(service: SupabaseClient, userId: string, boardId: string): Promise<{ status: BoardRow['status']; care: BoardCare }> {
  const board = await change(async () => {
    const b = await loadBoard(service, { id: boardId });
    if (b.official_id !== userId && !(await managerOf(service, b, userId))) throw new ActionError(403, 'Only the official or the host can continue this game.');
    const care = careOf(b);
    if (care === 'closed') throw new ActionError(409, SETTLED[b.closed_reason ?? ''] ?? 'This game already has its result.');
    if (care === 'stopped') throw new ActionError(409, 'This game was left too long ago to carry on. Enter its result, or give it a new date.');
    if (care === 'open') return b;
    const players = await loadPlayers(service, b.id);
    const events = (await loadEvents(service, b.id)).map(toRecord).filter((e) => !e.voided);
    const lastAt = Math.max(0, ...events.map((e) => e.at));
    const pause: ScoreboardEventInput = { clientId: crypto.randomUUID(), type: 'clock_pause', at: lastAt };
    // Stop a running clock at the last tap, so the hours away are not played time.
    const stops = !validateScoreboardEvent(b.config, toRoster(players), stateOf(b, players, events), pause);
    const seq = b.last_seq + 1;
    const patch: Json = { last_event_at: new Date().toISOString(), ...(stops ? { last_seq: seq, status: stateOf(b, players, [...events, { ...pause, seq }]).status } : {}) };
    await saveTaps(service, b, stops ? [{ op: 'insert', table: 'scoreboard_events', row: { id: crypto.randomUUID(), scoreboard_id: b.id, seq, client_id: pause.clientId, type: 'clock_pause', at: lastAt, payload: {}, voided: false, created_by: userId } }] : [], patch);
    return { ...b, ...(patch as Partial<BoardRow>) } as BoardRow;
  });
  await broadcast(service, board.share_code, { board: await publicBoard(service, board), add: [], voided: [] });
  return { status: board.status, care: careOf(board) };
}

// --- Finish: write the result into the rest of the app --------------------------------

export async function finishScoreboard(
  service: SupabaseClient,
  userId: string,
  boardId: string,
  opts: { mvpPlayerId?: string; winnerSide?: 'home' | 'away' } = {},
  via?: { sessionId: string },
): Promise<{ homeScore: number; awayScore: number }> {
  return change(async () => {
    const board = await loadBoard(service, { id: boardId });
    if (!via && board.official_id !== userId && !(await managerOf(service, board, userId))) {
      throw new ActionError(403, 'Only the official or the organiser can confirm the result.');
    }
    if (board.closed_reason || board.result_posted) throw new ActionError(409, board.closed_reason && board.closed_reason !== 'result' ? (SETTLED[board.closed_reason] ?? 'This game is settled.') : 'The result is already in.');
    const players = await loadPlayers(service, board.id);
    const state = stateOf(board, players, (await loadEvents(service, board.id)).map(toRecord));
    if (state.status !== 'ended') throw new ActionError(409, 'The game is not over yet.');
    const score = finalScore(state);
    if (opts.mvpPlayerId && !players.some((p) => p.id === opts.mvpPlayerId)) throw new ActionError(400, 'That player is not in this game.');
    // The result is worked out from this version of the board: a tap that lands first sends us round again.
    const from = { source: 'scoreboard' as const, boardVersion: board.version ?? null };
    const actor = via ? board.created_by : userId;
    const g = gameOf(board);
    if (g.table === 'pool_matches') await recordFrames(service, actor, g.id, { a: score.home, b: score.away, ...from });
    else if (g.table === 'fixtures') {
      const winner = opts.winnerSide ? (opts.winnerSide === 'home' ? board.home_team_id : board.away_team_id) : null;
      await recordFixture(service, actor, g.id, { ...score, winner, mvpPlayerId: opts.mvpPlayerId ?? null, ...from });
    } else await recordMatchResult(service, actor, g.id, { ...score, mvpPlayerId: opts.mvpPlayerId ?? null, ...from });
    return { homeScore: score.home, awayScore: score.away };
  });
}

// Whatever changes a game (a typed result, a cancellation, a new date) reaches everyone watching its scoreboard.
follows(['matches:*', 'fixtures:*', 'pool_matches:*'], [
  {
    name: 'board',
    run: async (service, e) => {
      if (!e.data['boardId']) return;
      const { data } = await service.from('scoreboards').select('*').eq('id', e.data['boardId']).maybeSingle();
      const board = data as BoardRow | null;
      if (board) await broadcast(service, board.share_code, { board: await publicBoard(service, board), add: [], voided: [] });
    },
  },
]);
follows('scoreboards:late', [
  {
    name: 'people',
    run: async (service, e) => {
      const board = await loadBoard(service, { id: e.entity_id });
      await notifyUsers([board.created_by], 'late_taps', { matchId: board.match_id, fixtureId: board.fixture_id, title: `${board.home_name} v ${board.away_name}`, home: e.data['home'], away: e.data['away'] });
    },
  },
]);

// --- Live updates ------------------------------------------------------------------------

/** Pushes a change to everyone watching this scoreboard. Best effort: viewers also poll. */
export async function broadcast(
  _service: SupabaseClient,
  shareCode: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return;
  try {
    await fetch(`${url.replace(/\/+$/, '')}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ topic: `scoreboard:${shareCode}`, event: 'update', payload, private: false }] }),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // The page keeps itself fresh by polling.
  }
}
