import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { sportTheme } from '../components/ui/sport';
import StreamEmbed from '../components/StreamEmbed';
import { fetchTv } from '../lib/tv';
import type { TvMatch, TvView } from '../lib/tv';

// The venue TV: public, no sign-in, built to be read from across a room. It shows every court with what is on now (and
// the live score), who is up next, and the latest results. Refreshes by itself. ?courts=a,b limits it to some courts.
export default function TvPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const [v, setV] = useState<TvView | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The lower panel turns every 10 seconds between the latest results, the table and the draw, when there are some.
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setTurn((n) => n + 1), 10_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    let stop = false;
    const load = () =>
      fetchTv(id)
        .then((r) => !stop && setV(r))
        .catch((e: unknown) => !stop && setError(e instanceof Error ? e.message : 'Could not load this event.'));
    void load();
    const t = window.setInterval(() => void load(), 8000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [id]);

  if (!v) return <div className="tv"><p className="tv-note">{error ?? 'Loading…'}</p></div>;
  const only = (params.get('courts') ?? '').split(',').filter(Boolean);
  const courts = v.courts.filter((c) => only.length === 0 || only.includes(c.id));
  const theme = sportTheme(v.sport);
  const side = (m: TvMatch, which: 'a' | 'b') => (which === 'a' ? m.a : m.b) ?? 'To be decided';
  const score = (m: TvMatch) => (m.scoreA != null && m.scoreB != null ? `${m.scoreA}-${m.scoreB}` : 'vs');
  // The knockout draw as columns, a round each, in match order. Finished rounds drop away once a later one is under way,
  // so the screen shows where the event is now rather than the whole tree.
  const roundMap = new Map<string, TvMatch[]>();
  for (const m of v.matches.filter((x) => x.stage === 'knockout' && x.roundLabel)) roundMap.set(m.roundLabel!, [...(roundMap.get(m.roundLabel!) ?? []), m]);
  const allRounds = [...roundMap.entries()].map(([label, matches]) => ({ label, matches, first: Math.min(...matches.map((m) => m.matchNo ?? 1e9)), done: matches.every((m) => m.finished) })).sort((x, y) => x.first - y.first);
  const firstOpen = Math.max(0, allRounds.findIndex((r) => !r.done));
  const rounds = allRounds.slice(firstOpen, firstOpen + 3);
  // What the lower panel can show, in turn.
  const panels: ('results' | 'table' | 'draw')[] = ['results', ...(v.standings.length > 0 ? (['table'] as const) : []), ...(rounds.length > 0 ? (['draw'] as const) : [])];
  const panel = panels[turn % panels.length] ?? 'results';
  return (
    <div className="tv" style={{ ['--tv-surface' as string]: theme.surface, ['--tv-accent' as string]: theme.accent }}>
      <header className="tv-head">
        <h1>{v.name}</h1>
        <span>{v.sport}</span>
      </header>
      <main className="tv-grid" style={{ gridTemplateColumns: `repeat(${Math.min(Math.max(courts.length, 1), Number(params.get('cols')) || 3)}, minmax(0, 1fr))` }}>
        {courts.length === 0 ? <p className="tv-note">No courts set up yet.</p> : null}
        {courts.map((c) => (
          <section key={c.id} className={`tv-court${c.now?.live ? ' tv-live' : ''}`}>
            <h2>{c.label}</h2>
            {c.now ? (
              <>
                <p className="tv-round">{[c.now.roundLabel, c.now.matchNo != null ? `Match ${c.now.matchNo}` : null].filter(Boolean).join(' · ')}</p>
                <p className="tv-side">{side(c.now, 'a')}</p>
                <p className="tv-score">{score(c.now)}</p>
                <p className="tv-side">{side(c.now, 'b')}</p>
                {c.now.live ? <p className="tv-pill">Live</p> : <p className="tv-pill tv-pill-soft">Called</p>}
              </>
            ) : (
              <p className="tv-free">Free</p>
            )}
          </section>
        ))}
      </main>
      <footer className="tv-foot">
        <div>
          <h3>Up next</h3>
          {v.queue.length === 0 ? <p>Nothing waiting.</p> : v.queue.slice(0, 5).map((m) => <p key={m.id}>{m.matchNo != null ? `#${m.matchNo} ` : ''}{m.a} v {m.b}</p>)}
        </div>
        {panel === 'table' ? (
          <div>
            <h3>Table</h3>
            {v.standings.slice(0, 6).map((r, i) => <p key={r.name + i}>{i + 1}. {r.name} <strong>{r.points}</strong> pts · P{r.played}</p>)}
          </div>
        ) : panel === 'draw' ? (
          <div className="tv-draw">
            <h3>Draw</h3>
            <div className="tv-draw-cols">
              {rounds.map((r) => (
                <div key={r.label} className="tv-draw-col">
                  <p className="tv-draw-head">{r.label}</p>
                  {r.matches.map((m) => (
                    <p key={m.id} className={m.finished ? 'tv-draw-done' : m.live ? 'tv-draw-live' : ''}>
                      {m.matchNo != null ? `#${m.matchNo} ` : ''}{m.a ?? 'TBD'} {m.finished || m.live ? score(m) : 'v'} {m.b ?? 'TBD'}
                    </p>
                  ))}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div>
            <h3>Results</h3>
            {v.results.length === 0 ? <p>None yet.</p> : v.results.slice(0, 5).map((m) => <p key={m.id}>{m.a} {score(m)} {m.b}</p>)}
          </div>
        )}
        {v.streamUrl ? (
          <div>
            <h3>Broadcast</h3>
            <StreamEmbed url={v.streamUrl} dark />
          </div>
        ) : null}
      </footer>
    </div>
  );
}
