import { useState } from 'react';
import type { TieView } from '@chabuka/shared';
import { ScoreboardApiError, courtTieGameCall } from '../lib/scoreboard';

// A team match played as individual games, scored at the court: type each game's score as it ends. The last game
// finishes the match. No account; the court code is the key.
export default function CourtTie({ token, tie, onChanged }: { token: string; tie: TieView; onChanged: () => void }) {
  const [scores, setScores] = useState<Record<number, { h: string; a: string }>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = async (gameNo: number) => {
    const s = scores[gameNo];
    if (!s) return;
    setBusy(gameNo);
    setError(null);
    try {
      await courtTieGameCall(token, { gameNo, homeScore: Number(s.h), awayScore: Number(s.a) });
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
            <div className="flex items-center gap-2">
              <input className="input w-16" type="number" min={0} max={25} inputMode="numeric" aria-label={`${tie.homeName} score`} value={scores[g.gameNo]?.h ?? ''} onChange={(e) => setScores((x) => ({ ...x, [g.gameNo]: { h: e.target.value, a: x[g.gameNo]?.a ?? '' } }))} />
              <span>-</span>
              <input className="input w-16" type="number" min={0} max={25} inputMode="numeric" aria-label={`${tie.awayName} score`} value={scores[g.gameNo]?.a ?? ''} onChange={(e) => setScores((x) => ({ ...x, [g.gameNo]: { h: x[g.gameNo]?.h ?? '', a: e.target.value } }))} />
              <button className="btn btn-primary" type="button" disabled={busy !== null || !scores[g.gameNo]?.h || !scores[g.gameNo]?.a} onClick={() => void save(g.gameNo)}>Save game</button>
            </div>
          )}
        </div>
      ))}
      {error ? <p className="error" role="alert">{error}</p> : null}
    </div>
  );
}
