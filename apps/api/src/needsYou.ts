import type { SupabaseClient } from '@supabase/supabase-js';
import crypto from 'node:crypto';
import { hasSides, RESULT_WAIT_MS, gamePhase, poolWentBy } from '@chabuka/shared';
import type { NeedsItem, NoteNow } from '@chabuka/shared';
import { leadersOf } from './competitions.js';
import type { GameBoard } from './games.js';
import { availabilityAsks } from './guardians.js';
import { hiddenPrompts } from './prompts.js';
import { myRaces } from './races.js';
import { myVenues } from './venueBooking.js';

// Everything waiting on one person, worked out from what is true now: nothing here is stored, so answering something in
// one place takes it off the list everywhere, for everyone who shares the job.

const DAY = 86_400_000;
type Row = Record<string, unknown> & { id: string };
type Board = GameBoard & { match_id: string | null; fixture_id: string | null };

const rows = async <T = Row>(q: PromiseLike<{ data: unknown; error?: unknown }>): Promise<T[]> => ((await q).data ?? []) as T[];
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Clearing a reminder about several things hides those things; a new one shows again. */
const about = (id: string, ids: string[]) => `${id}:${crypto.createHash('sha256').update([...ids].sort().join()).digest('hex').slice(0, 12)}`;

export const phaseOf = (g: Record<string, unknown>, b: GameBoard | null | undefined, now: number) =>
  gamePhase(
    { status: String(g['status']), startsAt: (g['starts_at'] as string | null) ?? null, board: b ? { status: b.status, lastEventAt: b.last_event_at, closedReason: b.closed_reason, sport: b.sport } : null },
    now,
  );

async function boardsFor(svc: SupabaseClient, column: 'match_id' | 'fixture_id', ids: string[]): Promise<Map<string, Board>> {
  if (!ids.length) return new Map();
  return new Map((await rows<Board>(svc.from('scoreboards').select('*').in(column, ids))).map((b) => [b[column]!, b]));
}

async function teamNames(svc: SupabaseClient, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const all = [...new Set(ids.filter((x): x is string => !!x))];
  return new Map(all.length ? (await rows<{ id: string; name: string }>(svc.from('teams').select('id,name').in('id', all))).map((t) => [t.id, t.name]) : []);
}

/** Games I host whose time has passed (or whose scoreboard went quiet), and scores taken from a scoreboard nobody confirmed. */
async function hosted(svc: SupabaseClient, userId: string, now: number): Promise<NeedsItem[]> {
  const games = (await rows(svc.from('matches').select('*').eq('organiser_id', userId).gte('starts_at', new Date(now - 2 * RESULT_WAIT_MS).toISOString()).lte('starts_at', new Date(now + DAY / 2).toISOString()))).filter(
    (m) => ['open', 'full', 'game_on'].includes(String(m['status'])) || (m['status'] === 'finished' && m['result_confirmed'] === false),
  );
  if (!games.length) return [];
  const ids = games.map((g) => g.id);
  const [boards, joined, sports] = await Promise.all([
    boardsFor(svc, 'match_id', ids),
    rows<{ match_id: string }>(svc.from('match_participants').select('match_id').in('match_id', ids).eq('status', 'joined')),
    rows<{ id: string; name: string }>(svc.from('sports').select('id,name').in('id', [...new Set(games.map((g) => String(g['sport_id'])))])),
  ]);
  const sportName = new Map(sports.map((s) => [s.id, s.name]));
  const out: NeedsItem[] = [];
  for (const m of games) {
    const b = boards.get(m.id);
    const base = { kind: 'result' as const, sport: sportName.get(String(m['sport_id'])) ?? null, to: `/games/${m.id}?result=1`, at: String(m['starts_at']) };
    if (m['status'] === 'finished') {
      out.push({ ...base, id: `unconfirmed-${m.id}`, target: `${m.id}:auto`, title: `Is this right? ${String(m['title'])}: ${String(m['home_score'])}–${String(m['away_score'])}`, sub: 'Taken from the scoreboard because nobody entered a result.', cta: 'Check' });
      continue;
    }
    if (phaseOf(m, b, now) !== 'needs_result') continue;
    // A run or a ride has no score to ask for.
    if (!b && m['kind'] !== 'team-vs-team' && !hasSides(base.sport)) continue;
    // Nobody but the host came forward and nothing was scored: there was no game to ask about.
    if (!b && m['kind'] !== 'team-vs-team' && joined.filter((p) => p.match_id === m.id).length < 2) continue;
    out.push({
      ...base,
      id: `result-${m.id}`,
      target: m.id,
      title: `How did it finish? ${String(m['title'])}`,
      sub: b && b.status !== 'setup' ? `The scoreboard ${b.status === 'ended' ? 'finished' : 'stopped'} at ${b.home_score}–${b.away_score}.` : 'It counts in everyone’s record once the score is in.',
      cta: 'Add result',
    });
  }
  return out;
}

async function challenges(svc: SupabaseClient, captainOf: string[], now: number): Promise<NeedsItem[]> {
  if (!captainOf.length) return [];
  const ends = new Date(now).toISOString();
  const [sent, posted, booked] = await Promise.all([
    rows(svc.from('challenges').select('*').in('opponent_team_id', captainOf).eq('status', 'open').gte('window_end', ends)),
    rows(svc.from('challenges').select('*').in('team_id', captainOf).eq('status', 'reschedule_proposed').gte('proposed_starts_at', ends)),
    rows(svc.from('challenges').select('*').in('target_team_id', captainOf).eq('status', 'open').gte('window_end', ends)),
  ]);
  const names = await teamNames(svc, [...sent, ...posted, ...booked].flatMap((c) => [c['team_id'] as string, c['opponent_team_id'] as string | null, c['target_team_id'] as string | null]));
  const name = (id: unknown, or: string) => names.get(String(id)) ?? or;
  return [
    ...sent.map((c) => ({ kind: 'challenge' as const, id: `challenge-${c.id}`, target: c.id, title: `${name(c['team_id'], 'A team')} challenged ${name(c['opponent_team_id'], 'your team')}`, sub: '', when: String(c['window_start']), to: `/teams/${String(c['opponent_team_id'])}`, cta: 'Answer' })),
    ...booked.map((c) => ({ kind: 'challenge' as const, id: `challenge-${c.id}`, target: c.id, title: `${name(c['team_id'], 'A team')} challenged ${name(c['target_team_id'], 'your team')}`, sub: c['match_id'] ? 'The pitch is booked' : '', when: String(c['window_start']), to: '/explore?tab=teams', cta: 'Answer' })),
    ...posted.map((c) => ({ kind: 'challenge' as const, id: `challenge-${c.id}`, target: c.id, title: `${name(c['opponent_team_id'], 'Your opponent')} proposed a new time`, sub: '', when: String(c['proposed_starts_at']), to: `/teams/${String(c['team_id'])}`, cta: 'Answer' })),
  ];
}

/** Results the other captain reported, and people asking to join a team I run. */
async function captaincy(svc: SupabaseClient, captainOf: string[]): Promise<NeedsItem[]> {
  if (!captainOf.length) return [];
  const [home, away, asking] = await Promise.all([
    rows(svc.from('fixtures').select('*').in('home_team_id', captainOf).eq('reported_side', 'away')),
    rows(svc.from('fixtures').select('*').in('away_team_id', captainOf).eq('reported_side', 'home')),
    rows(svc.from('team_join_requests').select('id,team_id,status').in('team_id', captainOf).eq('status', 'pending')),
  ]);
  const waiting = [...home, ...away].filter((f) => f['status'] === 'scheduled' || f['status'] === 'postponed');
  const names = await teamNames(svc, [...waiting.flatMap((f) => [f['home_team_id'] as string, f['away_team_id'] as string]), ...asking.map((a) => a['team_id'] as string)]);
  const byTeam = new Map<string, string[]>();
  for (const a of asking) byTeam.set(String(a['team_id']), [...(byTeam.get(String(a['team_id'])) ?? []), a.id]);
  return [
    ...waiting.map((f) => ({
      kind: 'confirm' as const,
      id: `confirm-${f.id}`,
      target: f.id,
      title: `Confirm the result: ${names.get(String(f['home_team_id'])) ?? 'Home'} ${String(f['reported_home'])}–${String(f['reported_away'])} ${names.get(String(f['away_team_id'])) ?? 'Away'}`,
      sub: 'Reported by the other captain. Confirm it or report the right score.',
      to: `/competitions/${String(f['competition_id'])}?tab=fixtures`,
      cta: 'Confirm',
    })),
    ...[...byTeam].map(([teamId, ids]) => ({
      kind: 'join' as const,
      id: `join-${teamId}`,
      target: teamId,
      title: `${plural(ids.length, 'person', 'people')} asked to join ${names.get(teamId) ?? 'your team'}`,
      sub: 'Let them in or say no.',
      to: `/teams/${teamId}?tab=admin`,
      cta: 'Answer',
    })),
  ];
}

/** Every running event I organise: made by me, run by an organisation I direct, or in a league I run. */
async function myEvents(svc: SupabaseClient, userId: string): Promise<Row[]> {
  const [staff, leagues] = await Promise.all([
    rows<{ org_id: string; role: string }>(svc.from('org_staff').select('org_id,role').eq('user_id', userId)),
    rows<{ league_id: string; role: string }>(svc.from('league_admins').select('league_id,role').eq('user_id', userId)),
  ]);
  const orgs = staff.filter((s) => s.role === 'director' || s.role === 'admin').map((s) => s.org_id);
  const runs = leagues.filter((l) => l.role === 'organiser').map((l) => l.league_id);
  const live = ['registration', 'live'];
  const found = (
    await Promise.all([
      rows(svc.from('competitions').select('*').eq('organiser_id', userId).in('status', live)),
      orgs.length ? rows(svc.from('competitions').select('*').in('org_id', orgs).in('status', live)) : [],
      runs.length ? rows(svc.from('competitions').select('*').in('league_id', runs).in('status', live)) : [],
    ])
  ).flat();
  return [...new Map(found.map((c) => [c.id, c])).values()];
}

async function organising(svc: SupabaseClient, userId: string, now: number): Promise<NeedsItem[]> {
  const events = await myEvents(svc, userId);
  if (!events.length) return [];
  const ids = events.map((c) => c.id);
  const [pending, fixtures, pool] = await Promise.all([
    rows<{ competition_id: string; team_id: string }>(svc.from('competition_entries').select('competition_id,team_id').in('competition_id', ids).eq('status', 'pending')),
    rows(svc.from('fixtures').select('*').in('competition_id', ids).in('status', ['scheduled', 'disputed'])),
    rows(svc.from('pool_matches').select('id,competition_id,status,reported_by').in('competition_id', ids).eq('status', 'disputed')),
  ]);
  const boards = await boardsFor(svc, 'fixture_id', fixtures.map((f) => f.id));
  const out: NeedsItem[] = [];
  for (const c of events) {
    const name = String(c['name']);
    const mine = fixtures.filter((f) => f['competition_id'] === c.id);
    const entries = pending.filter((e) => e.competition_id === c.id).map((e) => e.team_id);
    const disputed = mine.filter((f) => f['status'] === 'disputed').map((f) => f.id);
    if (entries.length) out.push({ kind: 'entries', id: `entries-${c.id}`, target: about(c.id, entries), title: `${plural(entries.length, 'team')} waiting to enter ${name}`, sub: 'Approve or decline their entry.', to: `/competitions/${c.id}?tab=manage`, cta: 'Review' });
    if (disputed.length)
      out.push({ kind: 'dispute', id: `dispute-${c.id}`, target: about(c.id, disputed), title: `${plural(disputed.length, 'disputed result')} in ${name}`, sub: 'The captains disagree. Your decision is final.', to: `/competitions/${c.id}?tab=${disputed.length === 1 ? `fixtures&result=${disputed[0]}` : 'manage'}`, cta: 'Settle' });
    const tables = pool.filter((m) => m['competition_id'] === c.id).map((m) => m.id);
    if (tables.length) out.push({ kind: 'dispute', id: `dispute-pool-${c.id}`, target: about(c.id, tables), title: `${plural(tables.length, 'disputed match', 'disputed matches')} in ${name}`, sub: 'The players disagree. Your decision is final.', to: `/pool/${c.id}`, cta: 'Settle' });
    if (c['kind'] === 'pool' && poolWentBy(String(c['status']), (c['pool_settings'] as { startsAt?: string } | null)?.startsAt, now))
      out.push({ kind: 'result', id: `went-by-${c.id}`, target: about(c.id, [c.id]), title: `The date of ${name} has passed`, sub: 'Run it, move it or close it.', to: `/pool/${c.id}`, cta: 'Open' });
    if (c['status'] !== 'live') continue;
    const missing: string[] = [];
    const unheard: string[] = [];
    for (const f of mine) {
      if (f['status'] !== 'scheduled' || !f['home_team_id'] || !f['away_team_id']) continue;
      if (f['reported_side']) {
        // The other team has no captain here yet: only the organiser can confirm it.
        const other = String(f['reported_side'] === 'home' ? f['away_team_id'] : f['home_team_id']);
        if ((await leadersOf(svc, [other])).length === 0) unheard.push(f.id);
      } else if (phaseOf(f, boards.get(f.id), now) === 'needs_result') missing.push(f.id);
    }
    const open = (list: string[]) => `/competitions/${c.id}?tab=fixtures${list.length === 1 ? `&result=${list[0]}` : ''}`;
    if (unheard.length) out.push({ kind: 'confirm', id: `unheard-${c.id}`, target: about(c.id, unheard), title: `${plural(unheard.length, 'reported result')} to confirm in ${name}`, sub: 'The other team has no captain on Chabuka yet.', to: open(unheard), cta: 'Check' });
    if (missing.length) out.push({ kind: 'result', id: `missing-${c.id}`, target: about(c.id, missing), title: `${plural(missing.length, 'result')} missing in ${name}`, sub: 'The table and the draw wait for them.', to: open(missing), cta: 'Add result' });
  }
  return out;
}

/** Pool between two players: a challenge to answer, or a result to confirm. */
async function poolMatches(svc: SupabaseClient, userId: string): Promise<NeedsItem[]> {
  const open = ['proposed', 'awaiting_confirmation'];
  const [a, b] = await Promise.all([
    rows(svc.from('pool_matches').select('*').eq('player_a', userId).in('status', open)),
    rows(svc.from('pool_matches').select('*').eq('player_b', userId).in('status', open)),
  ]);
  const mine = [...a, ...b].filter((m) => (m['status'] === 'proposed' ? m['player_b'] === userId : m['reported_by'] !== userId));
  if (!mine.length) return [];
  const other = (m: Row) => String(m['player_a'] === userId ? m['player_b'] : m['player_a']);
  const names = new Map((await rows<{ id: string; name: string | null }>(svc.from('public_profiles').select('id,name').in('id', mine.map(other)))).map((p) => [p.id, p.name]));
  return mine.map((m) => {
    const who = names.get(other(m)) ?? 'A player';
    return m['status'] === 'proposed'
      ? { kind: 'pool' as const, id: `pool-${m.id}`, target: m.id, title: `${who} challenged you to pool`, sub: `Race to ${String(m['race_to'])}`, to: '/pool', cta: 'Answer' }
      : { kind: 'pool' as const, id: `pool-${m.id}`, target: m.id, title: `${who} reported your pool match`, sub: 'Confirm the score or say it is wrong.', to: '/pool', cta: 'Confirm' };
  });
}

async function racesSoon(svc: SupabaseClient, userId: string, now: number): Promise<NeedsItem[]> {
  return (await myRaces(svc, userId))
    .filter((r) => r.status === 'confirmed' && r.distance?.startsAt && new Date(r.distance.startsAt).getTime() > now && new Date(r.distance.startsAt).getTime() - now < 7 * DAY)
    .slice(0, 2)
    .map((r) => {
      const race = r.race as { id: string; name?: string } | null;
      return { kind: 'week' as const, id: `race-${r.entryId}`, target: r.entryId, title: `${race?.name ?? 'Race'}${r.bib != null ? `: bib ${r.bib}` : ''}`, sub: `${r.distance!.name}${r.wave ? `, wave ${r.wave}` : ''}`, when: r.distance!.startsAt as string, to: race ? `/races/${race.id}?tab=route` : '/competitions', cta: 'Course' };
    });
}

async function venueRequests(svc: SupabaseClient, userId: string): Promise<NeedsItem[]> {
  const waiting = (await myVenues(svc, userId)).filter((v) => v.waiting > 0);
  const total = waiting.reduce((n, v) => n + v.waiting, 0);
  if (!total) return [];
  return [{ kind: 'booking', id: 'bookings', target: 'bookings', title: `${plural(total, 'booking request')} to answer`, sub: waiting.length === 1 ? waiting[0]!.name : `${waiting.length} venues`, to: waiting.length === 1 ? `/venues/${waiting[0]!.id}/manage?tab=requests` : '/venues/dashboard', cta: 'Review' }];
}

/** A child's games nobody has answered for: the guardian's to answer. */
async function childAsks(svc: SupabaseClient, userId: string, now: number): Promise<NeedsItem[]> {
  const kids = (await rows<{ child_id: string }>(svc.from('guardianships').select('child_id').eq('guardian_id', userId))).map((k) => k.child_id);
  if (!kids.length) return [];
  const names = new Map((await rows<{ id: string; name: string | null }>(svc.from('profiles').select('id,name').in('id', kids))).map((p) => [p.id, (p.name ?? '').trim().split(/\s+/)[0]]));
  const out: NeedsItem[] = [];
  for (const childId of kids) {
    for (const a of (await availabilityAsks(svc, childId, { now: new Date(now) })).filter((x) => !x.answer).slice(0, 2)) {
      out.push({ kind: 'week', id: `child-${childId}-${a.id}`, target: `${childId}:${a.id}`, title: `Can ${names.get(childId) || 'your child'} play? ${a.title}`, sub: a.team, when: a.startsAt ?? undefined, to: `/family?child=${childId}`, cta: 'Answer' });
    }
  }
  return out;
}

async function noFreeTimes(svc: SupabaseClient, userId: string): Promise<NeedsItem[]> {
  if ((await rows(svc.from('user_availability').select('day').eq('user_id', userId))).length) return [];
  return [{ kind: 'week', id: 'week', target: 'week', title: 'Tell us when you are usually free', sub: 'What’s near you gets ranked around your week.', to: '/you/settings#week', cta: 'Set' }];
}

/** Most urgent first. One part failing leaves the rest of the list standing. */
export async function needsYou(svc: SupabaseClient, userId: string, now: number = Date.now()): Promise<{ items: NeedsItem[] }> {
  const captainOf = (await rows<{ team_id: string; role: string }>(svc.from('team_members').select('team_id,role').eq('user_id', userId))).filter((m) => m.role === 'owner' || m.role === 'captain').map((m) => m.team_id);
  const part = (what: string, run: Promise<NeedsItem[]>) =>
    run.catch((err: unknown) => {
      console.error('needs you failed', what, err instanceof Error ? err.message : 'unknown');
      return [] as NeedsItem[];
    });
  const [parts, hidden] = await Promise.all([
    Promise.all([
      part('hosted', hosted(svc, userId, now)),
      part('captaincy', captaincy(svc, captainOf)),
      part('organising', organising(svc, userId, now)),
      part('pool', poolMatches(svc, userId)),
      part('challenges', challenges(svc, captainOf, now)),
      part('venues', venueRequests(svc, userId)),
      part('races', racesSoon(svc, userId, now)),
      part('children', childAsks(svc, userId, now)),
      part('week', noFreeTimes(svc, userId)),
    ]),
    hiddenPrompts(svc, userId, { now: new Date(now) }),
  ]);
  return { items: parts.flat().filter((i) => !hidden.has(`${i.kind}:${i.target}`)) };
}

// --- Old notifications ------------------------------------------------------------------------------------------------------------

const GAME_NOTES = new Set(['game_needs_result', 'player_joined', 'player_left', 'game_invite', 'circle_event', 'game_postponed', 'venue_new_game', 'free_tonight_game', 'challenge_accepted', 'availability_requested', 'series_game_added', 'late_taps', 'game_result', 'game_result_corrected', 'booking_game_unvenued']);
const FIXTURE_NOTES = new Set(['result_to_confirm', 'result_disputed', 'game_result_final', 'fixture_scheduled', 'fixture_postponed']);
const BOARD_NOTES = new Set(['scoreboard_appointed', 'timekeeper_appointed']);

/**
 * What has become of the thing each notification was about, when it has moved on since: "Add the result" is answered,
 * a booking was cancelled, a game got a score. Only the owner's own notifications are read.
 */
export async function notesNow(svc: SupabaseClient, userId: string, noteIds: string[], now: number = Date.now()): Promise<{ now: Record<string, NoteNow> }> {
  if (!noteIds.length) return { now: {} };
  const notes = await rows<{ id: string; type: string; payload: Record<string, unknown> }>(svc.from('notifications').select('id,type,payload').eq('user_id', userId).in('id', noteIds.slice(0, 100)));
  const pick = (types: Set<string>, key: string) => [...new Set(notes.filter((n) => types.has(n.type)).map((n) => (key === 'matchId' && n.type === 'availability_requested' ? (n.payload['subjectType'] === 'match' ? n.payload['subjectId'] : null) : n.payload[key])).filter((x): x is string => typeof x === 'string' && x.length === 36))];
  const load = async (table: string, ids: string[]) => new Map(ids.length ? (await rows(svc.from(table).select('*').in('id', ids))).map((r) => [r.id, r]) : []);
  const [matches, fixtures, boards, bookings, joins, challengeRows, entries] = await Promise.all([
    load('matches', pick(GAME_NOTES, 'matchId')),
    load('fixtures', pick(FIXTURE_NOTES, 'fixtureId')),
    load('scoreboards', pick(BOARD_NOTES, 'boardId')),
    load('bookings', pick(new Set(['booking_requested']), 'bookingId')),
    load('team_join_requests', pick(new Set(['team_join_request']), 'requestId')),
    load('challenges', pick(new Set(['challenge_time_proposed']), 'challengeId')),
    (async () => {
      const comps = pick(new Set(['entry_received']), 'competitionId');
      const list = comps.length ? await rows<{ competition_id: string; team_id: string; status: string }>(svc.from('competition_entries').select('competition_id,team_id,status').in('competition_id', comps)) : [];
      return new Map(list.map((e) => [`${e.competition_id}:${e.team_id}`, e.status]));
    })(),
  ]);
  const score = (r: Row) => (r['home_score'] != null && r['away_score'] != null ? `${String(r['home_score'])}–${String(r['away_score'])}` : null);
  const out: Record<string, NoteNow> = {};
  for (const n of notes) {
    const p = n.payload;
    const say = (line: string | null, done = true) => {
      if (line) out[n.id] = { line, done };
    };
    const m = matches.get(String(n.type === 'availability_requested' ? p['subjectId'] : p['matchId']));
    const f = fixtures.get(String(p['fixtureId']));
    if (GAME_NOTES.has(n.type) && m) {
      const s = String(m['status']);
      const isScore = n.type === 'game_result' || n.type === 'game_result_corrected';
      if (s === 'cancelled') say('This game was cancelled');
      else if (s === 'no_result') say('Closed with no result');
      else if (s === 'finished') {
        if (!isScore) say(score(m) ? `Result: ${score(m)}` : 'This game has been played');
        else if (p['home'] !== m['home_score'] || p['away'] !== m['away_score']) say(score(m) ? `Now ${score(m)}` : 'This result was taken back');
      } else if (isScore) say('This result was taken back');
      else if (s === 'postponed' && n.type !== 'game_postponed') say('Postponed since');
    } else if (FIXTURE_NOTES.has(n.type) && f) {
      if (f['status'] === 'cancelled') say('This game was cancelled');
      else if (f['status'] === 'finished' && n.type !== 'game_result_final') say(`Settled: ${score(f) ?? 'finished'}`);
      else if (n.type === 'game_result_final' && (f['status'] !== 'finished' || p['home'] !== f['home_score'] || p['away'] !== f['away_score'])) say(f['status'] === 'finished' ? `Now ${score(f)}` : 'This result was taken back');
      else if (n.type === 'result_to_confirm' && f['status'] === 'disputed') say('The captains disagree. The organiser decides.', false);
    } else if (BOARD_NOTES.has(n.type)) {
      const b = boards.get(String(p['boardId']));
      const role = n.type === 'timekeeper_appointed' ? 'timekeeper_id' : 'official_id';
      if (b?.['closed_reason']) say('This game is over');
      else if (b && b[role] !== userId) say('Someone else has this job now');
    } else if (n.type === 'booking_requested') {
      const b = bookings.get(String(p['bookingId']));
      if (b && b['status'] !== 'requested') say({ confirmed: 'Confirmed', declined: 'Declined', cancelled: 'Cancelled' }[String(b['status'])] ?? null);
      else if (b && b['starts_at'] && new Date(String(b['starts_at'])).getTime() < now) say('That time has passed');
    } else if (n.type === 'team_join_request') {
      const r = joins.get(String(p['requestId']));
      if (r && r['status'] !== 'pending') say({ accepted: 'They were let in', declined: 'Declined', withdrawn: 'They took it back' }[String(r['status'])] ?? null);
    } else if (n.type === 'challenge_time_proposed') {
      const c = challengeRows.get(String(p['challengeId']));
      if (c && c['status'] !== 'reschedule_proposed') say(c['status'] === 'accepted' ? 'Accepted: it’s a game' : c['status'] === 'open' ? 'Their time was withdrawn' : 'This challenge is over');
    } else if (n.type === 'entry_received' && p['status'] === 'pending') {
      const s = entries.get(`${String(p['competitionId'])}:${String(p['teamId'])}`);
      if (s && s !== 'pending') say({ approved: 'Approved', rejected: 'Declined', withdrawn: 'They withdrew' }[s] ?? null);
    }
  }
  return { now: out };
}
