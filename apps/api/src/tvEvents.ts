// What the venue TV shows for events that are not head to head: races (run, walk, ride), golf days and school
// athletics days. Public, like the rest of the TV, so names are shortened for children.
import type { SupabaseClient } from '@supabase/supabase-js';
import { golfLeaderboard, golfDaySettingsSchema, playingHandicap, raceSettingsSchema } from '@chabuka/shared';
import type { HoleScores, RoutePoi, RoutePoint } from '@chabuka/shared';
import { ActionError } from './actions.js';
import { publicActivity } from './activities.js';
import { getCourse } from './golf.js';
import { splitPointsOf } from './broadcast.js';
import { maskedEntryNames, shortName } from './roster.js';

export interface TvFinisher {
  bib: number | null;
  name: string;
  club: string | null;
  gender: string | null;
  seconds: number;
}

export interface TvCheckpoint {
  km: number;
  /** Everyone timed here, first through first. sectionSeconds is the time since the point before. */
  runners: { bib: number; name: string; seconds: number; sectionKm: number; sectionSeconds: number | null }[];
}

export interface TvRace {
  type: 'race';
  /** Times are showing that the organiser has not made official yet. */
  provisional: boolean;
  distances: {
    id: string;
    name: string;
    km: number;
    gunStartedAt: string | null;
    startsAt: string;
    starters: number;
    finished: number;
    published: boolean;
    finishers: TvFinisher[];
    course: { points: RoutePoint[]; pois: RoutePoi[]; metres: number; climb: number | null; laps: number } | null;
    checkpoints: TvCheckpoint[];
    /** Runners who said they have started, and have no finish yet. No location is known. */
    onCourse: { bib: number | null; name: string; club: string | null; startedAt: string }[];
  }[];
}

export interface TvGolf {
  type: 'golf';
  provisional: boolean;
  scoring: 'stroke' | 'stableford';
  holes: number;
  rows: { id: string; position: string; name: string; thru: number; toPar: number | null; points: number; net: number | null }[];
  side: { contest: string; hole: number; winner: string | null; note: string | null }[];
}

export interface TvActivity {
  type: 'activity';
  host: string;
  table: { name: string; colour: string | null; points: number }[];
  /** Lane or bib numbers only: a school never puts a pupil's name on a screen. */
  events: { id: string; name: string; places: { place: number; name: string; bib: number | string | null }[] }[];
}

export type TvBoard = TvRace | TvGolf | TvActivity;

type Row = Record<string, unknown>;
const num = (v: unknown) => (v == null ? null : Number(v));

export async function raceBoard(svc: SupabaseClient, race: { id: string; race_settings?: unknown }, now = new Date()): Promise<TvRace> {
  const settings = raceSettingsSchema.parse(race.race_settings ?? {});
  const [{ data: ds }, { data: es }] = await Promise.all([
    svc.from('race_distances').select('*').eq('competition_id', race.id).order('sort'),
    svc.from('race_entries').select('*').eq('competition_id', race.id).eq('status', 'confirmed'),
  ]);
  const distances = (ds ?? []) as Row[];
  const entries = (es ?? []) as (Row & { id: string; user_id: string | null; runner_name: string })[];
  // A band that can hold a child shortens the name too: a parent may have typed the child in under their own account.
  const young = new Set(settings.ageBands.filter((b) => b.min < 18).map((b) => b.label));
  const masked = await maskedEntryNames(svc, entries, 'runner_name', null);
  const shown = new Map(masked.map((e) => [e.id, young.has(String(e['age_group'] ?? '')) ? shortName(e.runner_name) : e.runner_name]));
  const { data: rs } = distances.length ? await svc.from('race_results').select('*').in('distance_id', distances.map((d) => String(d['id']))) : { data: [] };
  const results = new Map(((rs ?? []) as Row[]).map((r) => [String(r['entry_id']), r]));
  const ids = distances.map((d) => String(d['id']));
  const [{ data: routes }, { data: marks }] = ids.length
    ? await Promise.all([
        svc.from('race_routes').select('*').in('distance_id', ids),
        svc.from('race_split_marks').select('*').in('distance_id', ids).eq('voided', false),
      ])
    : [{ data: [] }, { data: [] }];
  let provisional = false;
  const out = distances.map((d) => {
    const mine = entries.filter((e) => e['distance_id'] === d['id']);
    const published = !!d['results_published'];
    const done = mine.flatMap((e) => {
      const r = results.get(e.id);
      const seconds = r && r['status'] === 'finished' ? (num(r['chip_seconds']) ?? num(r['gun_seconds'])) : null;
      return seconds == null ? [] : [{ bib: num(e['bib']), name: shown.get(e.id)!, club: (e['club'] as string | null) ?? null, gender: (e['gender'] as string | null) ?? null, seconds }];
    });
    done.sort((a, b) => a.seconds - b.seconds);
    const open = published || settings.tvLive;
    if (!published && settings.tvLive && done.length) provisional = true;
    const cutoff = (num(d['cutoff_minutes']) ?? 24 * 60) * 60_000;
    const route = ((routes ?? []) as Row[]).find((r) => r['distance_id'] === d['id']);
    const line = (route?.['points'] as RoutePoint[] | undefined) ?? [];
    const gun = d['gun_started_at'] ? new Date(String(d['gun_started_at'])).getTime() : null;
    // The first time each bib was seen at each point; a second tap does not move it.
    const passed = new Map<string, number>();
    for (const m of (marks ?? []) as Row[]) {
      if (m['distance_id'] !== d['id'] || gun == null || !open) continue;
      const key = `${Number(m['km'])}:${Number(m['bib'])}`;
      const secs = Math.max(0, (new Date(String(m['recorded_at'])).getTime() - gun) / 1000);
      passed.set(key, Math.min(secs, passed.get(key) ?? secs));
    }
    const points = splitPointsOf(d['split_points']);
    const checkpoints = points.flatMap((km, i) => {
      const before = i ? points[i - 1]! : 0;
      const runners = mine.flatMap((e) => {
        const bib = num(e['bib']);
        const secs = bib == null ? undefined : passed.get(`${km}:${bib}`);
        if (bib == null || secs === undefined) return [];
        const prev = i ? passed.get(`${before}:${bib}`) : 0;
        return [{ bib, name: shown.get(e.id)!, seconds: secs, sectionKm: Math.round((km - before) * 1000) / 1000, sectionSeconds: prev === undefined || prev > secs ? null : secs - prev }];
      });
      return runners.length ? [{ km, runners: runners.sort((a, b) => a.seconds - b.seconds) }] : [];
    });
    return {
      id: String(d['id']),
      name: String(d['name']),
      km: Number(d['distance_km']),
      gunStartedAt: (d['gun_started_at'] as string | null) ?? null,
      startsAt: String(d['starts_at']),
      starters: mine.length,
      finished: done.length,
      published,
      finishers: open ? done : [],
      course: line.length >= 2 ? { points: line, pois: (route!['pois'] as RoutePoi[] | null) ?? [], metres: Number(route!['distance_m']), climb: num(route!['climb_m']), laps: Number(d['laps']) || 1 } : null,
      checkpoints,
      onCourse: mine.flatMap((e) => {
        const at = (e['self_started_at'] as string | null | undefined) ?? null;
        if (!at || results.has(e.id) || now.getTime() - new Date(at).getTime() > cutoff) return [];
        return [{ bib: num(e['bib']), name: shown.get(e.id)!, club: (e['club'] as string | null) ?? null, startedAt: at }];
      }),
    };
  });
  return { type: 'race', provisional, distances: out };
}

export async function golfBoard(svc: SupabaseClient, golf: { id: string; golf_settings?: unknown; golf_results_published_at?: string | null }): Promise<TvGolf> {
  const parsed = golfDaySettingsSchema.safeParse(golf.golf_settings);
  if (!parsed.success) throw new ActionError(404, 'Event not found.');
  const s = parsed.data;
  const course = await getCourse(svc, s.courseId);
  const { data: es } = await svc.from('golf_entries').select('*').eq('competition_id', golf.id).eq('status', 'confirmed');
  const entries = await maskedEntryNames(svc, (es ?? []) as { id: string; user_id: string | null; player_name: string; handicap_index: number | string }[], 'player_name', null);
  const published = !!golf.golf_results_published_at;
  const open = published || s.tvLive;
  const { data: scoreRows } = open && entries.length ? await svc.from('golf_scores').select('entry_id,hole_no,strokes').in('entry_id', entries.map((e) => e.id)) : { data: [] };
  const scores = new Map<string, HoleScores>();
  for (const r of (scoreRows ?? []) as { entry_id: string; hole_no: number; strokes: number | null }[]) {
    const m = scores.get(r.entry_id) ?? {};
    m[r.hole_no] = r.strokes;
    scores.set(r.entry_id, m);
  }
  const field = entries.map((e) => ({ id: e.id, name: e.player_name, playingHcp: playingHandicap(Number(e.handicap_index), s.allowancePct, course.holes), scores: scores.get(e.id) ?? {} }));
  const board = golfLeaderboard(course.card, field, s.scoring, 'net').filter((r) => r.totals.thru > 0);
  const { data: sides } = open ? await svc.from('golf_side_results').select('type,hole,entry_id,note').eq('competition_id', golf.id) : { data: [] };
  const nameOf = new Map(entries.map((e) => [e.id, e.player_name]));
  return {
    type: 'golf',
    provisional: !published && board.length > 0,
    scoring: s.scoring,
    holes: course.holes,
    rows: board.map((r) => ({ id: r.id, position: r.positionLabel, name: r.name, thru: r.totals.thru, toPar: r.totals.toPar, points: r.totals.points, net: r.totals.net })),
    side: ((sides ?? []) as { type: string; hole: number; entry_id: string | null; note: string | null }[]).map((x) => ({ contest: x.type.replace(/_/g, ' '), hole: x.hole, winner: x.entry_id ? (nameOf.get(x.entry_id) ?? null) : null, note: x.note })),
  };
}

/** A school's activity day, as far as it is public. */
export async function activityBoard(svc: SupabaseClient, seasonId: string): Promise<{ name: string; status: string; board: TvActivity }> {
  const a = await publicActivity(svc, seasonId);
  return {
    name: a.name,
    status: a.status,
    board: {
      type: 'activity',
      host: a.host.name,
      table: a.table.map((r) => ({ name: r.name, colour: r.colour, points: r.points })),
      events: a.events.filter((e) => e.places.length).map((e) => ({ id: e.id, name: e.name, places: [...e.places].sort((x, y) => x.place - y.place).map((p) => ({ place: p.place, name: p.name, bib: p.bib })) })),
    },
  };
}
