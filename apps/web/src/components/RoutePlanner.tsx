import { useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, Marker, Polyline, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import { Download, MapPin, PenLine, Redo2, Repeat, Route, Trash2, Undo2, Upload } from 'lucide-react';
import { DEFAULT_MAP_CENTER, POI_LABELS, climb, haversine, parseRouteFile, poiKm, poiTypesFor, routeLength, thinStroke, toGpx, POI_OFF_COURSE_M } from '@chabuka/shared';
import type { PoiType, RaceDiscipline, RoutePoi, RoutePoint } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { runAction } from '../lib/api';
import { downloadText, snapToRoads } from '../lib/races';
import type { RaceRoute } from '../lib/races';
import ElevationChart from './ElevationChart';
import { FitBounds, KmLayer, POI_COLOURS, PoiLayer } from './RouteMap';
import { Badge, Button, Card, Chip, ErrorNote, cx } from './ui';
import 'leaflet/dist/leaflet.css';

// Route planner for one race distance. Draw the course with a finger or mouse (Draw: the line is traced onto the
// roads it follows), or tap point to point (straight, or following roads when that is on), drag the dots to adjust, or
// upload a GPX file from Strava, Garmin or Komoot. Add water, medical, feed zones and other points; each gets its km
// along the course. Road-following goes through the API, which holds the Google key and a daily cap.

const anchorIcon = L.divIcon({ className: 'route-anchor', iconSize: [14, 14] });

type Mode = 'draw' | PoiType;

/**
 * Everything Undo puts back. The course is a list of segments; anchors[i] is where segment i ends (the dot you can
 * drag). A saved or uploaded course comes in as one locked segment: you can carry on drawing from its end, but not
 * drag inside it.
 */
interface Course {
  segments: RoutePoint[][];
  anchors: RoutePoint[];
  locked: number;
  source: 'drawn' | 'gpx' | 'roads';
  pois: RoutePoi[];
}

const oneLine = (points: RoutePoint[]) => ({ segments: points.length ? [points] : [], anchors: points.length ? [points[points.length - 1]!] : [], locked: points.length ? 1 : 0 });
const repin = (pois: RoutePoi[], points: RoutePoint[]) => pois.map((p) => ({ ...p, km: points.length >= 2 ? poiKm(p.type, p.lat, p.lng, points).km : 0 })).sort((a, b) => a.km - b.km);

function ClickLayer({ onClick, off }: { onClick: (lat: number, lng: number) => void; off: boolean }) {
  useMapEvents({ click: (e) => { if (!off) onClick(Math.round(e.latlng.lat * 1e6) / 1e6, Math.round(e.latlng.lng * 1e6) / 1e6); } });
  return null;
}

/** Moves the map to the race's area when it is found after the map opened (and nothing is drawn yet). */
function Recentre({ centre, empty }: { centre: { lat: number; lng: number } | null | undefined; empty: boolean }) {
  const map = useMap();
  useEffect(() => {
    if (centre && empty) map.setView([centre.lat, centre.lng], map.getZoom());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [centre?.lat, centre?.lng]);
  return null;
}

/**
 * Freehand drawing: while active the map stops panning and a press-and-drag draws a line (shown live). On release the
 * stroke is handed over. Pointer events cover mouse, pen and touch alike.
 */
function DrawLayer({ active, onStroke }: { active: boolean; onStroke: (points: RoutePoint[]) => void }) {
  const map = useMap();
  const [live, setLive] = useState<RoutePoint[]>([]);
  const stroke = useRef<RoutePoint[] | null>(null);
  const done = useRef(onStroke);
  done.current = onStroke;
  useEffect(() => {
    if (!active) return;
    const el = map.getContainer();
    map.dragging.disable();
    map.doubleClickZoom.disable();
    map.touchZoom.disable();
    const prevTouch = el.style.touchAction;
    el.style.touchAction = 'none';
    const at = (e: PointerEvent): RoutePoint => {
      const ll = map.mouseEventToLatLng(e as unknown as MouseEvent);
      return [ll.lat, ll.lng];
    };
    const down = (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest('.leaflet-control')) return;
      stroke.current = [at(e)];
      el.setPointerCapture(e.pointerId);
      setLive(stroke.current);
    };
    const move = (e: PointerEvent) => {
      if (!stroke.current) return;
      stroke.current = [...stroke.current, at(e)];
      setLive(stroke.current);
    };
    const up = () => {
      const pts = stroke.current;
      stroke.current = null;
      setLive([]);
      if (pts && pts.length >= 2) done.current(pts);
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.style.touchAction = prevTouch;
      map.dragging.enable();
      map.doubleClickZoom.enable();
      map.touchZoom.enable();
    };
  }, [active, map]);
  return live.length >= 2 ? <Polyline positions={live.map((p) => [p[0], p[1]] as [number, number])} pathOptions={{ color: '#F5A524', weight: 4, opacity: 0.85 }} /> : null;
}

export default function RoutePlanner({
  raceId,
  discipline,
  distance,
  initial,
  centre,
  onSaved,
}: {
  raceId: string;
  discipline?: RaceDiscipline | null;
  distance: { id: string; name: string; distance_km: number; laps: number };
  initial: RaceRoute | null;
  centre?: { lat: number; lng: number } | null;
  onSaved?: () => void;
}) {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  // The course and what it was before each change, so Undo and Redo move between whole states.
  const [history, setHistory] = useState<{ past: Course[]; now: Course; future: Course[] }>(() => ({
    past: [],
    now: { ...oneLine(initial?.points ?? []), source: (initial?.source as Course['source']) ?? 'drawn', pois: initial?.pois ?? [] },
    future: [],
  }));
  const { segments, anchors, locked, source, pois } = history.now;
  const change = (next: (c: Course) => Course) => setHistory((h) => ({ past: [...h.past.slice(-99), h.now], now: next(h.now), future: [] }));
  const [roads, setRoads] = useState(false);
  const [mode, setMode] = useState<Mode>('draw');
  const [freehand, setFreehand] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fitKey, setFitKey] = useState(0);

  const path = useMemo(() => segments.flat(), [segments]);
  const lapM = useMemo(() => routeLength(path), [path]);
  // Rounded to the metre first, as the API does, so the panel and the saved message agree.
  const totalKm = Math.round(lapM * Math.max(1, distance.laps)) / 1000;
  const target = distance.distance_km;
  const off = target > 0 ? (totalKm - target) / target : 0;
  const climbM = useMemo(() => climb(path) * Math.max(1, distance.laps), [path, distance.laps]);
  const start: [number, number] = path[0]
    ? [path[0][0], path[0][1]]
    : centre
      ? [centre.lat, centre.lng]
      : [DEFAULT_MAP_CENTER.lat, DEFAULT_MAP_CENTER.lng];

  const segmentTo = async (from: RoutePoint | undefined, to: RoutePoint): Promise<RoutePoint[]> => {
    if (!from) return [to];
    if (!roads) return [to];
    const r = await snapToRoads(token, raceId, 'tap', [from, to]);
    if (!r.points) {
      setRoads(false);
      setNotice(r.message ?? 'Following roads is not available right now, so the line is drawn straight.');
      return [to];
    }
    return r.points.slice(1);
  };

  // A drawn stroke: joined to the end of the course so far, traced onto the roads, added as one segment (Undo removes
  // it whole). If road-following is unavailable or used up, the stroke is kept as drawn, lightly thinned.
  const addStroke = async (raw: RoutePoint[]) => {
    setError(null);
    const from = anchors[anchors.length - 1];
    const drawn = thinStroke(from ? [from, ...raw] : raw, 200);
    if (drawn.length < 2) return;
    setBusy(true);
    const r = await snapToRoads(token, raceId, 'stroke', drawn);
    setBusy(false);
    let seg: RoutePoint[];
    if (r.points) {
      seg = r.points;
    } else {
      setNotice(r.message);
      seg = thinStroke(from ? [from, ...raw] : raw, 25);
    }
    if (from) seg = seg.slice(1);
    if (seg.length === 0) return;
    const followed = !!r.points;
    change((c) => ({ ...c, source: followed ? 'roads' : c.source, anchors: [...c.anchors, seg[seg.length - 1]!], segments: [...c.segments, seg] }));
  };

  const addPoint = async (lat: number, lng: number) => {
    setError(null);
    if (mode !== 'draw') {
      const type = mode;
      const on = path.length >= 2 ? poiKm(type, lat, lng, path) : { km: 0, offM: 0 };
      setNotice(on.offM > POI_OFF_COURSE_M ? `That ${POI_LABELS[type].toLowerCase()} pin is ${Math.round(on.offM)} m off the course.` : null);
      change((c) => ({ ...c, pois: [...c.pois, { type, lat, lng, km: on.km }].sort((a, b) => a.km - b.km) }));
      setMode('draw');
      return;
    }
    const p: RoutePoint = [lat, lng];
    setBusy(true);
    const seg = await segmentTo(anchors[anchors.length - 1], p);
    setBusy(false);
    const followed = seg.length > 1;
    change((c) => ({ ...c, source: followed ? 'roads' : c.source, anchors: [...c.anchors, p], segments: [...c.segments, seg] }));
  };

  const moveAnchor = async (i: number, lat: number, lng: number) => {
    if (i < locked) return;
    const next = anchors.slice();
    next[i] = [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6];
    const s = segments.slice();
    setBusy(true);
    s[i] = await segmentTo(next[i - 1], next[i]!);
    if (i + 1 < s.length) s[i + 1] = await segmentTo(next[i], next[i + 1]!);
    setBusy(false);
    change((c) => ({ ...c, anchors: next, segments: s }));
  };

  const undo = () => setHistory((h) => (h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1]!, future: [...h.future, h.now] } : h));
  const redoOne = () => setHistory((h) => (h.future.length ? { past: [...h.past, h.now], now: h.future[h.future.length - 1]!, future: h.future.slice(0, -1) } : h));
  const clear = () => change(() => ({ ...oneLine([]), source: 'drawn', pois: [] }));
  const reverse = () => {
    const rev = path.slice().reverse();
    change((c) => ({ ...c, ...oneLine(rev), pois: repin(c.pois, rev) }));
  };
  const deleteSaved = async () => {
    if (!window.confirm(`Delete the saved course for the ${distance.name}? Runners will no longer see it.`)) return;
    setBusy(true);
    setError(null);
    try {
      await runAction('delete_route', { distanceId: distance.id }, token);
      setHistory({ past: [], now: { ...oneLine([]), source: 'drawn', pois: [] }, future: [] });
      setNotice('Course deleted.');
      onSaved?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete the course.');
    } finally {
      setBusy(false);
    }
  };
  const closeLoop = async () => {
    if (path.length < 2) return;
    const first = path[0]!;
    setBusy(true);
    const seg = await segmentTo(anchors[anchors.length - 1], first);
    setBusy(false);
    change((c) => ({ ...c, segments: [...c.segments, seg], anchors: [...c.anchors, first] }));
  };

  const onGpx = async (file: File) => {
    setError(null);
    try {
      const { points } = parseRouteFile(await file.text());
      change((c) => ({ ...oneLine(points), source: 'gpx', pois: repin(c.pois, points) }));
      setFitKey((k) => k + 1);
      // A recording with a gap or a stray fix shows as one very long straight leg.
      const jump = points.some((p, i) => i > 0 && haversine(points[i - 1]!, p) > 5000);
      setNotice(`Loaded ${points.length} points from ${file.name}.${jump ? ' It has a straight jump of more than 5 km: check the line before saving, and Undo if it is wrong.' : ''}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read that file.');
    }
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await runAction<{ warning: string | null }>('save_route', { distanceId: distance.id, points: path, source, pois }, token);
      setNotice(r.warning ? `Saved. ${r.warning}` : 'Course saved.');
      onSaved?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the course.');
    } finally {
      setBusy(false);
    }
  };

  const pinChips = poiTypesFor(discipline).map((t) => (
    <Chip key={t} on={mode === t} onClick={() => setMode(mode === t ? 'draw' : t)}>
      <span className="mr-1 inline-block h-2.5 w-2.5 rounded-full ring-1 ring-white/40" style={{ background: POI_COLOURS[t] }} />
      {POI_LABELS[t]}
    </Chip>
  ));

  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_300px]">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" icon={<Undo2 size={15} />} onClick={undo} disabled={busy || history.past.length === 0}>Undo</Button>
          <Button size="sm" icon={<Redo2 size={15} />} onClick={redoOne} disabled={busy || history.future.length === 0}>Redo</Button>
          <Button size="sm" icon={<Repeat size={15} />} onClick={() => void closeLoop()} disabled={path.length < 2}>Close loop</Button>
          <Button size="sm" icon={<Route size={15} />} onClick={reverse} disabled={path.length < 2}>Reverse</Button>
          <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[10px] border border-line bg-surface px-3 text-[13px] font-bold hover:bg-surface-2">
            <Upload size={15} /> GPX or KML
            <input type="file" accept=".gpx,.kml,application/gpx+xml,application/vnd.google-earth.kml+xml,application/xml,text/xml" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void onGpx(f); }} />
          </label>
          <Button size="sm" icon={<Download size={15} />} disabled={path.length < 2} onClick={() => downloadText(`${distance.name}.gpx`, toGpx(distance.name, path, pois))}>Download</Button>
          <Button size="sm" variant="danger" icon={<Trash2 size={15} />} onClick={clear} disabled={path.length === 0 && pois.length === 0}>Clear</Button>
          <Button size="sm" variant={freehand ? 'primary' : undefined} icon={<PenLine size={15} />} onClick={() => { setFreehand((f) => !f); setMode('draw'); }} aria-pressed={freehand}>
            {freehand ? 'Drawing' : 'Draw'}
          </Button>
          <label className="ml-auto inline-flex items-center gap-2 text-[13px] font-semibold">
            <input type="checkbox" checked={roads} onChange={(e) => setRoads(e.target.checked)} className="h-4 w-4" />
            Taps follow roads
          </label>
        </div>
        {/* On a phone the pin types sit above the map, so picking one and placing it needs no scrolling. */}
        <div className="flex flex-wrap gap-1.5 lg:hidden" role="group" aria-label="Add to the course">
          {pinChips}
        </div>
        <div className={cx('relative isolate overflow-hidden rounded-2xl border border-line', mode !== 'draw' && 'ring-2 ring-[var(--hl-text)]')} style={{ height: 'min(62vh, 520px)' }}>
          <MapContainer center={start} zoom={14} style={{ height: '100%', width: '100%' }}>
            <TileLayer attribution="&copy; OpenStreetMap contributors" url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
            <ClickLayer off={freehand && mode === 'draw'} onClick={(lat, lng) => void addPoint(lat, lng)} />
            <DrawLayer active={freehand && mode === 'draw' && !busy} onStroke={(pts) => void addStroke(pts)} />
            <Recentre centre={centre} empty={path.length === 0} />
            {path.length >= 2 ? <Polyline positions={path.map((p) => [p[0], p[1]] as [number, number])} pathOptions={{ color: '#0B6B3A', weight: 5 }} /> : null}
            {anchors.map((a, i) => i < locked ? null : (
              <Marker
                key={`${i}-${a[0]}-${a[1]}`}
                position={[a[0], a[1]]}
                icon={anchorIcon}
                draggable
                eventHandlers={{ dragend: (e) => { const ll = (e.target as L.Marker).getLatLng(); void moveAnchor(i, ll.lat, ll.lng); } }}
              />
            ))}
            <KmLayer points={path} laps={distance.laps} />
            <PoiLayer pois={pois} />
            <FitBounds key={fitKey} points={fitKey ? path : []} />
          </MapContainer>
          {busy ? <span className="absolute right-3 top-3 z-[1000] rounded-full bg-surface px-3 py-1 text-[12px] font-bold shadow">Working…</span> : null}
          {mode !== 'draw' ? (
            <span className="absolute left-3 top-3 z-[1000] rounded-full bg-hl px-3 py-1 text-[12px] font-bold text-hl-text">Tap the map to place: {POI_LABELS[mode]}</span>
          ) : freehand ? (
            <span className="absolute left-3 top-3 z-[1000] rounded-full bg-surface px-3 py-1 text-[12px] font-bold shadow">Drag along the roads you want. It follows them when you let go. Tap Drawing to move the map.</span>
          ) : path.length === 0 ? (
            <span className="absolute left-3 top-3 z-[1000] rounded-full bg-surface px-3 py-1 text-[12px] font-bold shadow">Tap Draw and trace the course, or tap the map at the start line, then along the course</span>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <Card className="flex flex-col gap-1 p-3.5">
          <span className="text-[13px] font-semibold text-muted">{distance.name}{distance.laps > 1 ? `, ${distance.laps} laps` : ''}</span>
          <span className="text-[26px] font-bold leading-tight">{totalKm.toFixed(2)} km</span>
          <span className={cx('text-[13px] font-semibold', Math.abs(off) <= 0.02 ? 'text-brand-text' : 'text-muted')}>
            {path.length < 2 ? `Target ${target} km` : Math.abs(off) <= 0.02 ? `On target (${target} km)` : `${off > 0 ? '+' : ''}${(totalKm - target).toFixed(2)} km against ${target} km`}
          </span>
          {climbM > 0 ? <span className="text-[13px] text-muted">{climbM} m of climb</span> : null}
          <Badge tone="muted" className="self-start">{source === 'gpx' ? 'From GPX' : source === 'roads' ? 'Follows roads' : 'Drawn'}</Badge>
        </Card>
        <ElevationChart points={path} height={80} />
        <Card className="flex flex-col gap-2 p-3.5">
          <span className="inline-flex items-center gap-1.5 text-[13px] font-bold"><MapPin size={15} />Add to the course</span>
          <div className="hidden flex-wrap gap-1.5 lg:flex">{pinChips}</div>
          {pois.length > 0 ? (
            <ul className="m-0 flex list-none flex-col p-0">
              {pois.map((p, i) => (
                <li key={`${p.type}-${i}`} className="flex items-center gap-2 border-line py-1.5 text-[13px] [&+&]:border-t">
                  <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-white/40" style={{ background: POI_COLOURS[p.type] }} />
                  <span className="flex-1">{POI_LABELS[p.type]}</span>
                  <span className="text-muted">km {p.km}</span>
                  <button type="button" className="cursor-pointer border-0 bg-transparent p-1 text-muted" aria-label={`Remove ${POI_LABELS[p.type]}`} onClick={() => change((c) => ({ ...c, pois: c.pois.filter((_, j) => j !== i) }))}>
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-[12px] text-muted">Pick a type, then tap where it goes.</p>
          )}
        </Card>
        <Button variant="primary" block disabled={busy || path.length < 2} onClick={() => void save()}>
          Save course
        </Button>
        {initial ? (
          <Button variant="danger" block icon={<Trash2 size={15} />} disabled={busy} onClick={() => void deleteSaved()}>
            Delete saved course
          </Button>
        ) : null}
        {notice ? <p className="m-0 text-[13px] text-brand-text">{notice}</p> : null}
        {error ? <ErrorNote>{error}</ErrorNote> : null}
      </div>
    </div>
  );
}
