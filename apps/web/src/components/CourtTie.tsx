import { useState } from 'react';
import type { TieView } from '@chabuka/shared';
import { ScoreEntry } from './TiePanel';
import { ScoreboardApiError, courtTieGameCall } from '../lib/scoreboard';

// A team match played as individual games, scored at the court: type each game's score as it ends. The last game
// finishes the match. No account; the court code is the key.
export default function CourtTie({ token, tie, onChanged }: { token: string; tie: TieView; onChanged: () => void }) {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = async (gameNo: number, homeScore: number, awayScore: number) => {
    setBusy(gameNo);
    setError(null);
    try {
      await courtTieGameCall(token, { gameNo, homeScore, awayScore });
      onChanged();
    } catch (e) {
      setError(e instanceof ScoreboardApiError ? e.message : 'Could not save that game.');
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="card grid gap-3 p-4">
      <strong>{tie.homeName} {tie.homeGames} - {tie.awayGames} {tie.awayName}</strong>
      {tie.games.map((g) => (
        <div key={g.gameNo} className="grid gap-1 border-t border-black/10 pt-2">
          <span className="font-semibold">{g.label} <span className="muted">· race to {g.raceTo}</span></span>
          <span className="muted">{g.home.map((p) => p.name).join(' & ') || tie.homeName} v {g.away.map((p) => p.name).join(' & ') || tie.awayName}</span>
          {g.status === 'finished' ? (
            <span>{g.homeScore} - {g.awayScore}</span>
          ) : (
            <ScoreEntry raceTo={g.raceTo} names={[tie.homeName, tie.awayName]} busy={busy !== null} onSave={(h, a) => void save(g.gameNo, h, a)} />
          )}
        </div>
      ))}
      {error ? <p className="error" role="alert">{error}</p> : null}
    </div>
  );
}
