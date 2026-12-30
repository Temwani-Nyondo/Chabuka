import { useState } from 'react';
import type { TieView } from '@chabuka/shared';
import { Card, ErrorNote } from '../ui';
import { ScoreboardApiError, courtTieCall } from '../../lib/scoreboard';
import TieScorer, { sideNames } from './TieScorer';

// A team match scored at the table: tap who won each frame, and the next game comes up. No account; the table's code is
// the key. The last frame finishes the match, after asking.
export default function CourtTie({ token, tie, onChanged }: { token: string; tie: TieView; onChanged: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const send = async (what: 'game' | 'frame' | 'undo' | 'decider', body?: object) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      setNote((await courtTieCall(token, what, body)).note ?? null);
    } catch (e) {
      setError(e instanceof ScoreboardApiError ? e.message : 'Could not save that. Check the connection and try again.');
    } finally {
      await onChanged();
      setBusy(false);
    }
  };
  const played = tie.games.filter((g) => g.status === 'finished').reverse();
  return (
    <div className="flex flex-col gap-3">
      <p className="tnum m-0 text-center text-[20px] font-black">{tie.homeName} <span className="whitespace-nowrap">{tie.homeGames}-{tie.awayGames}</span> {tie.awayName}</p>
      {tie.revealed ? (
        <TieScorer tie={tie} busy={busy} onFrame={(tap) => void send('frame', tap)} onGame={(game) => void send('game', game)} onUndo={() => void send('undo')} onDecider={(raceTo) => void send('decider', { raceTo })} />
      ) : (
        <Card className="p-4 text-[15px]">Waiting for both captains to hand in their line-ups.</Card>
      )}
      {note ? <p className="m-0 text-[14px]" role="status">{note}</p> : null}
      <ErrorNote>{error}</ErrorNote>
      {played.length ? (
        <Card className="overflow-hidden">
          {played.map((g) => {
            const [a, b] = sideNames(tie, g);
            return (
              <div key={g.gameNo} className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 border-t border-line px-3.5 py-2.5 text-[14px] first:border-t-0">
                <span className={g.winner === 'home' ? 'font-extrabold' : 'text-muted'}>{a}</span>
                <span className="tnum font-black">{g.homeScore}-{g.awayScore}</span>
                <span className={`text-right ${g.winner === 'away' ? 'font-extrabold' : 'text-muted'}`}>{b}</span>
              </div>
            );
          })}
        </Card>
      ) : null}
    </div>
  );
}
