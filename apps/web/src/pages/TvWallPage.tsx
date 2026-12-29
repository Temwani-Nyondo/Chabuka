import { Link, useSearchParams } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { sportLabel } from '../components/GameCard';
import { sportTheme } from '../components/ui/sport';
import { champion } from '../components/tv/story';
import { boardLines } from '../components/tv/eventScenes';
import { useTurn, useTv } from '../components/tv/useTv';

// Several events at once. Each panel shows what is on, and takes a slow turn through results and the table.

function Panel({ id, rows }: { id: string; rows: number }) {
  const { v, error } = useTv(id);
  const turn = useTurn(14_000);
  if (!v) return <section className="tvw-panel"><p className="tvm-empty">{error ?? 'Loading…'}</p></section>;
  if (v.board) {
    const b = boardLines(v, rows);
    return (
      <section className="tvw-panel" style={{ ['--tv-surface' as string]: sportTheme(v.sport).surface }}>
        <Link to={`/tv/${id}`} className="tvw-head">
          <strong>{v.name}</strong>
          <span>
            {sportLabel(v.sport)}
            {'provisional' in v.board && v.board.provisional ? ' · Provisional' : ''}
          </span>
        </Link>
        <h3>{b.title}</h3>
        <ul>
          {b.lines.map((l) => (
            <li key={l.key} className="is-board">
              <em>{l.rank}</em>
              <span>{l.name}</span>
              <b>{l.value}</b>
            </li>
          ))}
        </ul>
      </section>
    );
  }
  const champ = champion(v);
  const playing = v.courts.flatMap((c) => (c.now ? [{ key: c.id, label: c.label, m: c.now }] : []));
  const pages = [
    ...(playing.length ? (['now'] as const) : []),
    ...(v.results.length ? (['results'] as const) : []),
    ...(v.standings.length ? (['table'] as const) : []),
    ...(!playing.length && v.queue.length ? (['next'] as const) : []),
  ];
  const page = pages[turn % Math.max(pages.length, 1)];
  const line = (key: string, label: string, a: string | null, mid: string, b: string | null, live?: boolean) => (
    <li key={key} className={live ? 'is-live' : ''}>
      <em>{label}</em>
      <span>{a ?? 'To be decided'}</span>
      <b>{mid}</b>
      <span>{b ?? 'To be decided'}</span>
    </li>
  );
  const score = (x: number | null, y: number | null) => (x != null && y != null ? `${x}-${y}` : 'v');
  return (
    <section className="tvw-panel" style={{ ['--tv-surface' as string]: sportTheme(v.sport).surface }}>
      <Link to={`/tv/${id}`} className="tvw-head">
        <strong>{v.name}</strong>
        <span>{champ ? `Champions: ${champ.name}` : sportLabel(v.sport)}</span>
      </Link>
      <h3>{page === 'now' ? 'On now' : page === 'results' ? 'Results' : page === 'table' ? 'Table' : page === 'next' ? 'Up next' : 'Starting soon'}</h3>
      <ul key={page}>
        {page === 'now'
          ? playing.slice(0, rows).map((p) => line(p.key, p.label, p.m.a, score(p.m.scoreA, p.m.scoreB), p.m.b, p.m.live))
          : page === 'results'
            ? v.results.slice(0, rows).map((m) => line(m.id, m.roundLabel ?? '', m.a, score(m.scoreA, m.scoreB), m.b))
            : page === 'table'
              ? v.standings.slice(0, rows).map((r, i) => line(r.name + i, `${i + 1}`, r.name, `${r.points}`, `${r.played} played`))
              : page === 'next'
                ? v.queue.slice(0, rows).map((m) => line(m.id, m.roundLabel ?? '', m.a, 'v', m.b))
                : null}
      </ul>
    </section>
  );
}

export default function TvWallPage() {
  const [params] = useSearchParams();
  const ids = [...new Set((params.get('ids') ?? '').split(',').filter(Boolean))].slice(0, 6);
  return (
    <div className="tvw">
      <header>
        <Link to="/tv" className="tvm-back">
          <ChevronLeft size={18} aria-hidden="true" /> Channels
        </Link>
        {ids.length > 1 ? (
          <Link to={`/tv/rotate?ids=${ids.join(',')}`} className="tvm-back">
            One screen, taking turns
          </Link>
        ) : null}
      </header>
      {ids.length === 0 ? <p className="tvm-empty">Pick some events in the channel guide.</p> : null}
      <main className={`has-${ids.length}`}>
        {ids.map((id) => (
          <Panel key={id} id={id} rows={ids.length > 2 ? 3 : 6} />
        ))}
      </main>
    </div>
  );
}
