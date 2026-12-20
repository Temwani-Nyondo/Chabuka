import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { fetchTv } from '../lib/tv';
import type { TvMatch, TvView } from '../lib/tv';

// Print: the schedule, then one A4 score sheet per match that fits the sport, so a day can run on paper if the signal
// drops. Pool gets a frame sheet with a breaker column; football a goals-and-cards sheet; anything else a plain sheet.
export default function PrintPage() {
  const { id = '' } = useParams();
  const [v, setV] = useState<TvView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetchTv(id).then(setV).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load this event.'));
  }, [id]);
  if (!v) return <div className="page"><p className={error ? 'error' : 'loading'}>{error ?? 'Loading…'}</p></div>;
  const courtName = (m: TvMatch) => v.courts.find((c) => c.id === m.courtId)?.label ?? '';
  const playable = v.matches.filter((m) => m.a && m.b && !m.finished);
  const isPool = v.kind === 'pool';
  const football = /football|futsal|soccer|hockey|netball|basket/i.test(v.sport);
  return (
    <div className="print-doc">
      <div className="print-bar">
        <Link to={v.kind === 'pool' ? `/pool/${id}` : `/competitions/${id}`}>← Back</Link>
        <button className="btn btn-primary" type="button" onClick={() => window.print()}>Print</button>
      </div>
      <h1>{v.name}</h1>
      <p>{v.sport}</p>
      <h2>Schedule</h2>
      <table className="print-table">
        <thead><tr><th>#</th><th>Round</th><th>Court</th><th>Match</th><th>Result</th></tr></thead>
        <tbody>
          {v.matches.map((m) => (
            <tr key={m.id}>
              <td>{m.matchNo ?? ''}</td><td>{m.roundLabel ?? ''}</td><td>{courtName(m)}</td>
              <td>{m.a ?? 'To be decided'} v {m.b ?? 'To be decided'}</td>
              <td>{m.scoreA != null && m.scoreB != null ? `${m.scoreA}-${m.scoreB}` : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {playable.map((m) => (
        <section key={m.id} className="print-sheet">
          <h2>{[m.matchNo != null ? `Match ${m.matchNo}` : 'Match', m.roundLabel, courtName(m)].filter(Boolean).join(' · ')}</h2>
          <p className="print-vs">{m.a} <span>v</span> {m.b}</p>
          {isPool ? (
            <table className="print-table print-frames">
              <thead><tr><th>Frame</th><th>Broke (A / B)</th><th>Won by (A / B)</th><th>Run-out</th></tr></thead>
              <tbody>
                {Array.from({ length: Math.max(3, ((m.raceTo ?? 3) * 2) - 1) }, (_, i) => (
                  <tr key={i}><td>{i + 1}</td><td /><td /><td /></tr>
                ))}
              </tbody>
            </table>
          ) : football ? (
            <>
              <div className="print-two">
                {[m.a, m.b].map((n, i) => (
                  <div key={i} className="print-box"><strong>{n}</strong><p>Goals / points (player, minute)</p><div className="print-lines" /><p>Cards and fouls</p><div className="print-lines print-lines-short" /></div>
                ))}
              </div>
              <p>Final score: ______ - ______ &nbsp; Signed: ____________________</p>
            </>
          ) : (
            <>
              <table className="print-table"><thead><tr><th>Set / game</th><th>{m.a}</th><th>{m.b}</th></tr></thead>
                <tbody>{Array.from({ length: 5 }, (_, i) => <tr key={i}><td>{i + 1}</td><td /><td /></tr>)}</tbody></table>
              <p>Winner: ____________________ &nbsp; Signed: ____________________</p>
            </>
          )}
        </section>
      ))}
    </div>
  );
}
