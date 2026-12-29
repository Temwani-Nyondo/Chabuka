import { sportBackdrop } from './sportArt';
import type { RaceDiscipline, RaceSettings, ResultStatus, RoutePoi, RoutePoint } from '@chabuka/shared';
import { API_BASE, runAction } from './api';
import { loadGoogleMaps } from './googleMaps';
import { saveFile } from './saveFile';
import { myCountry } from './place';

// Race events: reads for the race page, the organiser, the finish line and My races, plus the browser-side
// "follow roads" lookup for the route planner (Google Directions with the browser key; straight lines if unavailable).

export interface RaceDistance {
  id: string;
  competition_id: string;
  name: string;
  distance_km: number;
  laps: number;
  starts_at: string;
  cutoff_minutes: number | null;
  min_age: number | null;
  field_limit: number;
  price: number;
  currency: string;
  bib_from: number;
  bib_to: number;
  gun_started_at: string | null;
  results_published: boolean;
  entered: number;
  held: number;
}

export interface RaceRoute {
  distance_id: string;
  points: RoutePoint[];
  source: string;
  distance_m: number;
  climb_m: number;
  pois: RoutePoi[];
}

export interface RaceEntry {
  id: string;
  distance_id: string;
  user_id: string;
  runner_name: string;
  gender: 'female' | 'male';
  /** Older entries only; new ones confirm the age limit instead. */
  birth_date?: string | null;
  age_confirmed_at?: string | null;
  age_group: string | null;
  club: string | null;
  wave: string | null;
  tshirt: string | null;
  status: 'pending_payment' | 'confirmed' | 'cancelled' | 'refunded';
  bib: number | null;
  paid_ref: string | null;
  self_started_at?: string | null;
  checked_in_at: string | null;
  result?: { gun_seconds: number | null; chip_seconds: number | null; status: ResultStatus; overall_pos: number | null } | null;
  private?: { phone: string; emergency_name: string; emergency_phone: string; medical_note: string | null } | null;
}

export interface RaceView {
  /** Run or ride (cycling): decides the wording, pace or speed. */
  discipline?: RaceDiscipline;
  sportName?: string | null;
  race: {
    id: string;
    name: string;
    visibility?: string | null;
    organiser_id: string;
    organiser_name: string | null;
    status: string;
    /** The clock the race runs on. */
    time_zone?: string | null;
    country_code?: string | null;
    category: string;
    starts_on: string;
    area: string | null;
    location: string | null;
    description: string | null;
    banner_url: string | null;
    host_name: string | null;
    host_logo_url: string | null;
    host_contact: string | null;
    host_website: string | null;
    cause_name: string | null;
    cause_description: string | null;
    cause_url: string | null;
    fundraising_note: string | null;
    registration_closes_at: string | null;
    registration_questions: { label: string; required: boolean }[] | null;
    waitapp_checkout_url: string | null;
    sport_id: string;
    circle_id?: string | null;
  };
  settings: RaceSettings;
  isOrganiser: boolean;
  roles: string[];
  distances: RaceDistance[];
  routes: RaceRoute[];
  sponsors: { id: string; name: string; logo_url: string | null; url: string | null; tier: string }[];
  startList: { bib: number | null; name: string; club: string | null; distanceId: string; wave: string | null }[];
  mine: (RaceEntry & { result: { gun_seconds: number | string | null; chip_seconds: number | string | null; status: ResultStatus; overall_pos: number | null } | null })[];
}

export interface ResultRow {
  entryId: string;
  distanceId: string;
  bib: number | null;
  name: string;
  club: string | null;
  gender: 'female' | 'male' | null;
  ageGroup: string | null;
  gunSeconds: number | null;
  chipSeconds: number | null;
  status: ResultStatus;
  overall: number | null;
  genderPos: number | null;
  agePos: number | null;
  mine: boolean;
}

export interface LineState {
  splitPoints: number[];
  splits: { id: string; km: number; bib: number; runner: string | null; time: string | null }[];
  race: { id: string; name: string };
  distance: { id: string; name: string; gunStartedAt: string | null; km: number };
  otherDistances: { id: string; name: string; gunStartedAt: string | null }[];
  finished: number;
  starters: number;
  marks: { id: string; bib: number | null; position: number | null; runner: string | null; wrongDistance: boolean; repeated?: boolean; time: string | null; recordedAt: string }[];
}

export interface MyRace {
  entryId: string;
  race: { id: string; name: string; starts_on: string; area: string | null; banner_url: string | null; status?: string } | null;
  distance: { id: string; name: string; km: number; startsAt: string } | null;
  runner: string;
  bib: number | null;
  wave: string | null;
  status: string;
  result: { seconds: number | null; status: ResultStatus; overall: number | null; genderPos: number | null; agePos: number | null } | null;
}

async function get<T>(path: string, token: string, fallback: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { headers: { authorization: `Bearer ${token}` } });
  } catch {
    throw new Error('Could not reach the Chabuka server.');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error((data as { error?: string } | null)?.error ?? fallback);
  return data as T;
}

export const fetchRace = (token: string, id: string) => get<RaceView>(`/api/races/${id}`, token, 'Could not load the race.');
export const fetchRaceEntries = (token: string, id: string) => get<{ entries: RaceEntry[] }>(`/api/races/${id}/entries`, token, 'Could not load entries.').then((r) => r.entries);
export const fetchRaceResults = (token: string, id: string) =>
  get<{ discipline?: RaceDiscipline; distances: { id: string; name: string; km: number; published: boolean }[]; results: ResultRow[] }>(`/api/races/${id}/results`, token, 'Could not load results.');
export const fetchLine = (token: string, distanceId: string) => get<LineState>(`/api/race-distances/${distanceId}/line`, token, 'Could not open the finish line.');
export const fetchMyRaces = (token: string) => get<{ races: MyRace[] }>('/api/my/races', token, 'Could not load your races.').then((r) => r.races);

/**
 * Follow roads for part of a course, through the API (it holds the Google key and the daily caps). 'tap' joins taps,
 * 'stroke' traces a line drawn on the map. Null points means keep the line as drawn; `message` says why.
 */
export async function snapToRoads(
  token: string,
  competitionId: string,
  mode: 'tap' | 'stroke',
  points: RoutePoint[],
): Promise<{ points: RoutePoint[] | null; message: string | null }> {
  if (points.length < 2) return { points, message: null };
  try {
    return await runAction<{ points: RoutePoint[] | null; message: string | null }>('snap_route', { competitionId, mode, points }, token);
  } catch {
    return { points: null, message: 'Following roads is not available right now, so the line is kept as drawn.' };
  }
}

/** Where a race's area is ("Avondale" -> a point in Lusaka), via the Maps key's geocoding. Null if unknown. */
export async function geocodeArea(area: string): Promise<{ lat: number; lng: number } | null> {
  const g = await loadGoogleMaps();
  if (!g?.maps?.Geocoder || !area.trim()) return null;
  return new Promise((resolve) => {
    new g.maps.Geocoder().geocode({ address: area, ...(myCountry().zones.length ? { componentRestrictions: { country: myCountry().code } } : {}) }, (res, status) => {
      const loc = status === 'OK' ? res?.[0]?.geometry?.location : null;
      resolve(loc ? { lat: Math.round(loc.lat() * 1e6) / 1e6, lng: Math.round(loc.lng() * 1e6) / 1e6 } : null);
    });
  });
}

/** What a race shows when the organiser hasn't uploaded a banner: no court for running or riding, so the bib. */
export function raceBannerFallback(view: Pick<RaceView, 'discipline' | 'sportName'>): string {
  return sportBackdrop(view.discipline === 'ride' ? 'cycling' : (view.sportName ?? 'running'), null, false, true);
}

/** Saves a text file (GPX route, CSV): to Downloads in the app, a browser download on the web. Failures show in the saved bar. */
export function downloadText(filename: string, text: string, type = 'application/gpx+xml'): void {
  saveFile(filename, text, type).catch(() => undefined);
}
