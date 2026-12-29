// The organiser's side of Chabuka TV, and the timing points volunteers record along a race course.
import type { SupabaseClient } from '@supabase/supabase-js';
import { broadcastSchema, saveBroadcastSchema, splitMarkSchema, voidSplitSchema } from '@chabuka/shared';
import { ActionError } from './actions.js';
import { manageActivity } from './activities.js';
import { loadCompetitionV2, requireOrganiser } from './competitions.js';

type Row = Record<string, unknown>;
export interface Sponsor {
  id: string;
  name: string;
  logo_url: string | null;
  tier: string;
}

export const broadcastOf = (raw: unknown) => {
  const parsed = broadcastSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : broadcastSchema.parse({});
};

export const splitPointsOf = (raw: unknown): number[] => (Array.isArray(raw) ? raw.map(Number).filter((n) => n > 0).sort((a, b) => a - b) : []);

const TIERS = ['title', 'gold', 'partner', 'supporter'];
export async function sponsorsOf(svc: SupabaseClient, competitionId: string): Promise<Sponsor[]> {
  const { data } = await svc.from('competition_sponsors').select('*').eq('competition_id', competitionId).order('sort');
  return ((data ?? []) as Row[])
    .map((s) => ({ id: String(s['id']), name: String(s['name']), logo_url: (s['logo_url'] as string | null) ?? null, tier: String(s['tier']) }))
    .sort((a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier));
}

async function organised(svc: SupabaseClient, userId: string, competitionId: string) {
  const c = await loadCompetitionV2(svc, competitionId);
  await requireOrganiser(svc, c, userId);
  const { data } = await svc.from('competitions').select('*').eq('id', competitionId).maybeSingle();
  return data as Row;
}

export async function getBroadcastSetup(svc: SupabaseClient, userId: string, competitionId: string) {
  const { data: any } = await svc.from('competitions').select('id').eq('id', competitionId).maybeSingle();
  if (!any) {
    const a = (await manageActivity(svc, competitionId, userId)) as unknown as Row;
    const broadcast = broadcastOf(a['broadcast']);
    return { competitionId, name: String(a['name']), kind: 'activity', isPrivate: false, isPublic: !!a['is_public'], streamUrl: null, tvLive: null, broadcast, sponsors: broadcast.sponsors, distances: [] };
  }
  const c = await organised(svc, userId, competitionId);
  const kind = String(c['kind']);
  const settings = (kind === 'race' ? c['race_settings'] : kind === 'golf_day' ? c['golf_settings'] : null) as { tvLive?: boolean } | null;
  const { data: ds } = kind === 'race' ? await svc.from('race_distances').select('*').eq('competition_id', competitionId).order('sort') : { data: [] };
  return {
    competitionId,
    name: String(c['name']),
    kind,
    isPrivate: c['visibility'] === 'private',
    isPublic: null,
    streamUrl: (c['stream_url'] as string | null) ?? null,
    tvLive: kind === 'race' || kind === 'golf_day' ? settings?.tvLive !== false : null,
    broadcast: broadcastOf(c['broadcast']),
    sponsors: await sponsorsOf(svc, competitionId),
    distances: ((ds ?? []) as Row[]).map((d) => ({ id: String(d['id']), name: String(d['name']), km: Number(d['distance_km']), splitKm: splitPointsOf(d['split_points']) })),
  };
}

/** One save for the whole page. Everything is checked before anything is written, so a refusal changes nothing. */
export async function saveBroadcast(svc: SupabaseClient, userId: string, raw: unknown) {
  // A bad video link or web address fails here, before a single write.
  const input = saveBroadcastSchema.parse(raw);
  const { data: any } = await svc.from('competitions').select('id').eq('id', input.competitionId).maybeSingle();
  if (!any) {
    await manageActivity(svc, input.competitionId, userId);
    const { error } = await svc.from('seasons').update({ broadcast: input.broadcast, ...(input.isPublic === undefined ? {} : { is_public: input.isPublic }) }).eq('id', input.competitionId);
    if (error) throw new ActionError(500, 'Could not save the broadcast.');
    return { state: 'saved' };
  }
  const c = await organised(svc, userId, input.competitionId);
  const points: { id: string; km: number[] }[] = [];
  for (const p of input.splitPoints) {
    const { distance, race } = await distanceAndRace(svc, p.distanceId);
    if (race['id'] !== input.competitionId) throw new ActionError(403, 'That distance belongs to another race.');
    const km = [...new Set(p.km)].sort((a, b) => a - b);
    if (km.some((k) => k >= Number(distance['distance_km']))) throw new ActionError(400, `Timing points must come before the finish of the ${String(distance['name'])}.`);
    points.push({ id: p.distanceId, km });
  }
  const row: Row = { broadcast: input.broadcast, ...(input.streamUrl === undefined ? {} : { stream_url: input.streamUrl }) };
  const column = c['kind'] === 'race' ? 'race_settings' : c['kind'] === 'golf_day' ? 'golf_settings' : null;
  if (column && input.tvLive !== undefined) row[column] = { ...((c[column] as object | null) ?? {}), tvLive: input.tvLive };
  const { error } = await svc.from('competitions').update(row).eq('id', input.competitionId);
  if (error) throw new ActionError(500, 'Could not save the broadcast.');
  for (const p of points) {
    const { error: failed } = await svc.from('race_distances').update({ split_points: p.km }).eq('id', p.id);
    if (failed) throw new ActionError(500, 'The broadcast was saved but the timing points were not. Save again.');
  }
  return { state: 'saved' };
}

async function distanceAndRace(svc: SupabaseClient, distanceId: string) {
  const { data } = await svc.from('race_distances').select('*').eq('id', distanceId).maybeSingle();
  const distance = data as Row | null;
  if (!distance) throw new ActionError(404, 'Distance not found.');
  const { data: c } = await svc.from('competitions').select('*').eq('id', String(distance['competition_id'])).maybeSingle();
  const race = c as Row | null;
  if (!race) throw new ActionError(404, 'Race not found.');
  return { distance, race };
}

async function requireLineCrew(svc: SupabaseClient, race: Row, userId: string) {
  if (race['organiser_id'] === userId) return;
  const { data } = await svc.from('race_officials').select('role').eq('competition_id', String(race['id'])).eq('user_id', userId);
  if (((data ?? []) as { role: string }[]).some((r) => r.role === 'finish')) return;
  throw new ActionError(403, 'Only finish-line officials can record timing points.');
}

/** A volunteer at a timing point records a bib going past. Idempotent per clientId, so a phone can resend. */
export async function splitMark(svc: SupabaseClient, userId: string, raw: unknown, deps: { now?: Date } = {}) {
  const input = splitMarkSchema.parse(raw);
  const now = deps.now ?? new Date();
  const { distance, race } = await distanceAndRace(svc, input.distanceId);
  await requireLineCrew(svc, race, userId);
  if (race['status'] === 'cancelled') throw new ActionError(409, 'This race was cancelled.');
  const gun = distance['gun_started_at'] as string | null;
  if (!gun) throw new ActionError(409, `Start the clock for the ${String(distance['name'])} first.`);
  if (!splitPointsOf(distance['split_points']).includes(input.km)) throw new ActionError(409, 'That timing point is no longer set up for this distance.');
  const { data: dup } = await svc.from('race_split_marks').select('id').eq('distance_id', input.distanceId).eq('client_id', input.clientId).maybeSingle();
  if (dup) return { state: 'duplicate', markId: String((dup as Row)['id']) };
  // The phone's time counts when it is after the gun and not in the future (a mark queued offline is minutes old).
  const device = new Date(input.deviceAt).getTime();
  const at = device >= new Date(gun).getTime() && device <= now.getTime() ? new Date(device).toISOString() : now.toISOString();
  const { data: es } = await svc.from('race_entries').select('*').eq('distance_id', input.distanceId).eq('status', 'confirmed').eq('bib', input.bib);
  const runner = ((es ?? []) as Row[])[0];
  const { data: before } = await svc.from('race_split_marks').select('id').eq('distance_id', input.distanceId).eq('km', input.km).eq('bib', input.bib).eq('voided', false);
  const { data: mark, error } = await svc
    .from('race_split_marks')
    .insert({ distance_id: input.distanceId, km: input.km, bib: input.bib, recorded_at: at, recorded_by: userId, client_id: input.clientId, voided: false })
    .select('id')
    .single();
  if (error) throw new ActionError(500, 'Could not record the runner.');
  const warning = !runner ? `No confirmed runner in this distance has bib ${input.bib}.` : ((before ?? []) as unknown[]).length ? `Bib ${input.bib} was already recorded here.` : null;
  return { state: 'recorded', markId: String((mark as Row)['id']), runner: (runner?.['runner_name'] as string | undefined) ?? null, warning };
}

export async function voidSplit(svc: SupabaseClient, userId: string, raw: unknown) {
  const { markId } = voidSplitSchema.parse(raw);
  const { data } = await svc.from('race_split_marks').select('*').eq('id', markId).maybeSingle();
  const mark = data as Row | null;
  if (!mark) throw new ActionError(404, 'Mark not found.');
  const { race } = await distanceAndRace(svc, String(mark['distance_id']));
  await requireLineCrew(svc, race, userId);
  await svc.from('race_split_marks').update({ voided: true }).eq('id', markId);
  return { state: 'voided' };
}
