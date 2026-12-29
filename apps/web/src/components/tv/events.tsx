// Races, golf days and school athletics days on the TV. There are no two sides here, so no head to head or draw:
// a clock, who is in, who is leading.
import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { formatDuration } from '@chabuka/shared';
import type { TvActivity, TvGolf, TvRace, TvView } from '../../lib/tv';
import { Bib } from '../ui/index';
import { runningFor } from '../SelfStart';
import { pace } from './air';

const delay = (i: number, step = 0.09): CSSProperties => ({ animationDelay: `${0.1 + i * step}s` });
const MEDAL = ['#FFD60A', '#d7dbe0', '#d08b4c'];
export const toPar = (n: number | null) => (n == null ? '' : n === 0 ? 'E' : n > 0 ? `+${n}` : `${n}`);

function useNow(ms: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

const clock = (since: string, now: number) => {
  const s = Math.max(0, Math.floor((now - new Date(since).getTime()) / 1000));
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const startTime = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' });

type Distance = TvRace['distances'][number];

export function RaceClock({ race }: { race: TvRace }) {
  const now = useNow(1000);
  return (
    <div className="tvx-courts" style={{ gridTemplateColumns: `repeat(${Math.min(Math.max(race.distances.length, 1), 3)}, minmax(0, 1fr))` }}>
      {race.distances.slice(0, 6).map((d, i) => {
        const running = !!d.gunStartedAt && !d.published && d.finished < d.starters;
        return (
          <section key={d.id} className={`tvx-court tvx-in${running ? ' is-live' : ''}`} style={delay(i, 0.14)}>
            <header>
              <h2>{d.name}</h2>
              {running ? <span className="tvx-flag is-live">Live</span> : null}
            </header>
            <p className="tvx-clock">{running ? clock(d.gunStartedAt!, now) : d.gunStartedAt ? 'Done' : startTime(d.startsAt)}</p>
            <p className="tvx-meta">{d.gunStartedAt ? `${d.finished} of ${d.starters} home` : `${d.starters} entered · ${d.km} km`}</p>
          </section>
        );
      })}
    </div>
  );
}

export function Finishers({ d, sport }: { d: Distance; sport: string }) {
  const rows = d.finishers.slice(0, 8);
  const lead = rows[0]?.seconds ?? 0;
  return (
    <div className="tvx-list">
      {rows.map((r, i) => (
        <div key={(r.bib ?? r.name) + String(i)} className="tvx-place tvx-in" style={delay(i)}>
          <b style={i < 3 ? { background: MEDAL[i], color: '#141414' } : undefined}>{i + 1}</b>
          <strong>{r.name}</strong>
          <em>{[r.bib ? `Bib ${r.bib}` : null, pace(r.seconds, d.km, sport), r.club].filter(Boolean).join(' · ')}</em>
          <span>{i ? `+${formatDuration(r.seconds - lead)}` : ''}</span>
          <span className="is-main">{formatDuration(r.seconds)}</span>
        </div>
      ))}
    </div>
  );
}

export function OnCourse({ race }: { race: TvRace }) {
  const now = useNow(15_000);
  const rows = race.distances.flatMap((d) => d.onCourse.map((r) => ({ ...r, distance: d.name }))).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  // Twelve fit; a bigger field takes turns.
  const page = Math.floor(now / 15_000) % Math.max(Math.ceil(rows.length / 12), 1);
  return (
    <div className="tvx-course">
      {rows.slice(page * 12, page * 12 + 12).map((r, i) => (
        <div key={(r.bib ?? r.name) + String(i)} className="tvx-place tvx-in" style={delay(i, 0.06)}>
          <b>{r.bib ?? ''}</b>
          <strong>{r.name}</strong>
          <em>{r.distance}</em>
          <span className="is-main">{runningFor(r.startedAt, now)}</span>
        </div>
      ))}
    </div>
  );
}

/** ", passed 5 km in 24:10" for the furthest timing point this bib has gone past. */
export function lastPoint(d: Distance, bib: number): string {
  for (let i = d.checkpoints.length - 1; i >= 0; i -= 1) {
    const r = d.checkpoints[i]!.runners.find((x) => x.bib === bib);
    if (r) return `, passed ${d.checkpoints[i]!.km} km in ${formatDuration(r.seconds)}`;
  }
  return '';
}

/** The link a runner sends their family: ?bib= keeps that runner at the top of the screen. */
export function Follow({ race, bib }: { race: TvRace; bib: number }) {
  const now = useNow(15_000);
  for (const d of race.distances) {
    const done = d.finishers.findIndex((r) => r.bib === bib);
    const out = d.onCourse.find((r) => r.bib === bib);
    const seen = d.checkpoints.flatMap((c) => c.runners).find((r) => r.bib === bib);
    const name = d.finishers[done]?.name ?? out?.name ?? seen?.name;
    if (!name) continue;
    return (
      <div className="tvx-follow">
        <b>{bib}</b>
        <strong>{name}</strong>
        <span>{done < 0 && !out ? `On the course${lastPoint(d, bib)}` : out ? `Running for ${runningFor(out.startedAt, now)}${lastPoint(d, bib)}` : `Finished ${d.name} in ${formatDuration(d.finishers[done]!.seconds)}, ${done + 1} of ${d.finished}`}</span>
      </div>
    );
  }
  return (
    <div className="tvx-follow">
      <b>{bib}</b>
      <span>Waiting for bib {bib}. They appear when they say they have started, or when they finish.</span>
    </div>
  );
}

export function GolfRows({ golf, from = 0 }: { golf: TvGolf; from?: number }) {
  const stable = golf.scoring === 'stableford';
  return (
    <div className="tvx-list">
      {golf.rows.slice(from, from + 8).map((r, i) => (
        <div key={r.id} className="tvx-place tvx-in" style={delay(i)}>
          <b style={from + i < 3 ? { background: MEDAL[from + i], color: '#141414' } : undefined}>{r.position}</b>
          <strong>{r.name}</strong>
          <em>{r.thru === golf.holes ? 'In the clubhouse' : `Through ${r.thru}`}</em>
          <span>{toPar(r.toPar)}</span>
          <span className="is-main">{stable ? `${r.points} pts` : (r.net ?? '')}</span>
        </div>
      ))}
    </div>
  );
}

export function GolfSide({ golf }: { golf: TvGolf }) {
  return (
    <div className="tvx-courts" style={{ gridTemplateColumns: `repeat(${Math.min(golf.side.length, 3)}, minmax(0, 1fr))` }}>
      {golf.side.slice(0, 6).map((s, i) => (
        <section key={s.contest + s.hole} className="tvx-court tvx-in" style={delay(i, 0.14)}>
          <header>
            <h2>Hole {s.hole}</h2>
          </header>
          <p className="tvx-meta">{s.contest}</p>
          <p className="tvx-winnername">{s.winner ?? 'Still open'}</p>
          {s.note ? <p className="tvx-meta">{s.note}</p> : null}
        </section>
      ))}
    </div>
  );
}

export function HouseTable({ day }: { day: TvActivity }) {
  const top = Math.max(...day.table.map((r) => r.points), 1);
  return (
    <div className="tvx-list">
      {day.table.slice(0, 8).map((r, i) => (
        <div key={r.name} className="tvx-house tvx-in" style={delay(i)}>
          <i className="tvx-fill" style={{ width: `${(r.points / top) * 100}%`, background: r.colour ?? 'rgba(255,255,255,0.18)', ...delay(i) }} />
          <b>{i + 1}</b>
          <strong>{r.name}</strong>
          <span>{r.points}</span>
        </div>
      ))}
    </div>
  );
}

export function EventPodiums({ events }: { events: TvActivity['events'] }) {
  return (
    <div className="tvx-courts" style={{ gridTemplateColumns: `repeat(${Math.min(events.length, 3)}, minmax(0, 1fr))` }}>
      {events.map((e, i) => (
        <section key={e.id} className="tvx-court tvx-in" style={delay(i, 0.14)}>
          <header>
            <h2>{e.name}</h2>
          </header>
          {e.places.slice(0, 3).map((p) => (
            <div key={p.place + p.name} className="tvx-row">
              <Bib size={56} fill={MEDAL[p.place - 1] ?? '#555555'} text={p.place} />
              <strong>{p.name}</strong>
              {p.bib != null ? <span className="tvx-meta">No. {p.bib}</span> : null}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

/** The bottom strip for these events. */
export function boardTicker(v: TvView): string[] {
  const b = v.board;
  if (!b) return [];
  if (b.type === 'race') return b.distances.flatMap((d) => d.finishers.slice(0, 3).map((r, i) => `${d.name} ${i + 1}: ${r.name} ${formatDuration(r.seconds)}`));
  if (b.type === 'golf') return b.rows.slice(0, 8).map((r) => `${r.position}. ${r.name} ${toPar(r.toPar)} through ${r.thru}`);
  return b.table.map((r, i) => `${i + 1}. ${r.name} ${r.points} points`);
}
