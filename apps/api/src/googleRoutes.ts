import type { SupabaseClient } from '@supabase/supabase-js';
import { chunkPath, haversine, type RoutePoint } from '@chabuka/shared';

// Road-following for the course planner. The browser never calls Google for this: it asks the API, which uses a
// server key (GOOGLE_ROUTING_KEY, allowed only the Routes and Roads APIs) and counts every request in
// route_snap_usage so it can be capped. Two services, each for what it does best:
//   - Roads API "snap to roads" traces a drawn line (dense points) onto the roads it follows, 100 points a request.
//   - Routes API "compute routes" joins taps that may be far apart, 12 points a request (10 stops in between keeps it
//     in the cheaper tier). Walking directions for runs and rides alike: they ignore one-way streets, which suits
//     closed-road events.
// Google's own daily quotas on the project sit just above the app-wide caps here, as a hard backstop.

export const SNAP_CAPS = { perRace: 150, perUser: 300, routesPerDay: 280, roadsPerDay: 140 } as const;
const ROUTES_CHUNK = 12;
const ROADS_CHUNK = 100;
/** A snapped stroke whose consecutive points jump further than this has gone wrong (a skipped stretch). */
const MAX_JUMP_M = 1500;

type Fetch = typeof fetch;

export function routingKey(): string {
  return (process.env['GOOGLE_ROUTING_KEY'] ?? '').trim();
}

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Google's encoded polyline format to [lat, lng] points. */
export function decodePolyline(encoded: string): RoutePoint[] {
  const out: RoutePoint[] = [];
  let i = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let b: number;
    do {
      b = encoded.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < encoded.length) {
    lat += next();
    lng += next();
    out.push([r6(lat / 1e5), r6(lng / 1e5)]);
  }
  return out;
}

function join(into: RoutePoint[], part: RoutePoint[]) {
  for (const p of part) {
    const last = into[into.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) into.push(p);
  }
}

const latLng = (p: RoutePoint) => ({ location: { latLng: { latitude: p[0], longitude: p[1] } } });

/** One Routes API request: up to 12 points, returns the road path or null. */
async function routeChunk(points: RoutePoint[], key: string, f: Fetch): Promise<RoutePoint[] | null> {
  const res = await f('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.polyline.encodedPolyline' },
    body: JSON.stringify({
      origin: latLng(points[0]!),
      destination: latLng(points[points.length - 1]!),
      intermediates: points.slice(1, -1).map(latLng),
      travelMode: 'WALK',
      polylineQuality: 'HIGH_QUALITY',
    }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { routes?: { polyline?: { encodedPolyline?: string } }[] };
  const enc = data.routes?.[0]?.polyline?.encodedPolyline;
  return enc ? decodePolyline(enc) : null;
}

/** One Roads API request: up to 100 points, returns the snapped path or null when it looks wrong. */
async function roadsChunk(points: RoutePoint[], key: string, f: Fetch): Promise<RoutePoint[] | null> {
  const path = points.map((p) => `${p[0]},${p[1]}`).join('|');
  const res = await f(`https://roads.googleapis.com/v1/snapToRoads?interpolate=true&path=${encodeURIComponent(path)}&key=${encodeURIComponent(key)}`);
  if (!res.ok) return null;
  const data = (await res.json()) as { snappedPoints?: { location: { latitude: number; longitude: number }; originalIndex?: number }[] };
  const snapped = data.snappedPoints ?? [];
  const matched = new Set(snapped.filter((s) => s.originalIndex != null).map((s) => s.originalIndex)).size;
  if (snapped.length < 2 || matched < points.length * 0.6) return null;
  const out: RoutePoint[] = snapped.map((s) => [r6(s.location.latitude), r6(s.location.longitude)]);
  for (let i = 1; i < out.length; i += 1) if (haversine(out[i - 1]!, out[i]!) > MAX_JUMP_M) return null;
  return out;
}

export interface SnapPlan {
  routes: number;
  roads: number;
}

/** How many Google requests a snap will take, before fallbacks. */
export function planSnap(mode: 'tap' | 'stroke', count: number): SnapPlan {
  const n = (size: number) => (count <= size ? 1 : Math.ceil((count - 1) / (size - 1)));
  return mode === 'tap' ? { routes: n(ROUTES_CHUNK), roads: 0 } : { routes: 0, roads: n(ROADS_CHUNK) };
}

/**
 * Follow the roads. 'tap' routes between points; 'stroke' snaps a drawn line, re-routing any stretch the snap gets
 * wrong. `used` counts the requests actually made. Null points when Google is unavailable.
 */
export async function followRoads(
  mode: 'tap' | 'stroke',
  points: RoutePoint[],
  deps: { fetch?: Fetch; key?: string } = {},
): Promise<{ points: RoutePoint[] | null; used: SnapPlan }> {
  const key = deps.key ?? routingKey();
  const f = deps.fetch ?? fetch;
  const used: SnapPlan = { routes: 0, roads: 0 };
  if (!key || points.length < 2) return { points: null, used };
  const out: RoutePoint[] = [];
  try {
    if (mode === 'tap') {
      for (const part of chunkPath(points, ROUTES_CHUNK)) {
        used.routes += 1;
        const r = await routeChunk(part, key, f);
        if (!r) return { points: null, used };
        join(out, r);
      }
    } else {
      for (const part of chunkPath(points, ROADS_CHUNK)) {
        used.roads += 1;
        let r = await roadsChunk(part, key, f);
        if (!r) {
          // The snap skipped or jumped: route through the same line instead, 12 points at a time.
          const sub: RoutePoint[] = [];
          for (const p of chunkPath(part, ROUTES_CHUNK)) {
            used.routes += 1;
            const rr = await routeChunk(p, key, f);
            if (!rr) return { points: null, used };
            join(sub, rr);
          }
          r = sub;
        }
        join(out, r);
      }
    }
  } catch {
    return { points: null, used };
  }
  return { points: out.length >= 2 ? out : null, used };
}

// --- Caps -------------------------------------------------------------------------------------

interface UsageRow {
  race_id: string;
  user_id: string;
  routes_calls: number;
  roads_calls: number;
}

/** Null when the plan fits today's caps, else the reason it doesn't. */
export async function checkSnapCaps(svc: SupabaseClient, day: string, raceId: string, userId: string, plan: SnapPlan): Promise<string | null> {
  const { data } = await svc.from('route_snap_usage').select('race_id,user_id,routes_calls,roads_calls').eq('day', day);
  const rows = (data ?? []) as UsageRow[];
  const sum = (list: UsageRow[]) => list.reduce((n, r) => n + r.routes_calls + r.roads_calls, 0);
  const want = plan.routes + plan.roads;
  if (sum(rows.filter((r) => r.race_id === raceId)) + want > SNAP_CAPS.perRace) return 'race';
  if (sum(rows.filter((r) => r.user_id === userId)) + want > SNAP_CAPS.perUser) return 'user';
  if (rows.reduce((n, r) => n + r.routes_calls, 0) + plan.routes > SNAP_CAPS.routesPerDay) return 'app';
  if (rows.reduce((n, r) => n + r.roads_calls, 0) + plan.roads > SNAP_CAPS.roadsPerDay) return 'app';
  return null;
}

export async function recordSnapUse(svc: SupabaseClient, day: string, raceId: string, userId: string, used: SnapPlan) {
  if (!used.routes && !used.roads) return;
  const { data } = await svc.from('route_snap_usage').select('routes_calls,roads_calls').eq('day', day).eq('race_id', raceId).eq('user_id', userId).maybeSingle();
  const cur = (data as { routes_calls: number; roads_calls: number } | null) ?? { routes_calls: 0, roads_calls: 0 };
  await svc.from('route_snap_usage').upsert({
    day,
    race_id: raceId,
    user_id: userId,
    routes_calls: cur.routes_calls + used.routes,
    roads_calls: cur.roads_calls + used.roads,
  });
}
