// What goes on air besides the sport itself: the course, the timing points, and the sponsors.
import { useState } from 'react';
import { formatDuration } from '@chabuka/shared';
import type { BroadcastSlide } from '@chabuka/shared';
import type { TvRace, TvSponsor } from '../../lib/tv';
import RouteMap from '../RouteMap';
import ElevationChart from '../ElevationChart';
import { useTurn } from './useTv';

type Distance = TvRace['distances'][number];

/** Riders are read in kilometres an hour, everyone on foot in minutes a kilometre. */
export function pace(seconds: number, km: number, sport: string): string {
  if (!(seconds > 0) || !(km > 0)) return '';
  if (/cycl|bik|rid/i.test(sport)) return `${((km / seconds) * 3600).toFixed(1)} km/h`;
  const per = Math.round(seconds / km);
  return `${Math.floor(per / 60)}:${String(per % 60).padStart(2, '0')} /km`;
}

export function CourseMap({ d, height }: { d: Distance; height: number }) {
  const c = d.course!;
  const water = c.pois.filter((p) => /water|drink|aid/i.test(`${p.type} ${p.label ?? ''}`)).length;
  return (
    <div className="tvx-map">
      <div>
        <RouteMap points={c.points} pois={c.pois} laps={c.laps} height={height} />
      </div>
      <aside>
        <p>
          <strong>{(c.metres / 1000).toFixed(1)}</strong>
          <span>km{c.laps > 1 ? `, ${c.laps} laps` : ''}</span>
        </p>
        {c.climb ? (
          <p>
            <strong>{c.climb}</strong>
            <span>metres of climbing</span>
          </p>
        ) : null}
        {water ? (
          <p>
            <strong>{water}</strong>
            <span>{water === 1 ? 'water point' : 'water points'}</span>
          </p>
        ) : null}
        <ElevationChart points={c.points} />
      </aside>
    </div>
  );
}

export function Splits({ d, sport }: { d: Distance; sport: string }) {
  return (
    <div className="tvx-courts" style={{ gridTemplateColumns: `repeat(${Math.min(d.checkpoints.length, 3)}, minmax(0, 1fr))` }}>
      {d.checkpoints.slice(-3).map((c, i) => (
        <section key={c.km} className="tvx-court tvx-in" style={{ animationDelay: `${0.1 + i * 0.14}s` }}>
          <header>
            <h2>{c.km} km</h2>
          </header>
          <p className="tvx-meta">{c.runners.length} through</p>
          {c.runners.slice(0, 5).map((r, n) => (
            <div key={r.bib} className="tvx-split">
              <b>{n + 1}</b>
              <strong>{r.name}</strong>
              <span>{formatDuration(r.seconds)}</span>
              <em>{r.sectionSeconds == null ? '' : pace(r.sectionSeconds, r.sectionKm, sport)}</em>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

const Logo = ({ s }: { s: TvSponsor }) => (s.logo_url ? <img src={s.logo_url} alt={s.name} /> : <span>{s.name}</span>);

export function SponsorWall({ sponsors }: { sponsors: TvSponsor[] }) {
  return (
    <div className="tvx-sponsors">
      {sponsors.slice(0, 12).map((s, i) => (
        <figure key={s.id} className={`tvx-in${s.tier === 'title' ? ' is-title' : ''}`} style={{ animationDelay: `${0.1 + i * 0.12}s` }}>
          <Logo s={s} />
          {s.logo_url ? <figcaption>{s.name}</figcaption> : null}
        </figure>
      ))}
    </div>
  );
}

/** The corner: one sponsor at a time. */
export function SponsorBadge({ sponsors }: { sponsors: TvSponsor[] }) {
  const turn = useTurn(10_000);
  const s = sponsors[turn % sponsors.length];
  if (!s) return null;
  return (
    <span className="tvx-badge" key={s.id}>
      <Logo s={s} />
    </span>
  );
}

export function Slide({ slide }: { slide: BroadcastSlide }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className="tvx-slide">
      {broken ? null : <img src={slide.url} alt={slide.caption ?? ''} onError={() => setBroken(true)} />}
      {slide.caption ? <p>{slide.caption}</p> : null}
    </div>
  );
}
