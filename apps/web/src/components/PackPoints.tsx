import { useEffect } from 'react';
import { CircleMarker, MapContainer, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet';
import { LocateFixed, MapPin, Navigation, Plus, Trash2 } from 'lucide-react';
import { DEFAULT_MAP_CENTER, DEFAULT_ZONE, instantIn, zoneOr } from '@chabuka/shared';
import type { PackPoint } from '@chabuka/shared';
import { Field, fieldCls } from './CompetitionForms';
import { Button } from './ui';
import 'leaflet/dist/leaflet.css';

// Where and when race packs are collected. There can be several places, each with its own day, hours and pin.

const dayName = (date: string, zone?: string | null) =>
  instantIn(date, '12:00', zoneOr(zone ?? DEFAULT_ZONE)).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: zoneOr(zone ?? DEFAULT_ZONE) });

type Spot = { lat: number; lng: number; n: number };
const spots = (points: PackPoint[]): Spot[] => points.flatMap((p, i) => (p.lat != null && p.lng != null ? [{ lat: p.lat, lng: p.lng, n: i + 1 }] : []));

function Fit({ at }: { at: Spot[] }) {
  const map = useMap();
  const key = at.map((s) => `${s.lat},${s.lng}`).join(';');
  useEffect(() => {
    if (at.length > 1) map.fitBounds(at.map((s) => [s.lat, s.lng] as [number, number]), { padding: [30, 30] });
    else if (at[0]) map.setView([at[0].lat, at[0].lng], 15);
    // Only when the pins themselves move.
  }, [key, map]);
  return null;
}

function Tap({ onTap }: { onTap: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onTap(e.latlng.lat, e.latlng.lng) });
  return null;
}

function Pins({ at, height, onTap }: { at: Spot[]; height: number; onTap?: (lat: number, lng: number) => void }) {
  const centre: [number, number] = at[0] ? [at[0].lat, at[0].lng] : [DEFAULT_MAP_CENTER.lat, DEFAULT_MAP_CENTER.lng];
  return (
    <div className="overflow-hidden rounded-xl border border-line" style={{ height, isolation: 'isolate' }}>
      <MapContainer center={centre} zoom={at.length ? 15 : 12} style={{ height: '100%', width: '100%' }} scrollWheelZoom={false}>
        <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" />
        {at.map((s) => (
          <CircleMarker key={s.n} center={[s.lat, s.lng]} radius={11} pathOptions={{ color: '#141414', fillColor: '#FFD60A', fillOpacity: 1, weight: 3 }}>
            <Tooltip permanent direction="top" offset={[0, -8]}>{s.n}</Tooltip>
          </CircleMarker>
        ))}
        {onTap ? <Tap onTap={onTap} /> : <Fit at={at} />}
      </MapContainer>
    </div>
  );
}

export function PackList({ points, zone }: { points: PackPoint[]; zone?: string | null }) {
  const at = spots(points);
  return (
    <div className="flex flex-col gap-2">
      <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
        {points.map((p, i) => (
          <li key={i} className="flex items-start gap-3 rounded-xl bg-surface-2 px-3 py-2">
            <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-ink text-[13px] font-extrabold text-bg">{i + 1}</span>
            <span className="min-w-0 flex-1 text-[14px]">
              <strong className="block">{p.place}</strong>
              <span className="block text-muted">{dayName(p.date, zone)}, {p.from} to {p.to}</span>
              {p.note ? <span className="block text-muted">{p.note}</span> : null}
            </span>
            {p.lat != null && p.lng != null ? (
              <a href={`https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`} target="_blank" rel="noreferrer" className="flex min-h-11 shrink-0 items-center gap-1 text-[13px] font-bold text-brand-text">
                <Navigation size={15} aria-hidden="true" /> Directions
              </a>
            ) : null}
          </li>
        ))}
      </ol>
      {at.length ? <Pins at={at} height={200} /> : null}
    </div>
  );
}

export interface PackDraft {
  date: string;
  from: string;
  to: string;
  place: string;
  note: string;
  lat: number | null;
  lng: number | null;
}

export const emptyPack = (): PackDraft => ({ date: '', from: '', to: '', place: '', note: '', lat: null, lng: null });
export const toDraft = (p: PackPoint): PackDraft => ({ date: p.date, from: p.from, to: p.to, place: p.place, note: p.note ?? '', lat: p.lat ?? null, lng: p.lng ?? null });

/** The points to save, or what is missing. A row left completely empty is dropped. */
export function fromDrafts(drafts: PackDraft[]): { points: PackPoint[] } | { error: string } {
  const used = drafts.filter((d) => d.date || d.from || d.to || d.place.trim() || d.lat != null);
  if (used.some((d) => !(d.date && d.from && d.to && d.place.trim()))) return { error: 'Each collection point needs a day, a start and end time, and a place.' };
  return { points: used.map((d) => ({ date: d.date, from: d.from, to: d.to, place: d.place.trim(), lat: d.lat, lng: d.lng, ...(d.note.trim() ? { note: d.note.trim() } : {}) })) };
}

export function PackEditor({ value, onChange }: { value: PackDraft[]; onChange: (next: PackDraft[]) => void }) {
  const set = (i: number, patch: Partial<PackDraft>) => onChange(value.map((d, at) => (at === i ? { ...d, ...patch } : d)));
  const hereNow = (i: number) =>
    navigator.geolocation?.getCurrentPosition((pos) => set(i, { lat: pos.coords.latitude, lng: pos.coords.longitude }));
  return (
    <div className="flex flex-col gap-3">
      {value.map((d, i) => (
        <div key={i} className="flex flex-col gap-3 rounded-xl border border-line p-3">
          <div className="flex items-center justify-between">
            <strong className="text-[14px]">Point {i + 1}</strong>
            <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => onChange(value.filter((_, at) => at !== i))}>Remove</Button>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Day"><input type="date" className={fieldCls} value={d.date} onChange={(e) => set(i, { date: e.target.value })} /></Field>
            <Field label="From"><input type="time" className={fieldCls} value={d.from} onChange={(e) => set(i, { from: e.target.value })} /></Field>
            <Field label="To"><input type="time" className={fieldCls} value={d.to} onChange={(e) => set(i, { to: e.target.value })} /></Field>
          </div>
          <Field label="Place"><input className={fieldCls} value={d.place} maxLength={120} onChange={(e) => set(i, { place: e.target.value })} placeholder="East Park Mall, main entrance" /></Field>
          <Pins at={spots([{ ...d, date: d.date || '2000-01-01' }]).map((s) => ({ ...s, n: i + 1 }))} height={180} onTap={(lat, lng) => set(i, { lat, lng })} />
          <p className="m-0 flex flex-wrap items-center gap-2 text-[13px] text-muted">
            <MapPin size={14} aria-hidden="true" />
            {d.lat == null ? 'Tap the map to drop the pin.' : 'Pinned. Tap again to move it.'}
            <Button size="sm" variant="ghost" icon={<LocateFixed size={14} />} onClick={() => hereNow(i)}>I am there now</Button>
          </p>
          <Field label="What to bring (optional)"><input className={fieldCls} value={d.note} maxLength={300} onChange={(e) => set(i, { note: e.target.value })} placeholder="Your ID and entry confirmation" /></Field>
        </div>
      ))}
      {value.length < 10 ? (
        <Button size="sm" className="self-start" icon={<Plus size={15} />} onClick={() => onChange([...value, emptyPack()])}>{value.length ? 'Add another point' : 'Add a collection point'}</Button>
      ) : null}
    </div>
  );
}
