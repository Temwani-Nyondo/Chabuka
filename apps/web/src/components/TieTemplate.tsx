import { useState } from 'react';
import type { TieGame } from '@chabuka/shared';
import { Card } from './ui';
import { saveTieTemplate } from '../lib/ties';

// The organiser's list of games that make up one tie, for example a pool match between two clubs. Empty means a
// normal fixture scored as one result.
export default function TieTemplate({ token, competitionId, saved, onSaved }: { token: string; competitionId: string; saved: unknown; onSaved: () => void }) {
  const initial = Array.isArray(saved) ? (saved as TieGame[]) : [];
  const [games, setGames] = useState<TieGame[]>(initial);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (i: number, patch: Partial<TieGame>) => setGames((g) => g.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const save = async (value: TieGame[] | null) => {
    setBusy(true);
    setNote(null);
    try {
      await saveTieTemplate(token, competitionId, value);
      setNote('Saved.');
      onSaved();
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="grid gap-3 p-4">
      <p className="m-0 text-[13px] text-muted">Make each match a set of games, such as an 8-ball race, a 9-ball race and a doubles game. The match score is the games each team wins. Leave it empty for ordinary single-result matches.</p>
      {games.map((g, i) => (
        <div key={i} className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-2">
          <input className="input" aria-label="Game name" value={g.label} placeholder="8-ball singles" maxLength={40} onChange={(e) => set(i, { label: e.target.value })} />
          <select className="input" aria-label="Players" value={g.players} onChange={(e) => set(i, { players: Number(e.target.value) === 2 ? 2 : 1 })}>
            <option value={1}>Singles</option>
            <option value={2}>Doubles</option>
          </select>
          <label className="flex items-center gap-1 text-[13px]">Race to
            <input className="input w-14" inputMode="numeric" value={g.raceTo} onChange={(e) => set(i, { raceTo: Math.max(1, Math.min(25, Number(e.target.value.replace(/\D/g, '')) || 1)) })} />
          </label>
          <button type="button" className="btn btn-ghost" onClick={() => setGames((x) => x.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <div className="actions-row">
        <button type="button" className="btn btn-ghost" disabled={games.length >= 9} onClick={() => setGames((g) => [...g, { label: '', players: 1, raceTo: 5 }])}>Add a game</button>
        <button type="button" className="btn btn-primary" disabled={busy || games.some((g) => !g.label.trim())} onClick={() => void save(games.length ? games.map((g) => ({ ...g, label: g.label.trim() })) : null)}>Save games</button>
      </div>
      {note ? <p className="m-0 text-[13px] text-muted" role="status">{note}</p> : null}
    </Card>
  );
}
