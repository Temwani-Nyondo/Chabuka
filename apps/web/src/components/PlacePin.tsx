import { useState } from 'react';
import { MapPin } from 'lucide-react';
import { googleMapsKey } from '../lib/googleMaps';
import { fieldCls } from './CompetitionForms';
import GooglePlacePicker from './GooglePlacePicker';
import { Button } from './ui';

// Where something happens: a spot on the map, with the name people will read. Where someone is based is a different
// thing and stays a typed area.

export interface Pinned {
  location: string;
  lat: number | null;
  lng: number | null;
}

export default function PlacePin({ value, onChange, label = 'Where' }: { value: Pinned; onChange: (place: Pinned, neighbourhood?: string) => void; label?: string }) {
  const map = !!googleMapsKey();
  const [picking, setPicking] = useState(false);
  const pinned = value.lat != null && value.lng != null;
  return (
    <div className="flex flex-col gap-1.5 text-[13px] font-semibold">
      {label}
      <input
        className={fieldCls}
        aria-label={label}
        maxLength={160}
        value={value.location}
        placeholder="Name of the ground, course or hall"
        onChange={(e) => onChange({ ...value, location: e.target.value })}
      />
      {map && picking ? (
        <div className="flex flex-col gap-1.5 font-normal">
          <GooglePlacePicker
            onPick={(pick) => {
              if (pick.lat == null || pick.lng == null) return;
              onChange({ location: (pick.venueName ?? pick.areaText ?? value.location).slice(0, 160), lat: pick.lat, lng: pick.lng }, pick.neighbourhood);
            }}
          />
          <Button size="sm" className="self-start" onClick={() => setPicking(false)}>Done</Button>
        </div>
      ) : map ? (
        <span className="flex items-center gap-2 font-normal">
          <Button size="sm" onClick={() => setPicking(true)}>
            <MapPin size={14} aria-hidden="true" /> {pinned ? 'Move the pin' : 'Pin it on the map'}
          </Button>
          {pinned ? <span className="text-muted">Pinned, so people can get directions.</span> : null}
        </span>
      ) : null}
    </div>
  );
}
