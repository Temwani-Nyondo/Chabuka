import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { presetFor } from '@chabuka/shared';
import type { CourtKind, TieView } from '@chabuka/shared';
import { startsIn } from './poolStarts.js';
import { ActionError } from './actions.js';
import { addDeciderForCourt, recordTieFrameForCourt, recordTieGameForCourt, tieForCourt, undoTieForCourt } from './ties.js';
import { addScoreboardEvents, bundleOf, createScoreboard, finishScoreboard, knockoutOf, loadBoard, undoLastEvent } from './scoreboard.js';
import type { BoardBundle } from './scoreboard.js';

// Scoring at the court with a code and no account. The organiser gives each court a short code (or a QR of it). Whoever
// holds the code swaps it for a token that works for that one court, for a day. The token is stored only as a hash.
// Everything the token does is limited to the board on its own court, and every event it adds records its session.

const TOKEN_HOURS = 14;
const WRONG_LIMIT = 10;
const WRONG_WINDOW_MS = 10 * 60 * 1000;
const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const wrong = new Map<string, { n: number; resetAt: number }>();

/** Test hook: forget the failed-code counters. */
export function resetCourtLimits(): void {
  wrong.clear();
}

interface CourtRow {
  id: string;
  competition_id: string;
  label: string;
  kind: CourtKind;
  code: string;
  code_active: boolean;
}

export interface CourtSession {
  sessionId: string;
  court: CourtRow;
}

export interface CourtMatch {
  kind: 'fixture' | 'pool';
  id: string;
  matchNo: number | null;
  roundLabel: string | null;
  a: string;
  b: string;
  raceTo: number | null;
}

export interface CourtView {
  court: { id: string; label: string; kind: CourtKind; competition: string };
  match: CourtMatch | null;
  /** The scoring board for that match; null while there is no match, or this sport has no scoring screen yet. */
  board: (BoardBundle & { id: string; knockout: boolean }) | null;
  /** A team match made of individual games: the games, scored one at a time instead of a live board. */
  tie?: TieView | null;
  note: string | null;
}

/** Swap a court code for a token. Wrong codes are counted per address so a code cannot be guessed. */
export async function enterCourt(
  svc: SupabaseClient,
  raw: { code?: unknown; deviceId?: unknown },
  who: { ip: string },
  now: number = Date.now(),
): Promise<{ token: string; expiresAt: string; court: CourtView['court'] }> {
  const ipKey = hash(`court|${who.ip}`).slice(0, 24);
  const seen = wrong.get(ipKey);
  if (seen && seen.resetAt > now && seen.n >= WRONG_LIMIT) {
    throw new ActionError(429, 'Too many wrong codes. Wait a few minutes and try again.');
  }
  const code = String(raw.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const { data } = code.length >= 4 && code.length <= 12 ? await svc.from('competition_courts').select('*').eq('code', code).maybeSingle() : { data: null };
  const court = data as CourtRow | null;
  if (!court || !court.code_active) {
    const cur = seen && seen.resetAt > now ? seen : { n: 0, resetAt: now + WRONG_WINDOW_MS };
    cur.n += 1;
    wrong.set(ipKey, cur);
    throw new ActionError(404, 'That code is not right, or the organiser has switched it off.');
  }
  const token = crypto.randomBytes(24).toString('base64url');
  const expiresAt = new Date(now + TOKEN_HOURS * 3600 * 1000).toISOString();
  const device = typeof raw.deviceId === 'string' ? raw.deviceId.slice(0, 64) : null;
  const { error } = await svc
    .from('court_sessions')
    .insert({ court_id: court.id, token_hash: hash(token), device_id: device, ip_hash: ipKey, expires_at: expiresAt });
  if (error) throw new ActionError(500, 'Could not open the court.');
  return { token, expiresAt, court: await courtSummary(svc, court) };
}

async function courtSummary(svc: SupabaseClient, court: CourtRow): Promise<CourtView['court']> {
  const { data } = await svc.from('competitions').select('name').eq('id', court.competition_id).maybeSingle();
  return { id: court.id, label: court.label, kind: court.kind, competition: (data as { name?: string } | null)?.name ?? 'Event' };
}

/** Who is holding this token? Throws if it is unknown, expired, revoked, or the court's code has been switched off. */
export async function courtSession(svc: SupabaseClient, token: string | undefined, now: number = Date.now()): Promise<CourtSession> {
  if (!token || token.length < 20 || token.length > 100) throw new ActionError(401, 'Enter the court code again.');
  const { data } = await svc.from('court_sessions').select('id,court_id,expires_at,revoked').eq('token_hash', hash(token)).maybeSingle();
  const s = data as { id: string; court_id: string; expires_at: string; revoked: boolean } | null;
  if (!s || s.revoked || new Date(s.expires_at).getTime() <= now) throw new ActionError(401, 'Enter the court code again.');
  const { data: c } = await svc.from('competition_courts').select('*').eq('id', s.court_id).maybeSingle();
  const court = c as CourtRow | null;
  if (!court || !court.code_active) throw new ActionError(401, 'The organiser has switched this court off.');
  await svc.from('court_sessions').update({ last_used_at: new Date(now).toISOString() }).eq('id', s.id);
  return { sessionId: s.id, court };
}

async function entryName(svc: SupabaseClient, entryId: string | null): Promise<string> {
  if (!entryId) return 'To be decided';
  const { data } = await svc.from('pool_entries').select('player_name,partner_name').eq('id', entryId).maybeSingle();
  const e = data as { player_name: string; partner_name: string | null } | null;
  return e ? (e.partner_name ? `${e.player_name} & ${e.partner_name}` : e.player_name) : 'Player';
}

/** The match waiting on, or being played at, this court: the one called first. */
async function currentMatch(svc: SupabaseClient, court: CourtRow): Promise<(CourtMatch & { entryA?: string | null; entryB?: string | null; teamA?: string; teamB?: string }) | null> {
  const [pool, fix] = await Promise.all([
    svc.from('pool_matches').select('id,match_no,round_label,entry_a,entry_b,race_to,called_at').eq('court_id', court.id).eq('status', 'scheduled').order('called_at', { ascending: true }),
    svc.from('fixtures').select('id,match_no,round_label,home_team_id,away_team_id,called_at').eq('court_id', court.id).eq('status', 'scheduled').order('called_at', { ascending: true }),
  ]);
  type P = { id: string; match_no: number | null; round_label: string | null; entry_a: string | null; entry_b: string | null; race_to: number; called_at: string | null };
  type F = { id: string; match_no: number | null; round_label: string | null; home_team_id: string; away_team_id: string; called_at: string | null };
  const all = [
    ...((pool.data ?? []) as P[]).map((m) => ({ at: m.called_at ?? '', pool: m, fix: null as F | null })),
    ...((fix.data ?? []) as F[]).map((m) => ({ at: m.called_at ?? '', pool: null as P | null, fix: m })),
  ].sort((x, y) => x.at.localeCompare(y.at));
  const first = all.find((x) => (x.pool ? x.pool.entry_a && x.pool.entry_b : true));
  if (!first) return null;
  if (first.pool) {
    const m = first.pool;
    return { kind: 'pool', id: m.id, matchNo: m.match_no, roundLabel: m.round_label, a: await entryName(svc, m.entry_a), b: await entryName(svc, m.entry_b), raceTo: m.race_to };
  }
  const m = first.fix!;
  const { data } = await svc.from('teams').select('id,name').in('id', [m.home_team_id, m.away_team_id]);
  const names = new Map(((data ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
  return { kind: 'fixture', id: m.id, matchNo: m.match_no, roundLabel: m.round_label, a: names.get(m.home_team_id) ?? 'Home', b: names.get(m.away_team_id) ?? 'Away', raceTo: null };
}

/** The frames each player of a pool match begins on. */
async function startFor(svc: SupabaseClient, matchId: string): Promise<{ a: number; b: number }> {
  const { data } = await svc.from('pool_matches').select('*').eq('id', matchId).maybeSingle();
  const m = data as Parameters<typeof startsIn>[0] | null;
  if (!m) return { a: 0, b: 0 };
  const { data: es } = await svc.from('pool_entries').select('id,head_start').in('id', [m.entry_a, m.entry_b].filter((x): x is string => !!x));
  const of = new Map(((es ?? []) as { id: string; head_start?: number }[]).map((e) => [e.id, e.head_start ?? 0]));
  return startsIn(m, (id) => of.get(id) ?? 0);
}

/** The board for this match on this court, made the first time the court looks (a sent-to-court match always has one). */
async function boardFor(svc: SupabaseClient, court: CourtRow, m: CourtMatch): Promise<{ id: string } | null> {
  const col = m.kind === 'pool' ? 'pool_match_id' : 'fixture_id';
  const { data } = await svc.from('scoreboards').select('id,court_id').eq(col, m.id).maybeSingle();
  const found = data as { id: string; court_id: string | null } | null;
  if (found) {
    if (found.court_id !== court.id) await svc.from('scoreboards').update({ court_id: court.id }).eq('id', found.id);
    return { id: found.id };
  }
  const { data: comp } = await svc.from('competitions').select('organiser_id,sport_id,pool_settings').eq('id', court.competition_id).maybeSingle();
  const c = comp as { organiser_id: string; sport_id: string; pool_settings?: { breakRule?: 'winner' | 'alternate' } | null } | null;
  if (!c) return null;
  let id: string;
  if (m.kind === 'fixture') {
    const made = await createScoreboard(svc, c.organiser_id, { fixtureId: m.id });
    id = made.id;
    await svc.from('scoreboards').update({ court_id: court.id }).eq('id', id);
  } else {
    const base = presetFor('pool');
    if (!base || base.kind !== 'frames') return null;
    const start = await startFor(svc, m.id);
    const config = { ...base, raceTo: m.raceTo ?? base.raceTo, breakRule: c.pool_settings?.breakRule ?? base.breakRule, ...(start.a || start.b ? { start: { home: start.a, away: start.b } } : {}) };
    let created: { id: string } | null = null;
    for (let attempt = 0; attempt < 3 && !created; attempt++) {
      const { data: row, error } = await svc
        .from('scoreboards')
        .insert({
          share_code: crypto.randomBytes(6).toString('base64url'),
          pool_match_id: m.id,
          court_id: court.id,
          sport: 'pool',
          config,
          home_name: m.a,
          away_name: m.b,
          created_by: c.organiser_id,
          status: 'setup',
          home_score: start.a,
          away_score: start.b,
          result_posted: false,
          last_seq: 0,
        })
        .select('id')
        .single();
      if (!error) created = row as { id: string };
      else if ((error as { code?: string }).code !== '23505') throw new ActionError(500, 'Could not set up the scoreboard.');
    }
    if (!created) throw new ActionError(500, 'Could not set up the scoreboard.');
    id = created.id;
  }
  // A match with a scoreboard has started being played.
  await svc.from(m.kind === 'pool' ? 'pool_matches' : 'fixtures').update({ started_at: new Date().toISOString() }).eq('id', m.id);
  return { id };
}

export async function courtView(svc: SupabaseClient, token: string | undefined): Promise<CourtView> {
  const { court } = await courtSession(svc, token);
  const summary = await courtSummary(svc, court);
  const m = await currentMatch(svc, court);
  if (!m) return { court: summary, match: null, board: null, note: 'Nothing is on this court yet. The organiser will send the next match.' };
  const match: CourtMatch = { kind: m.kind, id: m.id, matchNo: m.matchNo, roundLabel: m.roundLabel, a: m.a, b: m.b, raceTo: m.raceTo };
  if (match.kind === 'fixture') {
    const tie = await tieForCourt(svc, match.id);
    if (tie) return { court: summary, match, board: null, tie, note: null };
  }
  try {
    const b = await boardFor(svc, court, match);
    if (!b) return { court: summary, match, board: null, note: 'This match has no scoring screen yet. Tell the organiser the result.' };
    const row = await loadBoard(svc, { id: b.id });
    const [bundle, { knockout }] = await Promise.all([bundleOf(svc, row), knockoutOf(svc, row)]);
    return { court: summary, match, board: { ...bundle, id: b.id, knockout }, note: null };
  } catch (err) {
    if (err instanceof ActionError && err.status === 400) {
      return { court: summary, match, board: null, note: 'This sport has no scoring screen yet. Tell the organiser the result.' };
    }
    throw err;
  }
}

/** The board this court is allowed to touch: only the one for the match on it now. */
async function ownBoard(svc: SupabaseClient, session: CourtSession): Promise<string> {
  const { data } = await svc.from('scoreboards').select('id,closed_reason').eq('court_id', session.court.id);
  const rows = ((data ?? []) as { id: string; closed_reason?: string | null }[]).filter((r) => !r.closed_reason);
  const m = await currentMatch(svc, session.court);
  if (!m) throw new ActionError(409, 'Nothing is on this court right now.');
  const col = m.kind === 'pool' ? 'pool_match_id' : 'fixture_id';
  const { data: b } = await svc.from('scoreboards').select('id').eq(col, m.id).maybeSingle();
  const id = (b as { id: string } | null)?.id;
  if (!id || !rows.some((r) => r.id === id)) throw new ActionError(409, 'Open the court screen first.');
  return id;
}

export async function courtEvents(svc: SupabaseClient, token: string | undefined, events: unknown[]) {
  const session = await courtSession(svc, token);
  return addScoreboardEvents(svc, '', await ownBoard(svc, session), events, Date.now(), { sessionId: session.sessionId });
}

export async function courtUndo(svc: SupabaseClient, token: string | undefined) {
  const session = await courtSession(svc, token);
  return undoLastEvent(svc, '', await ownBoard(svc, session), { sessionId: session.sessionId });
}

export async function courtFinish(svc: SupabaseClient, token: string | undefined, winnerSide?: 'home' | 'away') {
  const session = await courtSession(svc, token);
  return finishScoreboard(svc, '', await ownBoard(svc, session), winnerSide ? { winnerSide } : {}, { sessionId: session.sessionId });
}

/** Enter one game of the team match on this court. */
export async function courtTieGame(svc: SupabaseClient, token: string | undefined, raw: unknown) {
  return recordTieGameForCourt(svc, await ownTie(svc, token), raw);
}
/** One frame of the game being played on this court. */
export async function courtTieFrame(svc: SupabaseClient, token: string | undefined, raw: unknown) {
  return recordTieFrameForCourt(svc, await ownTie(svc, token), raw);
}
export async function courtTieUndo(svc: SupabaseClient, token: string | undefined) {
  return undoTieForCourt(svc, await ownTie(svc, token));
}
export async function courtTieDecider(svc: SupabaseClient, token: string | undefined, raw: unknown) {
  return addDeciderForCourt(svc, await ownTie(svc, token), raw);
}
async function ownTie(svc: SupabaseClient, token: string | undefined): Promise<string> {
  const session = await courtSession(svc, token);
  const m = await currentMatch(svc, session.court);
  if (!m || m.kind !== 'fixture') throw new ActionError(409, 'No team match is on this court right now.');
  return m.id;
}
