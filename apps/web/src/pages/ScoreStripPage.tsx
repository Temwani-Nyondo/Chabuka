import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { startNote } from '../lib/draw';
import { useLiveBoard } from '../lib/scoreboard';
import { fetchTv } from '../lib/tv';
import type { TvView } from '../lib/tv';

// The score for a livestream: a strip on a see-through page, added to OBS as a browser source. /s/:code/strip follows one
// scoreboard; /tv/:id/strip?table=... follows a table, and moves to the next match when it is called there. ?at=top puts
// it along the top.

const EVERY = 5000;

function useTable(id: string | undefined, table: string | null) {
  const [v, setV] = useState<TvView | null>(null);
  useEffect(() => {
    if (!id) return;
    let stop = false;
    // A dropped connection keeps the last score up: a blank strip on a stream is worse than an old one.
    const load = () => fetchTv(id).then((r) => !stop && setV(r)).catch(() => undefined);
    void load();
    const t = window.setInterval(load, EVERY);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [id]);
  const court = table ? v?.courts.find((c) => c.id === table) : v?.courts.find((c) => c.now) ?? v?.courts[0];
  return { event: v, court: court ?? null, match: court?.now ?? null };
}

export default function ScoreStripPage() {
  const { code, id } = useParams();
  const [params] = useSearchParams();
  const { event, court, match } = useTable(id, params.get('table'));
  const { bundle } = useLiveBoard(code ?? match?.shareCode ?? undefined);
  useEffect(() => {
    document.documentElement.classList.add('see-through');
    return () => document.documentElement.classList.remove('see-through');
  }, []);

  // The table's own scoreboard is quicker than the event's, so it wins when it is about this match.
  const board = bundle && (code || bundle.board.shareCode === match?.shareCode) ? bundle.board : null;
  const race = match?.raceTo ?? (board?.config && 'raceTo' in board.config ? (board.config.raceTo as number) : null);
  const line = board
    ? { a: board.homeName, b: board.awayName, scoreA: board.result?.home ?? board.homeScore, scoreB: board.result?.away ?? board.awayScore }
    : match ? { a: match.a ?? '', b: match.b ?? '', scoreA: match.scoreA ?? match.startA ?? 0, scoreB: match.scoreB ?? match.startB ?? 0 } : null;
  if (!line) return null;
  const under = [event?.name ?? board?.title, match?.roundLabel, court?.label, race ? `First to ${race}` : null, match ? startNote(match) : null].filter(Boolean).join(' · ');
  return (
    <div className={`strip${params.get('at') === 'top' ? ' is-top' : ''}`} aria-live="polite">
      <div className="strip-line">
        <span>{line.a}</span>
        <b>{line.scoreA}</b>
        <b>{line.scoreB}</b>
        <span>{line.b}</span>
      </div>
      <p>{under}</p>
    </div>
  );
}
