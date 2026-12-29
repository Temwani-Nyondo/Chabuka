// Races, golf days and athletics days on a phone: the same facts as the TV, in lists you scroll yourself.
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { formatDuration } from '@chabuka/shared';
import type { TvRace, TvView } from '../../lib/tv';
import { sportLabel } from '../GameCard';
import { sportTheme } from '../ui/sport';
import { runningFor } from '../SelfStart';
import { LiveMark } from './brand';
import { lastPoint, toPar } from './events';
import { CourseMap, pace } from './air';

const Line = ({ rank, name, sub, value }: { rank: ReactNode; name: string; sub?: string; value: ReactNode }) => (
  <div className="tvm-line">
    <b>{rank}</b>
    <span>
      {name}
      {sub ? <em>{sub}</em> : null}
    </span>
    <strong>{value}</strong>
  </div>
);

function Followed({ race, bib }: { race: TvRace; bib: number }) {
  for (const d of race.distances) {
    const i = d.finishers.findIndex((r) => r.bib === bib);
    const out = d.onCourse.find((r) => r.bib === bib);
    if (i < 0 && !out) continue;
    return (
      <div className="tvm-follow">
        <span>Bib {bib} · {d.name}</span>
        <strong>{out ? out.name : d.finishers[i]!.name}</strong>
        <span>{out ? `Running for ${runningFor(out.startedAt)}${lastPoint(d, bib)}` : `Finished in ${formatDuration(d.finishers[i]!.seconds)}, ${i + 1} of ${d.finished}`}</span>
      </div>
    );
  }
  return (
    <div className="tvm-follow">
      <span>Waiting for bib {bib}. They appear when they say they have started, or when they finish.</span>
    </div>
  );
}

export function BoardPhone({ v, bib }: { v: TvView; bib: number | null }) {
  const b = v.board!;
  // Keeps "running for" current between refreshes.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 15_000);
    return () => window.clearInterval(t);
  }, []);
  const tabs: [string, string][] =
    b.type === 'race'
      ? [['results', 'Finishers'], ['course', 'Running'], ...(b.distances.some((d) => d.checkpoints.length) ? [['splits', 'Splits'] as [string, string]] : []), ...(b.distances.some((d) => d.course) && !v.broadcast?.hidden.includes('map') ? [['map', 'Map'] as [string, string]] : []), ['starts', 'Starts']]
      : b.type === 'golf'
        ? [['board', 'Leaderboard'], ['side', 'Side contests']]
        : [['points', 'Points'], ['events', 'Events']];
  const [picked, setPicked] = useState<string | null>(null);
  const tab = picked ?? tabs[0]![0];

  let body: ReactNode = null;
  if (b.type === 'race') {
    if (tab === 'results') {
      body = b.distances.filter((d) => d.finishers.length).map((d) => (
        <section key={d.id} className="tvm-group">
          <h3>{d.name}</h3>
          {d.finishers.map((r, i) => <Line key={i} rank={i + 1} name={r.name} sub={[r.bib ? `Bib ${r.bib}` : null, pace(r.seconds, d.km, v.sport), r.club].filter(Boolean).join(' · ')} value={formatDuration(r.seconds)} />)}
        </section>
      ));
    } else if (tab === 'splits') {
      body = b.distances.flatMap((d) => d.checkpoints.map((c) => (
        <section key={`${d.id}-${c.km}`} className="tvm-group">
          <h3>{d.name}, {c.km} km</h3>
          {c.runners.map((r, i) => <Line key={r.bib} rank={i + 1} name={r.name} sub={[`Bib ${r.bib}`, r.sectionSeconds == null ? null : pace(r.sectionSeconds, r.sectionKm, v.sport)].filter(Boolean).join(' · ')} value={formatDuration(r.seconds)} />)}
        </section>
      )));
    } else if (tab === 'map') {
      body = b.distances.filter((d) => d.course).map((d) => (
        <section key={d.id} className="tvm-group tvm-map">
          <h3>{d.name}</h3>
          <CourseMap d={d} height={300} />
        </section>
      ));
    } else if (tab === 'course') {
      body = b.distances.flatMap((d) => d.onCourse.map((r, i) => <Line key={d.id + i} rank={r.bib ?? ''} name={r.name} sub={d.name} value={runningFor(r.startedAt)} />));
    } else {
      body = b.distances.map((d) => <Line key={d.id} rank={d.km} name={d.name} sub={d.gunStartedAt ? `${d.finished} of ${d.starters} home` : `${d.starters} entered`} value={new Date(d.startsAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} />);
    }
  } else if (b.type === 'golf') {
    body =
      tab === 'board'
        ? b.rows.map((r) => <Line key={r.id} rank={r.position} name={r.name} sub={r.thru === b.holes ? 'In the clubhouse' : `Through ${r.thru}`} value={`${toPar(r.toPar)}${b.scoring === 'stableford' ? ` · ${r.points} pts` : ''}`} />)
        : b.side.map((s) => <Line key={s.contest + s.hole} rank={s.hole} name={s.winner ?? 'Still open'} sub={s.contest} value={s.note ?? ''} />);
  } else {
    body =
      tab === 'points'
        ? b.table.map((r, i) => <Line key={r.name} rank={i + 1} name={r.name} value={r.points} />)
        : b.events.map((e) => (
            <section key={e.id} className="tvm-group">
              <h3>{e.name}</h3>
              {e.places.map((p) => <Line key={p.place + p.name} rank={p.place} name={p.name} sub={p.bib != null ? `No. ${p.bib}` : undefined} value="" />)}
            </section>
          ));
  }
  const empty = Array.isArray(body) && body.length === 0;

  return (
    <div className="tvm" style={{ ['--tv-surface' as string]: sportTheme(v.sport).surface }}>
      <header className="tvm-head">
        <div>
          <Link to="/tv" className="tvm-back">
            <ChevronLeft size={18} aria-hidden="true" /> Channels
          </Link>
          <LiveMark size={34} />
        </div>
        <h1>{v.name}</h1>
        <p>
          {sportLabel(v.sport)}
          {'provisional' in b && b.provisional ? ' · Provisional' : ''}
        </p>
        <nav>
          {tabs.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={key === tab} onClick={() => setPicked(key)}>
              {label}
            </button>
          ))}
        </nav>
      </header>
      <main>
        {b.type === 'race' && bib ? <Followed race={b} bib={bib} /> : null}
        {body}
        {empty ? <p className="tvm-empty">Nothing here yet.</p> : null}
        {v.sponsors?.length ? (
          <div className="tvm-sponsors">
            {v.sponsors.map((s) => (s.logo_url ? <img key={s.id} src={s.logo_url} alt={s.name} /> : <span key={s.id}>{s.name}</span>))}
          </div>
        ) : null}
        {v.broadcast?.message ? <p className="tvm-empty">{v.broadcast.message}</p> : null}
      </main>
    </div>
  );
}
