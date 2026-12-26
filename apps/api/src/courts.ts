import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { COURT_CODE_ALPHABET, addCourtsSchema, courtKindFor, courtWords, removeCourtSchema, sendToCourtSchema, setStreamSchema, updateCourtSchema } from '@chabuka/shared';
import type { CourtKind, DayBoardView, DayCourt, DayMatch } from '@chabuka/shared';
import { ActionError, notifyUsers } from './actions.js';
import { isEventAdmin, membersOfTeams } from './competitions.js';
import { boardInUse, moveGame } from './games.js';
import { follows, versionOf } from './lifecycle.js';
import type { Check } from './lifecycle.js';

// Courts, tables and pitches for a competition (team fixtures or a pool event), and the Day board that runs the day:
// what is on each court now, what is ready to play, and "send to court". Everything is checked here, in one place.

interface CompRow {
  id: string;
  name: string;
  kind: string;
  sport_id: string;
  organiser_id: string;
  org_id: string | null;
}

interface CourtRow {
  id: string;
  competition_id: string;
  label: string;
  kind: CourtKind;
  code: string;
  code_active: boolean;
  stream_url?: string | null;
  sort: number;
}

async function loadComp(svc: SupabaseClient, id: string): Promise<CompRow> {
  const { data } = await svc.from('competitions').select('id,name,kind,sport_id,organiser_id,org_id,league_id').eq('id', id).maybeSingle();
  if (!data) throw new ActionError(404, 'Competition not found.');
  return data as CompRow;
}

async function requireAdmin(svc: SupabaseClient, c: CompRow, userId: string): Promise<void> {
  if (!(await isEventAdmin(svc, c, userId))) throw new ActionError(403, 'Only the organiser can run the day.');
}

async function loadCourt(svc: SupabaseClient, courtId: string): Promise<CourtRow> {
  const { data } = await svc.from('competition_courts').select('*').eq('id', courtId).maybeSingle();
  if (!data) throw new ActionError(404, 'Court not found.');
  return data as CourtRow;
}

/** A short code a scorer can read out or type: no look-alike letters (0/O, 1/I). */
export function newCourtCode(): string {
  return Array.from({ length: 6 }, () => COURT_CODE_ALPHABET[crypto.randomInt(COURT_CODE_ALPHABET.length)]).join('');
}

async function sportKind(svc: SupabaseClient, c: CompRow): Promise<CourtKind> {
  const { data } = await svc.from('sports').select('name').eq('id', c.sport_id).maybeSingle();
  return courtKindFor((data as { name?: string } | null)?.name);
}

async function courtsOf(svc: SupabaseClient, competitionId: string): Promise<CourtRow[]> {
  const { data } = await svc.from('competition_courts').select('*').eq('competition_id', competitionId).order('sort');
  return (data ?? []) as CourtRow[];
}

/** Adds courts: "Table 1", "Table 2"... numbered on from what exists. */
export async function addCourts(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = addCourtsSchema.parse(raw);
  const c = await loadComp(svc, input.competitionId);
  await requireAdmin(svc, c, userId);
  const existing = await courtsOf(svc, c.id);
  if (existing.length + input.count > 32) throw new ActionError(409, 'That is more than 32 places. Remove some first.');
  const word = courtWords(input.kind).one;
  let sort = existing.reduce((m, x) => Math.max(m, x.sort), 0);
  let n = existing.length;
  for (let i = 0; i < input.count; i += 1) {
    n += 1;
    sort += 1;
    const label = input.label && input.count === 1 ? input.label : `${word} ${n}`;
    // The code is unique across Chabuka: try again on the rare clash.
    for (let attempt = 0; ; attempt += 1) {
      const { error } = await svc.from('competition_courts').insert({ competition_id: c.id, label, kind: input.kind, code: newCourtCode(), sort });
      if (!error) break;
      if (error.code !== '23505' || attempt >= 5) throw new ActionError(500, 'Could not add the court.');
    }
  }
  return { state: 'added', count: input.count };
}

export async function updateCourt(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = updateCourtSchema.parse(raw);
  const court = await loadCourt(svc, input.courtId);
  await requireAdmin(svc, await loadComp(svc, court.competition_id), userId);
  const patch: Record<string, unknown> = {};
  if (input.label !== undefined) patch['label'] = input.label;
  if (input.codeActive !== undefined) patch['code_active'] = input.codeActive;
  if (input.streamUrl !== undefined) patch['stream_url'] = input.streamUrl;
  if (input.newCode) {
    patch['code'] = newCourtCode();
    patch['code_active'] = true;
    // Anyone scoring with the old code is signed out of this court.
    await svc.from('court_sessions').update({ revoked: true }).eq('court_id', court.id);
  }
  if (input.codeActive === false) await svc.from('court_sessions').update({ revoked: true }).eq('court_id', court.id);
  if (Object.keys(patch).length === 0) return { state: 'unchanged' };
  const { error } = await svc.from('competition_courts').update(patch).eq('id', court.id);
  if (error) throw new ActionError(500, 'Could not save the court.');
  return { state: 'saved' };
}

/** The event's own broadcast link (a pitch or table can have its own too). Links only; Chabuka stores no video. */
export async function setStream(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = setStreamSchema.parse(raw);
  await requireAdmin(svc, await loadComp(svc, input.competitionId), userId);
  const { error } = await svc.from('competitions').update({ stream_url: input.streamUrl ?? null }).eq('id', input.competitionId);
  if (error) throw new ActionError(500, 'Could not save the stream link.');
  return { state: 'saved', streamUrl: input.streamUrl ?? null };
}

export async function removeCourt(svc: SupabaseClient, userId: string, raw: unknown) {
  const { courtId } = removeCourtSchema.parse(raw);
  const court = await loadCourt(svc, courtId);
  await requireAdmin(svc, await loadComp(svc, court.competition_id), userId);
  // Matches on it go back to the queue (court_id is set null by the foreign key).
  await svc.from('competition_courts').delete().eq('id', court.id);
  return { state: 'removed' };
}

// --- Matches, as one shape for the board ------------------------------------------------------------------------

interface RawMatch {
  kind: 'fixture' | 'pool';
  id: string;
  match_no: number | null;
  round: number | null;
  round_label: string | null;
  stage: string | null;
  group_label: string | null;
  a: string | null;
  b: string | null;
  status: string;
  scoreA: number | null;
  scoreB: number | null;
  starts_at: string | null;
  court_id: string | null;
  called_at: string | null;
  started_at: string | null;
}

async function loadMatches(svc: SupabaseClient, c: CompRow): Promise<{ matches: RawMatch[]; names: Map<string, string>; users: Map<string, string[]> }> {
  const names = new Map<string, string>();
  const users = new Map<string, string[]>();
  if (c.kind === 'pool') {
    const [{ data: ms }, { data: es }] = await Promise.all([
      svc.from('pool_matches').select('*').eq('competition_id', c.id),
      svc.from('pool_entries').select('id,user_id,player_name,partner_name').eq('competition_id', c.id),
    ]);
    for (const e of (es ?? []) as { id: string; user_id: string | null; player_name: string; partner_name: string | null }[]) {
      names.set(e.id, e.partner_name ? `${e.player_name} & ${e.partner_name}` : e.player_name);
      users.set(e.id, e.user_id ? [e.user_id] : []);
    }
    const matches = ((ms ?? []) as Record<string, unknown>[])
      .filter((m) => m['stage'] !== 'casual')
      .map(
        (m): RawMatch => ({
          kind: 'pool',
          id: m['id'] as string,
          match_no: (m['match_no'] as number | null) ?? null,
          round: (m['round'] as number | null) ?? null,
          round_label: (m['round_label'] as string | null) ?? null,
          stage: (m['stage'] as string | null) ?? null,
          group_label: (m['group_label'] as string | null) ?? null,
          a: (m['entry_a'] as string | null) ?? null,
          b: (m['entry_b'] as string | null) ?? null,
          status: m['status'] as string,
          scoreA: m['status'] === 'finished' ? (m['frames_a'] as number) : null,
          scoreB: m['status'] === 'finished' ? (m['frames_b'] as number) : null,
          starts_at: (m['starts_at'] as string | null) ?? null,
          court_id: (m['court_id'] as string | null) ?? null,
          called_at: (m['called_at'] as string | null) ?? null,
          started_at: (m['started_at'] as string | null) ?? null,
        }),
      );
    return { matches, names, users };
  }
  const { data: fx } = await svc.from('fixtures').select('*').eq('competition_id', c.id);
  const rows = (fx ?? []) as Record<string, unknown>[];
  const teamIds = [...new Set(rows.flatMap((f) => [f['home_team_id'], f['away_team_id']]).filter((x): x is string => typeof x === 'string'))];
  if (teamIds.length) {
    const { data: ts } = await svc.from('teams').select('id,name').in('id', teamIds);
    for (const t of (ts ?? []) as { id: string; name: string }[]) names.set(t.id, t.name);
  }
  const matches = rows.map(
    (f): RawMatch => ({
      kind: 'fixture',
      id: f['id'] as string,
      match_no: (f['match_no'] as number | null) ?? null,
      round: (f['round'] as number | null) ?? null,
      round_label: (f['round_label'] as string | null) ?? null,
      stage: (f['stage'] as string | null) ?? null,
      group_label: (f['group_label'] as string | null) ?? null,
      a: (f['home_team_id'] as string | null) ?? null,
      b: (f['away_team_id'] as string | null) ?? null,
      status: f['status'] as string,
      scoreA: f['status'] === 'finished' ? ((f['home_score'] as number | null) ?? null) : null,
      scoreB: f['status'] === 'finished' ? ((f['away_score'] as number | null) ?? null) : null,
      starts_at: (f['starts_at'] as string | null) ?? null,
      court_id: (f['court_id'] as string | null) ?? null,
      called_at: (f['called_at'] as string | null) ?? null,
      started_at: (f['started_at'] as string | null) ?? null,
    }),
  );
  return { matches, names, users };
}

const playable = (m: RawMatch) => m.status === 'scheduled' || m.status === 'proposed';
const done = (m: RawMatch) => m.status === 'finished' || m.status === 'cancelled';

function labelOf(m: RawMatch): string {
  if (m.round_label) return m.round_label;
  if (m.stage === 'group') return `Group ${m.group_label ?? ''}`.trim();
  return m.round != null ? `Round ${m.round}` : 'Match';
}

/** Playing order: draw match numbers first, then league rounds, then by time. */
function playingOrder(x: RawMatch, y: RawMatch): number {
  const nx = x.match_no ?? 1_000_000 + (x.round ?? 0) * 1000;
  const ny = y.match_no ?? 1_000_000 + (y.round ?? 0) * 1000;
  if (nx !== ny) return nx - ny;
  return (x.starts_at ?? '').localeCompare(y.starts_at ?? '');
}

/** The Day board: courts with what is on them, the queue of matches ready to play, and a suggestion for each free court. */
export async function dayBoard(svc: SupabaseClient, userId: string, competitionId: string): Promise<DayBoardView> {
  const c = await loadComp(svc, competitionId);
  await requireAdmin(svc, c, userId);
  const [courts, { matches, names }, kind] = await Promise.all([courtsOf(svc, c.id), loadMatches(svc, c), sportKind(svc, c)]);
  const courtIds = new Set(courts.map((x) => x.id));
  // Anyone in a match that is on a court right now can't be sent to another.
  const onCourt = matches.filter((m) => m.court_id && courtIds.has(m.court_id) && !done(m));
  const busyIds = new Set(onCourt.flatMap((m) => [m.a, m.b]).filter((x): x is string => !!x));
  const show = (m: RawMatch): DayMatch => ({
    kind: m.kind,
    id: m.id,
    matchNo: m.match_no,
    label: labelOf(m),
    a: m.a ? names.get(m.a) ?? 'Entry' : null,
    b: m.b ? names.get(m.b) ?? 'Entry' : null,
    status: m.status,
    scoreA: m.scoreA,
    scoreB: m.scoreB,
    startsAt: m.starts_at,
    courtId: m.court_id,
    calledAt: m.called_at,
    startedAt: m.started_at,
    busy: !!(m.a && busyIds.has(m.a)) || !!(m.b && busyIds.has(m.b)),
  });
  const ready = matches.filter((m) => playable(m) && m.a && m.b && !(m.court_id && courtIds.has(m.court_id))).sort(playingOrder);
  const queue = ready.map(show);
  const free = (q: DayMatch[]) => q.filter((m) => !m.busy);
  const taken = new Set<string>();
  const board: DayCourt[] = courts.map((court) => {
    const current = onCourt.filter((m) => m.court_id === court.id).sort((x, y) => (x.called_at ?? '').localeCompare(y.called_at ?? ''))[0];
    let suggestion: DayMatch | null = null;
    if (!current) {
      suggestion = free(queue).find((m) => !taken.has(m.id)) ?? null;
      if (suggestion) taken.add(suggestion.id);
    }
    return {
      id: court.id,
      label: court.label,
      kind: court.kind,
      code: court.code,
      codeActive: court.code_active,
      streamUrl: court.stream_url ?? null,
      sort: court.sort,
      current: current ? show(current) : null,
      suggestion,
    };
  });
  return {
    competitionId: c.id,
    name: c.name,
    kind: courts[0]?.kind ?? kind,
    courts: board,
    queue: queue.slice(0, 40),
    waiting: matches.filter((m) => playable(m) && !(m.a && m.b)).length,
    played: matches.filter((m) => m.status === 'finished').length,
  };
}

/** Send a match to a court (or take it off one). Both sides are told; a court or a player can't be double-booked. */
export async function sendToCourt(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = sendToCourtSchema.parse(raw);
  const c = await loadComp(svc, input.competitionId);
  await requireAdmin(svc, c, userId);
  if ((input.matchKind === 'pool') !== (c.kind === 'pool')) throw new ActionError(400, 'That match is not part of this event.');
  const table = input.matchKind === 'pool' ? ('pool_matches' as const) : ('fixtures' as const);
  const court = input.courtId === null ? null : await loadCourt(svc, input.courtId);
  if (court && court.competition_id !== c.id) throw new ActionError(400, 'That court belongs to another event.');
  let told = 0;

  const out = await moveGame(svc, { table, id: input.matchId, actor: userId }, async (_row, scoreboard) => {
    // Everyone sending matches to courts in this event takes turns, so a court or a player is never double-booked.
    const event: Check = { table: 'competitions', id: c.id, version: await versionOf(svc, 'competitions', c.id), touch: true };
    const { matches, names, users } = await loadMatches(svc, c);
    const m = matches.find((x) => x.id === input.matchId && x.kind === input.matchKind);
    if (!m) throw new ActionError(404, 'Match not found.');
    if (done(m)) throw new ActionError(409, 'That match is already played.');
    const running = boardInUse(scoreboard);
    if (!court) {
      if (!m.court_id) return null;
      // A match being scored keeps its score when it leaves its court; it carries on wherever it goes next.
      return { type: 'off_court', set: { court_id: null, called_at: null, ...(running ? {} : { started_at: null }) }, checks: [event], writes: scoreboard ? [{ op: 'update', table: 'scoreboards', where: { id: scoreboard.id }, set: { court_id: null } }] : [], result: 'cleared' };
    }
    if (!m.a || !m.b) throw new ActionError(409, 'Both sides are not known yet.');
    if (m.status === 'postponed') throw new ActionError(409, 'That match is postponed. Put it back on the schedule first.');
    if (m.court_id === court.id) return null;
    const live = matches.filter((x) => !done(x) && x.court_id && x.id !== m.id);
    const there = live.find((x) => x.court_id === court.id);
    if (there) throw new ActionError(409, `${court.label} is busy with ${there.match_no != null ? `match #${there.match_no}` : 'another match'}. Finish it or take it off first.`);
    const clash = live.find((x) => [x.a, x.b].some((s) => s && (s === m.a || s === m.b)));
    if (clash) {
      const who = [clash.a, clash.b].find((s) => s && (s === m.a || s === m.b));
      const where = courtLabel(await courtsOf(svc, c.id), clash.court_id);
      throw new ActionError(409, `${names.get(who as string) ?? 'A side'} is already playing on ${where}.`);
    }
    const recipients = (input.matchKind === 'pool' ? [m.a, m.b].flatMap((e) => (e ? users.get(e) ?? [] : [])) : await membersOfTeams(svc, [m.a, m.b])).filter((u) => u !== userId);
    told = recipients.length;
    return {
      type: 'called',
      set: { court_id: court.id, called_at: new Date().toISOString(), ...(running ? {} : { started_at: null }) },
      checks: [event],
      writes: scoreboard ? [{ op: 'update', table: 'scoreboards', where: { id: scoreboard.id }, set: { court_id: court.id } }] : [],
      data: { people: recipients, court: court.label, name: c.name, competitionId: c.id, matchNo: m.match_no, a: names.get(m.a) ?? '', b: names.get(m.b) ?? '' },
      result: 'sent',
    };
  });
  return court ? { state: out.changed ? 'sent' : 'unchanged', court: court.label, told } : { state: 'cleared' };
}

follows(['fixtures:called', 'pool_matches:called'], [
  {
    name: 'people',
    run: (_svc, e) =>
      notifyUsers((e.data['people'] as string[] | undefined) ?? [], 'match_called', {
        competitionId: e.data['competitionId'],
        matchId: e.entity_id,
        pool: e.entity === 'pool_matches',
        name: e.data['name'],
        court: e.data['court'],
        matchNo: e.data['matchNo'] ?? null,
        a: e.data['a'],
        b: e.data['b'],
      }),
  },
]);

function courtLabel(courts: CourtRow[], id: string | null): string {
  return courts.find((x) => x.id === id)?.label ?? 'another court';
}

/** Court names for showing on a draw, schedule or result (no codes). */
export async function courtLabels(svc: SupabaseClient, competitionId: string): Promise<{ id: string; label: string; kind: CourtKind }[]> {
  return (await courtsOf(svc, competitionId)).map((x) => ({ id: x.id, label: x.label, kind: x.kind }));
}
