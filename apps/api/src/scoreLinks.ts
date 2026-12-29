// Links that let one named person keep score for one event without an account. Every write goes through the same
// functions the organiser uses, on their behalf, after checking the thing written belongs to the link's own event.
// A link never publishes results.
import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createScoreLinkSchema, revokeScoreLinkSchema, scoreOpenSchema, scoreWriteSchema } from '@chabuka/shared';
import { ActionError } from './actions.js';
import { manageActivity, recordPlaces, staffBoard } from './activities.js';
import { splitMark, splitPointsOf, voidSplit } from './broadcast.js';
import { loadCompetitionV2, requireOrganiser } from './competitions.js';
import { recordFixture } from './fixtures.js';
import { saveGolfScores } from './golfDays.js';
import { recordFrames } from './pool.js';
import { finishMark, resolveMark, voidMark } from './races.js';
import { maskedEntryNames, shortName } from './roster.js';
import { tvView } from './tv.js';

type Row = Record<string, unknown>;
type Kind = 'race' | 'golf' | 'matches' | 'activity';
const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const DAY = 86_400_000;

/** Who may make and switch off links for an event, and what kind of scoring it takes. */
async function owned(svc: SupabaseClient, userId: string, eventId: string): Promise<{ kind: Kind; startsOn: string | null }> {
  const { data } = await svc.from('competitions').select('*').eq('id', eventId).maybeSingle();
  const comp = data as Row | null;
  if (comp) {
    await requireOrganiser(svc, await loadCompetitionV2(svc, eventId), userId);
    return { kind: comp['kind'] === 'race' ? 'race' : comp['kind'] === 'golf_day' ? 'golf' : 'matches', startsOn: (comp['starts_on'] as string | null) ?? null };
  }
  const a = await manageActivity(svc, eventId, userId);
  return { kind: 'activity', startsOn: (a as { starts_on?: string | null }).starts_on ?? null };
}

export async function createScoreLink(svc: SupabaseClient, userId: string, raw: unknown, deps: { now?: Date } = {}) {
  const input = createScoreLinkSchema.parse(raw);
  const now = deps.now ?? new Date();
  const { kind, startsOn } = await owned(svc, userId, input.eventId);
  const { data: have } = await svc.from('score_links').select('id').eq('event_id', input.eventId).is('revoked_at', null);
  if (((have ?? []) as unknown[]).length >= 40) throw new ActionError(409, 'Switch off some links before making more.');
  const token = crypto.randomBytes(24).toString('base64url');
  // Good until two days after the event starts, or two days from now if that has passed.
  const from = Math.max(now.getTime(), startsOn ? new Date(startsOn).getTime() : 0);
  const id = crypto.randomUUID();
  const { error } = await svc.from('score_links').insert({
    id, event_id: input.eventId, event_kind: kind, token_hash: hash(token), for_name: input.forName, for_phone: input.forPhone,
    created_by: userId, created_at: now.toISOString(), expires_at: new Date(from + 2 * DAY).toISOString(),
    claimed_name: null, claimed_phone: null, claimed_at: null, device_hash: null, last_used_at: null, revoked_at: null,
  });
  if (error) throw new ActionError(500, 'Could not make the link.');
  return { linkId: id, token };
}

export async function revokeScoreLink(svc: SupabaseClient, userId: string, raw: unknown) {
  const { linkId } = revokeScoreLinkSchema.parse(raw);
  const { data } = await svc.from('score_links').select('*').eq('id', linkId).maybeSingle();
  const l = data as Row | null;
  if (!l) throw new ActionError(404, 'Link not found.');
  await owned(svc, userId, String(l['event_id']));
  await svc.from('score_links').update({ revoked_at: new Date().toISOString() }).eq('id', linkId);
  return { state: 'revoked' };
}

export async function listScoreLinks(svc: SupabaseClient, userId: string, eventId: string) {
  await owned(svc, userId, eventId);
  const { data } = await svc.from('score_links').select('*').eq('event_id', eventId).order('created_at', { ascending: false });
  const links = (data ?? []) as Row[];
  const makers = links.length ? await svc.from('profiles').select('*').in('id', [...new Set(links.map((l) => String(l['created_by'])))]) : { data: [] };
  const names = new Map(((makers.data ?? []) as Row[]).map((p) => [String(p['id']), String(p['display_name'] ?? p['full_name'] ?? 'An organiser')]));
  const { data: log } = links.length ? await svc.from('score_link_log').select('*').in('link_id', links.map((l) => String(l['id']))).order('at', { ascending: false }).limit(500) : { data: [] };
  return {
    links: links.map((l) => ({
      id: String(l['id']),
      forName: String(l['for_name']),
      forPhone: (l['for_phone'] as string | null) ?? null,
      sentBy: names.get(String(l['created_by'])) ?? 'An organiser',
      createdAt: String(l['created_at']),
      expiresAt: String(l['expires_at']),
      openedBy: (l['claimed_name'] as string | null) ?? null,
      openedPhone: (l['claimed_phone'] as string | null) ?? null,
      openedAt: (l['claimed_at'] as string | null) ?? null,
      revoked: !!l['revoked_at'],
      entries: ((log ?? []) as Row[]).filter((x) => x['link_id'] === l['id']).slice(0, 30).map((x) => ({ at: String(x['at']), what: String(x['what']) })),
    })),
  };
}

/** The link a request came with, if it is still good and this is the phone that opened it. */
async function linkFor(svc: SupabaseClient, token: string, now: Date) {
  const { data } = await svc.from('score_links').select('*').eq('token_hash', hash(token)).maybeSingle();
  const l = data as Row | null;
  if (!l) throw new ActionError(404, 'That link is not right. Ask the organiser to send it again.');
  if (l['revoked_at']) throw new ActionError(410, 'The organiser switched this link off.');
  if (new Date(String(l['expires_at'])).getTime() < now.getTime()) throw new ActionError(410, 'This link has run out. Ask the organiser for a new one.');
  return l;
}

const sameDevice = (l: Row, device: string) => {
  if (l['device_hash'] !== hash(device)) throw new ActionError(409, 'This link is already in use on another phone. Ask the organiser for your own.');
};

/** Open a link. The first phone to give a name and number keeps it. */
export async function openScoreLink(svc: SupabaseClient, raw: unknown, deps: { now?: Date } = {}) {
  const input = scoreOpenSchema.parse(raw);
  const now = deps.now ?? new Date();
  let l = await linkFor(svc, input.token, now);
  if (!l['claimed_at']) {
    if (!input.name || !input.phone) return { state: 'who' as const, forName: String(l['for_name']) };
    await svc.from('score_links').update({ claimed_name: input.name, claimed_phone: input.phone, claimed_at: now.toISOString(), device_hash: hash(input.device) }).eq('id', String(l['id'])).is('claimed_at', null);
    l = await linkFor(svc, input.token, now);
  }
  sameDevice(l, input.device);
  return { state: 'open' as const, name: String(l['claimed_name']), sheet: await sheet(svc, String(l['event_id']), l['event_kind'] as Kind) };
}

/** What the scorekeeper sees: only what they need to tap in scores, with children's names shortened as on the TV. */
async function sheet(svc: SupabaseClient, eventId: string, kind: Kind) {
  if (kind === 'activity') {
    const a = await staffBoard(svc, eventId);
    return { kind, name: a.name, units: a.units.map((u) => ({ id: u.id, name: u.name })), events: a.events.map((e) => ({ id: e.id, name: e.name, done: e.places.length > 0, places: e.places.map((p) => ({ place: p.place, name: p.name })) })) };
  }
  if (kind === 'matches') {
    const v = await tvView(svc, eventId, { allowPrivate: true });
    return { kind, name: v.name, pool: v.kind === 'pool', matches: v.matches.filter((m) => m.a && m.b && m.status !== 'cancelled' && m.status !== 'declined').map((m) => ({ id: m.id, a: m.a!, b: m.b!, round: m.roundLabel, stage: m.stage, raceTo: m.raceTo, finished: m.finished, scoreA: m.scoreA, scoreB: m.scoreB })) };
  }
  const { data: c } = await svc.from('competitions').select('*').eq('id', eventId).maybeSingle();
  const comp = c as Row;
  if (kind === 'golf') {
    const { data: es } = await svc.from('golf_entries').select('*').eq('competition_id', eventId).eq('status', 'confirmed');
    const players = await maskedEntryNames(svc, (es ?? []) as (Row & { id: string; user_id: string | null; player_name: string })[], 'player_name', null);
    const { data: ss } = players.length ? await svc.from('golf_scores').select('entry_id,hole_no,strokes').in('entry_id', players.map((p) => p.id)) : { data: [] };
    const holes = Number((comp['golf_settings'] as { holes?: number } | null)?.holes) || 18;
    return { kind, name: String(comp['name']), holes, players: players.map((p) => ({ id: p.id, name: p.player_name, scores: Object.fromEntries(((ss ?? []) as Row[]).filter((s) => s['entry_id'] === p.id).map((s) => [Number(s['hole_no']), s['strokes'] as number | null])) })) };
  }
  const { data: ds } = await svc.from('race_distances').select('*').eq('competition_id', eventId).order('sort');
  const { data: es } = await svc.from('race_entries').select('*').eq('competition_id', eventId).eq('status', 'confirmed');
  const entries = (es ?? []) as (Row & { id: string; user_id: string | null; runner_name: string })[];
  // Age bands are the organiser's own, so any runner in a band is shown short here.
  const masked = await maskedEntryNames(svc, entries, 'runner_name', null);
  const names = new Map(masked.map((e) => [Number(e['bib']), e['age_group'] ? shortName(e.runner_name) : e.runner_name]));
  const ids = ((ds ?? []) as Row[]).map((d) => String(d['id']));
  const [{ data: fm }, { data: sm }] = ids.length
    ? await Promise.all([
        svc.from('race_finish_marks').select('*').in('distance_id', ids).eq('voided', false).order('recorded_at', { ascending: false }),
        svc.from('race_split_marks').select('*').in('distance_id', ids).eq('voided', false).order('recorded_at', { ascending: false }),
      ])
    : [{ data: [] }, { data: [] }];
  const mark = (m: Row) => ({ id: String(m['id']), distanceId: String(m['distance_id']), km: m['km'] == null ? null : Number(m['km']), bib: (m['bib'] as number | null) ?? null, runner: m['bib'] == null ? null : (names.get(Number(m['bib'])) ?? null), at: String(m['recorded_at']) });
  return {
    kind,
    name: String(comp['name']),
    distances: ((ds ?? []) as Row[]).map((d) => ({ id: String(d['id']), name: String(d['name']), gunStartedAt: (d['gun_started_at'] as string | null) ?? null, splitKm: splitPointsOf(d['split_points']) })),
    marks: [...((fm ?? []) as Row[]).slice(0, 60), ...((sm ?? []) as Row[]).slice(0, 120)].map(mark),
  };
}

const elsewhere = () => new ActionError(403, 'That is not part of the event this link is for.');

/** Every id a link holder sends is checked against the link's event before it is used. */
async function inEvent(svc: SupabaseClient, table: string, id: unknown, column: string, eventId: string): Promise<Row> {
  const { data } = await svc.from(table).select('*').eq('id', String(id ?? '')).maybeSingle();
  const row = data as Row | null;
  if (!row || String(row[column]) !== eventId) throw elsewhere();
  return row;
}

export async function scoreWrite(svc: SupabaseClient, raw: unknown, deps: { now?: Date } = {}) {
  const { token, device, action, input } = scoreWriteSchema.parse(raw);
  const now = deps.now ?? new Date();
  const l = await linkFor(svc, token, now);
  sameDevice(l, device);
  const eventId = String(l['event_id']);
  const kind = l['event_kind'] as Kind;
  const needs: Record<typeof action, Kind> = { finish: 'race', resolve: 'race', void_finish: 'race', split: 'race', void_split: 'race', golf: 'golf', match: 'matches', places: 'activity' };
  if (needs[action] !== kind) throw elsewhere();

  let actAs = String(l['created_by']);
  if (kind !== 'activity') {
    const { data } = await svc.from('competitions').select('*').eq('id', eventId).maybeSingle();
    const comp = data as Row | null;
    if (!comp) throw elsewhere();
    if (comp['status'] === 'cancelled') throw new ActionError(409, 'This event was cancelled.');
    actAs = String(comp['organiser_id']);
  }

  let result: unknown;
  let what: string;
  if (action === 'finish' || action === 'split') {
    await inEvent(svc, 'race_distances', input['distanceId'], 'competition_id', eventId);
    result = action === 'finish' ? await finishMark(svc, actAs, input, deps) : await splitMark(svc, actAs, input, deps);
    what = action === 'finish' ? `Finish: bib ${String(input['bib'] ?? 'not given')}` : `${String(input['km'])} km: bib ${String(input['bib'])}`;
  } else if (action === 'resolve' || action === 'void_finish' || action === 'void_split') {
    const mark = await inEvent(svc, action === 'void_split' ? 'race_split_marks' : 'race_finish_marks', input['markId'], 'id', String(input['markId'] ?? ''));
    await inEvent(svc, 'race_distances', mark['distance_id'], 'competition_id', eventId);
    result = action === 'resolve' ? await resolveMark(svc, actAs, input) : action === 'void_finish' ? await voidMark(svc, actAs, input) : await voidSplit(svc, actAs, input);
    what = action === 'resolve' ? `Added bib ${String(input['bib'])} to a finish` : `Undid a ${action === 'void_split' ? 'timing point' : 'finish'} entry (bib ${String(mark['bib'] ?? 'none')})`;
  } else if (action === 'golf') {
    result = await saveGolfScores(svc, actAs, { competitionId: eventId, scores: input['scores'] }, deps);
    what = `Golf scores: ${Array.isArray(input['scores']) ? input['scores'].length : 0} holes`;
  } else if (action === 'match') {
    const { data: pool } = await svc.from('pool_matches').select('*').eq('id', String(input['matchId'] ?? '')).maybeSingle();
    const match = (pool as Row | null) ?? (await inEvent(svc, 'fixtures', input['matchId'], 'competition_id', eventId));
    if (String(match['competition_id']) !== eventId) throw elsewhere();
    if (match['status'] === 'finished') throw new ActionError(409, 'This result is already in. The organiser can correct it.');
    const a = Number(input['a']);
    const b = Number(input['b']);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a > 999 || b > 999) throw new ActionError(400, 'Give both scores.');
    if (pool) result = await recordFrames(svc, actAs, String(match['id']), { a, b, source: 'manual' });
    else {
      const winner = input['winner'] === 'a' ? String(match['home_team_id']) : input['winner'] === 'b' ? String(match['away_team_id']) : null;
      result = await recordFixture(svc, actAs, String(match['id']), { home: a, away: b, winner, source: 'manual' });
    }
    what = `Result ${a}-${b}`;
  } else {
    const e = await inEvent(svc, 'activity_events', input['eventId'], 'season_id', eventId);
    const { data: done } = await svc.from('activity_event_places').select('id').eq('event_id', String(e['id']));
    if (((done ?? []) as unknown[]).length) throw new ActionError(409, 'The places for this event are already in. The organiser can change them.');
    result = await recordPlaces(svc, actAs, input);
    what = `Places for ${String(e['name'])}`;
  }
  await svc.from('score_links').update({ last_used_at: now.toISOString() }).eq('id', String(l['id']));
  await svc.from('score_link_log').insert({ id: crypto.randomUUID(), link_id: String(l['id']), at: now.toISOString(), what });
  return result;
}
