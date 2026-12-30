import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  addPoolPlayersSchema,
  knockoutRoundLabel,
  lateRounds,
  latePoolPlayerSchema,
  movePoolMatchSchema,
  movePoolSchema,
  poolCashSchema,
  poolEntryIdSchema,
  poolStartsSchema,
  roundStartsAt,
  runPoolAgainSchema,
} from '@chabuka/shared';
import type { PoolSettings } from '@chabuka/shared';
import { z } from 'zod';
import { ActionError, notifyUsers } from './actions.js';
import { newCourtCode } from './courts.js';
import { entryNow } from './entries.js';
import { boardInUse, moveGame } from './games.js';
import type { GameBoard } from './games.js';
import { isMinor } from './guardians.js';
import { applyChange, change, commit, follows, versionOf } from './lifecycle.js';
import type { Check, Write } from './lifecycle.js';
import { notes } from './notes.js';
import { entriesOf, holding, loadPool, matchRow, matchesOf, refuseCancelled, requireOrganiser } from './pool.js';
import type { EntryRow, MatchRow, PoolRow } from './pool.js';

// Running a pool night: names the organiser types in, cash paid at the bar, starts for weaker players, someone turning
// up late, moving the date, and running last week's tournament again. Drawing and results are in pool.ts.

type Deps = { now?: Date };
type Pool = PoolRow & { pool_settings: PoolSettings };
const versionIn = (r: object) => (r as { version?: number | null }).version ?? null;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const typedRow = (g: Pool, userId: string, p: { name: string; partner?: string | undefined; paid?: boolean | undefined }, now: Date) => ({
  id: crypto.randomUUID(),
  competition_id: g.id,
  user_id: null,
  typed: true,
  added_by: userId,
  player_name: p.name,
  partner_name: g.pool_settings.play === 'doubles' ? p.partner ?? null : null,
  status: 'confirmed',
  cash_paid_at: p.paid ? now.toISOString() : null,
  created_at: now.toISOString(),
});

function refuseNoPartner(g: Pool, players: { name: string; partner?: string | undefined }[]) {
  const alone = g.pool_settings.play === 'doubles' ? players.find((p) => !p.partner) : undefined;
  if (alone) throw new ActionError(400, `This is doubles: add a partner for ${alone.name}.`);
}

/** Names the organiser types or pastes. They are in straight away; a name already on the list is left alone. */
export async function addPlayers(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const parsed = addPoolPlayersSchema.safeParse(raw);
  if (!parsed.success) throw new ActionError(400, parsed.error.issues[0]?.message ?? 'Check the names.');
  const input = parsed.data;
  const now = deps.now ?? new Date();
  return change(async () => {
    const version = await versionOf(svc, 'competitions', input.competitionId);
    const g = await loadPool(svc, input.competitionId);
    requireOrganiser(g, userId);
    refuseCancelled(g);
    if (g.status !== 'registration') throw new ActionError(409, 'The draw is made. Add someone as a late player instead.');
    refuseNoPartner(g, input.players);
    const s = g.pool_settings;
    const here = (await entriesOf(svc, g.id)).filter((e) => holding(e, now));
    const fresh: typeof input.players = [];
    const already: string[] = [];
    for (const p of input.players) {
      if (here.some((e) => same(e.player_name, p.name)) || fresh.some((f) => same(f.name, p.name))) already.push(p.name);
      else fresh.push(p);
    }
    if (!fresh.length) return { state: 'unchanged' as const, added: 0, already };
    const total = here.length + fresh.length;
    if (total > 128) throw new ActionError(409, 'A tournament holds 128 at most.');
    if (total > s.fieldLimit && !input.makeRoom) {
      return { state: 'full' as const, added: 0, already, places: Math.max(0, s.fieldLimit - here.length), needed: total };
    }
    await commit(svc, {
      checks: [{ table: 'competitions', id: g.id, version, touch: true }],
      event: { entity: 'competitions', entity_id: g.id, type: 'pool_names_added', actor_id: userId, data: { count: fresh.length } },
      writes: [
        { op: 'insert', table: 'pool_entries', rows: fresh.map((p) => typedRow(g, userId, p, now)) },
        ...(total > s.fieldLimit ? ([{ op: 'update', table: 'competitions', where: { id: g.id }, set: { pool_settings: { ...s, fieldLimit: total }, max_entries: total }, expect: 1 }] satisfies Write[]) : []),
      ],
    });
    return { state: 'added' as const, added: fresh.length, already };
  });
}

/** "Paid in cash": the organiser's own note. Nothing is charged. An entry still waiting for its online payment is in once they say so. */
export async function markCash(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const { entryId, paid } = poolCashSchema.parse(raw);
  const now = deps.now ?? new Date();
  return change(async () => {
    const found = await entryNow<EntryRow>(svc, 'pool_entries', entryId);
    if (!found) throw new ActionError(404, 'Entry not found.');
    const { entry, version } = found;
    const g = await loadPool(svc, entry.competition_id);
    requireOrganiser(g, userId);
    if (entry.status === 'cancelled' || entry.status === 'refunded') throw new ActionError(409, 'This entry was taken out.');
    if (entry.paid_ref) throw new ActionError(409, 'This entry was paid online.');
    if (!!entry.cash_paid_at === paid) return { state: paid ? 'paid' : 'not_paid' };
    const lets = paid && entry.status === 'pending_payment';
    await commit(svc, {
      checks: [{ table: 'pool_entries', id: entry.id, version }],
      event: {
        entity: 'pool_entries',
        entity_id: entry.id,
        type: paid ? 'paid_cash' : 'unpaid_cash',
        actor_id: userId,
        data: { competitionId: g.id, ...notes(userId, lets ? [{ to: [entry.user_id], type: 'pool_entry_confirmed', payload: { competitionId: g.id, title: g.name, player: entry.player_name } }] : []) },
      },
      writes: [{ op: 'update', table: 'pool_entries', where: { id: entry.id }, set: { cash_paid_at: paid ? now.toISOString() : null, ...(lets ? { status: 'confirmed' } : {}) }, expect: 1 }],
    });
    return { state: paid ? 'paid' : 'not_paid' };
  });
}

async function boardsOf(svc: SupabaseClient, ids: string[]): Promise<Map<string, GameBoard & { config?: { start?: { home: number; away: number } } }>> {
  if (!ids.length) return new Map();
  const { data } = await svc.from('scoreboards').select('*').in('pool_match_id', ids);
  return new Map(((data ?? []) as (GameBoard & { pool_match_id: string })[]).map((b) => [b.pool_match_id, b]));
}

/** The frames each player begins on. Matches already reported or being scored keep the start they were played with. */
export async function setStarts(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = poolStartsSchema.parse(raw);
  return change(async () => {
    const g = await loadPool(svc, input.competitionId);
    requireOrganiser(g, userId);
    refuseCancelled(g);
    const entries = new Map((await entriesOf(svc, g.id)).map((e) => [e.id, e]));
    const race = g.pool_settings.raceTo;
    const changed = input.starts.filter((x) => {
      const e = entries.get(x.entryId);
      if (!e) throw new ActionError(404, 'Entry not found.');
      if (x.start >= race) throw new ActionError(400, `It's a race to ${race}: the most someone can start on is ${race - 1}.`);
      return (e.head_start ?? 0) !== x.start;
    });
    if (!changed.length) return { state: 'unchanged' };
    const ids = new Set(changed.map((x) => x.entryId));
    const open = (await matchesOf(svc, g.id)).filter((m) => m.status === 'scheduled' && (ids.has(m.entry_a ?? '') || ids.has(m.entry_b ?? '')));
    const boards = await boardsOf(svc, open.map((m) => m.id));
    const writes: Write[] = changed.map((x) => ({ op: 'update', table: 'pool_entries', where: { id: x.entryId }, set: { head_start: x.start }, expect: 1 }));
    const checks: Check[] = [{ table: 'competitions', id: g.id, version: versionIn(g), touch: true }];
    for (const m of open) {
      const b = boards.get(m.id);
      if (!b) continue;
      const boardId = b.id;
      checks.push({ table: 'scoreboards', id: boardId, version: b.version ?? null });
      if (boardInUse(b)) writes.push({ op: 'update', table: 'pool_matches', where: { id: m.id }, set: { start_a: b.config?.start?.home ?? 0, start_b: b.config?.start?.away ?? 0 } });
      // Opened but not started: it is made again with the right start.
      else writes.push({ op: 'delete', table: 'scoreboards', where: { id: boardId } });
    }
    await applyChange(svc, { checks, writes });
    return { state: 'saved' };
  });
}

// --- a player who turns up late -----------------------------------------------------------------------------------------
export interface LatePlaces {
  /** Players with no first match, waiting in the next round: a late player meets one of them. */
  byes: { entryId: string; matchNo: number | null }[];
  /** Players who haven't started a match: a late player can take their place if they never came. */
  instead: string[];
  /** A league, or the groups, someone can still join. */
  join: (string | null)[];
}

const untouched = (m: MatchRow, b: GameBoard | undefined): boolean => m.status === 'scheduled' && !boardInUse(b ?? null);

export function latePlaces(g: Pool, matches: MatchRow[], boards: Map<string, GameBoard>): LatePlaces {
  if (g.status !== 'live') return { byes: [], instead: [], join: [] };
  const free = (m: MatchRow) => untouched(m, boards.get(m.id));
  const fed = new Set(matches.flatMap((m) => [m.winner_to, m.loser_to]).filter((t) => !!t).map((t) => `${t!.matchNo}:${t!.side}`));
  const byes =
    g.pool_settings.format === 'knockout'
      ? matches
          .filter((m) => m.stage === 'knockout' && m.bracket !== 'third' && m.round > 1 && free(m))
          .flatMap((m) => (['a', 'b'] as const).flatMap((side) => {
            const entryId = side === 'a' ? m.entry_a : m.entry_b;
            return entryId && !fed.has(`${m.match_no}:${side}`) ? [{ entryId, matchNo: m.match_no }] : [];
          }))
      : [];
  const inMatches = [...new Set(matches.flatMap((m) => [m.entry_a, m.entry_b]).filter((x): x is string => !!x))];
  const instead = inMatches.filter((id) => matches.filter((m) => m.entry_a === id || m.entry_b === id).every((m) => m.status === 'cancelled' || free(m)));
  const join: (string | null)[] =
    g.pool_settings.format === 'round_robin'
      ? [null]
      : g.pool_settings.format === 'groups_knockout' && !matches.some((m) => m.stage === 'knockout')
        ? [...new Set(matches.map((m) => m.group_label ?? 'A'))].sort()
        : [];
  return { byes, instead, join };
}

export async function lateView(svc: SupabaseClient, userId: string, competitionId: string) {
  const g = await loadPool(svc, competitionId);
  requireOrganiser(g, userId);
  const matches = await matchesOf(svc, g.id);
  return latePlaces(g, matches, await boardsOf(svc, matches.map((m) => m.id)));
}

/** Someone turns up after the draw. They go where nothing has been played yet, and everyone else's matches stay as they are. */
export async function addLate(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const parsed = latePoolPlayerSchema.safeParse(raw);
  if (!parsed.success) throw new ActionError(400, parsed.error.issues[0]?.message ?? 'Check the name.');
  const input = parsed.data;
  const now = deps.now ?? new Date();
  return change(async () => {
    const version = await versionOf(svc, 'competitions', input.competitionId);
    const g = await loadPool(svc, input.competitionId);
    requireOrganiser(g, userId);
    refuseCancelled(g);
    if (g.status === 'registration') throw new ActionError(409, 'The draw is not made yet: add them with the others.');
    if (g.status !== 'live') throw new ActionError(409, 'This tournament is over.');
    refuseNoPartner(g, [input]);
    const entries = await entriesOf(svc, g.id);
    if (entries.some((e) => e.status === 'confirmed' && same(e.player_name, input.name))) throw new ActionError(409, `${input.name} is already in.`);
    const matches = await matchesOf(svc, g.id);
    const boards = await boardsOf(svc, matches.map((m) => m.id));
    const can = latePlaces(g, matches, boards);
    const entry = typedRow(g, userId, input, now);
    const place = input.place;
    const writes: Write[] = [{ op: 'insert', table: 'pool_entries', row: entry }];
    const checks: Check[] = [{ table: 'competitions', id: g.id, version, touch: true }];
    const gone = 'That place has gone: a match there has started. Pick another.';
    const touch = (m: MatchRow, set: Record<string, unknown>) => {
      checks.push({ table: 'pool_matches', id: m.id, version: versionIn(m) });
      writes.push({ op: 'update', table: 'pool_matches', where: { id: m.id }, set, expect: 1 });
      const b = boards.get(m.id);
      if (b) writes.push({ op: 'delete', table: 'scoreboards', where: { id: b.id } });
    };
    let told: string | null = null;
    if (place.kind === 'bye') {
      if (!can.byes.some((b) => b.entryId === place.entryId)) throw new ActionError(409, gone);
      const next = matches.find((m) => m.stage === 'knockout' && m.round > 1 && (m.entry_a === place.entryId || m.entry_b === place.entryId) && can.byes.some((b) => b.entryId === place.entryId && b.matchNo === m.match_no))!;
      const side = next.entry_a === place.entryId ? 'a' : 'b';
      const round = next.round - 1;
      const last = Math.max(...matches.filter((m) => m.bracket === 'main').map((m) => m.round));
      touch(next, { [side === 'a' ? 'entry_a' : 'entry_b']: null, court_id: null, called_at: null, started_at: null });
      writes.push({
        op: 'insert',
        table: 'pool_matches',
        row: matchRow(g, {
          stage: 'knockout',
          bracket: 'main',
          round,
          slot: 2 * (next.slot - 1) + (side === 'a' ? 1 : 2),
          match_no: Math.max(...matches.map((m) => m.match_no ?? 0)) + 1,
          round_label: matches.find((m) => m.bracket === 'main' && m.round === round)?.round_label ?? knockoutRoundLabel(last - round, round),
          winner_to: { matchNo: next.match_no!, side },
          entry_a: place.entryId,
          entry_b: entry.id,
        }),
      });
      told = place.entryId;
    } else if (place.kind === 'instead') {
      if (!can.instead.includes(place.entryId)) throw new ActionError(409, gone);
      const out = entries.find((e) => e.id === place.entryId)!;
      Object.assign(entry, { seed: out.seed });
      for (const m of matches.filter((x) => x.status === 'scheduled' && (x.entry_a === out.id || x.entry_b === out.id))) touch(m, { [m.entry_a === out.id ? 'entry_a' : 'entry_b']: entry.id });
      checks.push({ table: 'pool_entries', id: out.id, version: out.version ?? null });
      writes.push({ op: 'update', table: 'pool_entries', where: { id: out.id }, set: { status: 'cancelled', seed: null }, expect: 1 });
      told = out.id;
    } else {
      if (!can.join.includes(place.group)) throw new ActionError(409, 'Nobody can join any more.');
      const stage = g.pool_settings.format === 'round_robin' ? ('league' as const) : ('group' as const);
      const field = matches.filter((m) => m.stage === stage && (stage === 'league' || (m.group_label ?? 'A') === place.group));
      const others = [...new Set(field.flatMap((m) => [m.entry_a, m.entry_b]).filter((x): x is string => !!x))];
      const past = (round: number) => stage === 'league' && !!g.pool_settings.roundEveryDays && new Date(roundStartsAt(g.pool_settings, round)).getTime() < now.getTime() - 12 * 3_600_000;
      const rounds = field.map((m) => ({ round: m.round, open: field.some((x) => x.round === m.round && untouched(x, boards.get(x.id))) && !past(m.round), a: m.entry_a ?? '', b: m.entry_b ?? '' }));
      const slot = Math.max(0, ...field.map((m) => m.slot));
      const rows = lateRounds(entry.id, others, rounds, stage === 'league' ? g.pool_settings.legs ?? 1 : 1);
      writes.push({
        op: 'insert',
        table: 'pool_matches',
        rows: rows.map((p, i) => matchRow(g, { stage, group_label: place.group, round: p.round, slot: slot + i + 1, entry_a: p.home, entry_b: p.away, ...(stage === 'league' ? { starts_at: roundStartsAt(g.pool_settings, p.round) } : {}) })),
      });
    }
    const person = told ? entries.find((e) => e.id === told)?.user_id : null;
    await commit(svc, {
      checks,
      event: {
        entity: 'competitions',
        entity_id: g.id,
        type: 'pool_late_player',
        actor_id: userId,
        data: { entryId: entry.id, name: entry.player_name, place, ...notes(userId, [place.kind === 'instead' ? { to: [person], type: 'pool_entry_cancelled', payload: { competitionId: g.id, title: g.name, player: entries.find((e) => e.id === told)?.player_name } } : { to: [person], type: 'pool_late_opponent', payload: { competitionId: g.id, title: g.name, player: entry.player_name } }]) },
      },
      writes,
    });
    return { state: 'in', entryId: entry.id };
  });
}

// --- "that's me" --------------------------------------------------------------------------------------------------------
/** Someone with an account says a typed name is theirs. The organiser, who knows who came, says yes or no. */
export async function askForName(svc: SupabaseClient, userId: string, raw: unknown) {
  const { entryId } = poolEntryIdSchema.parse(raw);
  if (await isMinor(svc, userId)) throw new ActionError(403, 'Ask the organiser: names of players under 18 are not typed in.');
  return change(async () => {
    const found = await entryNow<EntryRow>(svc, 'pool_entries', entryId);
    if (!found || !found.entry.typed || found.entry.status !== 'confirmed') throw new ActionError(404, 'Name not found.');
    const { entry, version } = found;
    if (entry.user_id === userId || entry.claim_by === userId) return { state: 'asked' };
    if (entry.user_id) throw new ActionError(409, 'Someone already has this name.');
    if (entry.claim_by) throw new ActionError(409, 'Someone else has asked for this name. The organiser will decide.');
    const g = await loadPool(svc, entry.competition_id);
    if ((await entriesOf(svc, g.id)).some((e) => e.status === 'confirmed' && (e.user_id === userId || e.claim_by === userId))) throw new ActionError(409, 'You are already in this tournament.');
    const { data } = await svc.from('profiles').select('name').eq('id', userId).maybeSingle();
    await commit(svc, {
      checks: [{ table: 'pool_entries', id: entry.id, version }],
      event: { entity: 'pool_entries', entity_id: entry.id, type: 'claim', actor_id: userId, data: { competitionId: g.id, ...notes(null, [{ to: [g.organiser_id], type: 'pool_name_claim', payload: { competitionId: g.id, title: g.name, player: entry.player_name, who: (data as { name?: string | null } | null)?.name ?? 'Someone' } }]) } },
      writes: [{ op: 'update', table: 'pool_entries', where: { id: entry.id }, set: { claim_by: userId }, expect: 1 }],
    });
    return { state: 'asked' };
  });
}

export async function answerName(svc: SupabaseClient, userId: string, raw: unknown) {
  const { entryId, yes } = poolEntryIdSchema.extend({ yes: z.boolean() }).parse(raw);
  return change(async () => {
    const found = await entryNow<EntryRow>(svc, 'pool_entries', entryId);
    if (!found) throw new ActionError(404, 'Name not found.');
    const { entry, version } = found;
    const g = await loadPool(svc, entry.competition_id);
    requireOrganiser(g, userId);
    if (!entry.claim_by) throw new ActionError(409, 'Nobody is asking for this name now.');
    await commit(svc, {
      checks: [{ table: 'pool_entries', id: entry.id, version }],
      event: { entity: 'pool_entries', entity_id: entry.id, type: yes ? 'linked' : 'not_linked', actor_id: userId, data: { competitionId: g.id, ...notes(userId, [yes ? { to: [entry.claim_by], type: 'pool_entry_confirmed', payload: { competitionId: g.id, title: g.name, player: entry.player_name } } : null]) } },
      writes: [{ op: 'update', table: 'pool_entries', where: { id: entry.id }, set: { claim_by: null, ...(yes ? { user_id: entry.claim_by } : {}) }, expect: 1 }],
    });
    return { state: yes ? 'linked' : 'no' };
  });
}

// --- dates --------------------------------------------------------------------------------------------------------------
const day = (iso: string) => iso.slice(0, 10);

/** A new date for the tournament: everything not yet played moves by the same amount, and everyone in it is told. */
export async function movePool(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = movePoolSchema.parse(raw);
  return change(async () => {
    const version = await versionOf(svc, 'competitions', input.competitionId);
    const g = await loadPool(svc, input.competitionId);
    requireOrganiser(g, userId);
    if (g.status === 'cancelled' || g.status === 'finished') throw new ActionError(409, 'This tournament is over.');
    const s = g.pool_settings;
    const by = new Date(input.startsAt).getTime() - new Date(s.startsAt).getTime();
    if (by === 0) return { state: 'unchanged', onSale: false };
    const shift = (iso: string) => new Date(new Date(iso).getTime() + by).toISOString();
    const open = (await matchesOf(svc, g.id)).filter((m) => m.status === 'scheduled' && m.starts_at);
    const people = (await entriesOf(svc, g.id)).filter((e) => e.status === 'confirmed' || e.status === 'pending_payment').map((e) => e.user_id);
    const times = new Map<string, string[]>();
    for (const m of open) times.set(m.starts_at!, [...(times.get(m.starts_at!) ?? []), m.id]);
    await commit(svc, {
      checks: [{ table: 'competitions', id: g.id, version, touch: true }],
      event: { entity: 'competitions', entity_id: g.id, type: 'pool_moved', actor_id: userId, data: { from: s.startsAt, to: input.startsAt, ...notes(userId, [{ to: people, type: 'pool_moved', payload: { competitionId: g.id, title: g.name, startsAt: input.startsAt } }]) } },
      writes: [
        { op: 'update', table: 'competitions', where: { id: g.id }, set: { pool_settings: { ...s, startsAt: input.startsAt }, starts_on: day(input.startsAt), ...(g.registration_closes_at ? { registration_closes_at: shift(g.registration_closes_at) } : {}) }, expect: 1 },
        ...[...times].map(([at, ids]) => ({ op: 'update' as const, table: 'pool_matches', where: { id: ids }, set: { starts_at: shift(at) } })),
      ],
    });
    return { state: 'moved', onSale: !!g.waitapp_event_id };
  });
}

/** A new time for one match of a league. */
export async function moveMatch(svc: SupabaseClient, userId: string, raw: unknown) {
  const input = movePoolMatchSchema.parse(raw);
  await moveGame(svc, { table: 'pool_matches', id: input.matchId, actor: userId }, async (row) => {
    const m = row as unknown as MatchRow;
    if (!m.competition_id) throw new ActionError(409, 'Only tournament matches have a date set by the organiser.');
    const g = await loadPool(svc, m.competition_id);
    requireOrganiser(g, userId);
    if (m.status !== 'scheduled') throw new ActionError(409, 'This match has been played.');
    const two = (await entriesOf(svc, g.id)).filter((e) => e.id === m.entry_a || e.id === m.entry_b);
    const nm = (id: string | null) => two.find((e) => e.id === id)?.player_name ?? '';
    const people = two.map((e) => e.user_id).filter((u) => u !== userId);
    return { type: 'moved', set: { starts_at: input.startsAt }, data: { people, competitionId: g.id, title: `${nm(m.entry_a)} v ${nm(m.entry_b)}`, startsAt: input.startsAt }, result: 'moved' as const };
  });
  return { state: 'moved' };
}

follows('pool_matches:moved', [
  {
    name: 'people',
    run: (_svc, e) => notifyUsers((e.data['people'] as (string | null)[] | undefined) ?? [], 'pool_moved', { competitionId: e.data['competitionId'], title: e.data['title'], startsAt: e.data['startsAt'] }),
  },
]);

// --- run it again -------------------------------------------------------------------------------------------------------
/** What a copy keeps. Never the entries' money, the WaitApp sale, results, or anything tied to the old date. */
const KEPT = ['sport_id', 'name', 'kind', 'format', 'category', 'area', 'visibility', 'org_id', 'circle_id', 'country_code', 'fee_currency', 'description', 'banner_url', 'location', 'location_lat', 'location_lng', 'venue_id', 'host_name', 'host_logo_url', 'host_contact', 'host_website', 'cause_name', 'cause_description', 'cause_url', 'fundraising_note', 'entry_fee_note', 'max_entries'];

/** The same id for the same tournament and date, so pressing twice makes one copy. */
const copyId = (from: string, at: string) => {
  const h = crypto.createHash('sha256').update(`pool-again|${from}|${new Date(at).toISOString()}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

export async function runAgain(svc: SupabaseClient, userId: string, raw: unknown, deps: Deps = {}) {
  const input = runPoolAgainSchema.parse(raw);
  const now = deps.now ?? new Date();
  const g = await loadPool(svc, input.competitionId);
  requireOrganiser(g, userId);
  const twin = copyId(g.id, input.startsAt);
  const { data: made } = await svc.from('competitions').select('id,status').eq('id', twin).maybeSingle();
  if (made && (made as { status: string }).status !== 'cancelled') return { competitionId: twin, state: 'exists' as const };
  const id = made ? crypto.randomUUID() : twin;
  const s = g.pool_settings;
  const by = new Date(input.startsAt).getTime() - new Date(s.startsAt).getTime();
  const { error } = await svc.from('competitions').insert({
    ...Object.fromEntries(KEPT.filter((k) => g[k] !== undefined).map((k) => [k, g[k]])),
    id,
    organiser_id: userId,
    status: 'registration',
    requires_approval: false,
    starts_on: day(input.startsAt),
    // Last time's seed order is about last time's players.
    pool_settings: { ...s, startsAt: input.startsAt, seedingMethod: s.seedingMethod === 'manual' ? 'rating' : s.seedingMethod },
    ...(g.registration_closes_at ? { registration_closes_at: new Date(new Date(g.registration_closes_at).getTime() + by).toISOString() } : {}),
  });
  if (error?.code === '23505') return { competitionId: id, state: 'exists' as const };
  if (error) throw new ActionError(500, 'Could not copy the tournament.');

  const [{ data: courts }, old] = await Promise.all([svc.from('competition_courts').select('label,kind,sort,stream_url').eq('competition_id', g.id).order('sort'), entriesOf(svc, g.id)]);
  // The same tables, each with a new code.
  for (const c of (courts ?? []) as Record<string, unknown>[]) await svc.from('competition_courts').insert({ ...c, competition_id: id, code: newCourtCode() });
  // It counts towards the same rankings.
  const { data: ranked } = await svc.from('pool_ranking_events').select('ranking_id').eq('competition_id', g.id);
  if (ranked?.length) await svc.from('pool_ranking_events').upsert((ranked as { ranking_id: string }[]).map((r) => ({ ...r, competition_id: id })), { onConflict: 'ranking_id,competition_id' });
  const last = old.filter((e) => e.status === 'confirmed');
  const names = input.bringNames ? last.filter((e) => e.typed && !e.user_id) : [];
  if (names.length) {
    const copy = { ...g, id } as Pool;
    await applyChange(svc, { writes: [{ op: 'insert', table: 'pool_entries', rows: names.map((e) => ({ ...typedRow(copy, userId, { name: e.player_name, partner: e.partner_name ?? undefined }, now), head_start: e.head_start ?? 0 })) }] });
  }
  const people = [...new Set(last.map((e) => e.user_id).filter((u): u is string => !!u && u !== userId))];
  if (input.invite && people.length) await notifyUsers(people, 'pool_again', { competitionId: id, title: g.name, startsAt: input.startsAt });
  return { competitionId: id, state: 'copied' as const, names: names.length, invited: input.invite ? people.length : 0 };
}
