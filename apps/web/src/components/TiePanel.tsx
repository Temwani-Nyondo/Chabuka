import { useCallback, useEffect, useState } from 'react';
import type { TieGameView, TieView } from '@chabuka/shared';
import ScoreInput from './ScoreInput';
import { Card } from './ui';
import { fetchTie, recordTieGame, saveTieLineup } from '../lib/ties';

// A team fixture made of individual games: who plays each game, the score of each, and the tie's score. Only the
// captains and the organiser see the pickers; everyone signed in sees the games.
export default function TiePanel({ token, fixtureId, onChanged }: { token: string; fixtureId: string; onChanged?: () => void }) {
  const [tie, setTie] = useState<TieView | null | undefined>(undefined);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [correcting, setCorrecting] = useState<number | null>(null);
  const load = useCallback(() => {
    fetchTie(token, fixtureId).then(setTie).catch(() => setTie(null));
  }, [token, fixtureId]);
  useEffect(load, [load]);
  if (!tie) return null;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setNote(null);
    try {
      const r = await fn();
      const out = r as { state?: string; note?: string } | undefined;
      if (out?.note) setNote(out.note);
      load();
      if (out?.state && out.state !== 'game_saved') onChanged?.();
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };
  const pick = (g: TieGameView, side: 'home' | 'away', index: number, userId: string) => {
    const current = (side === 'home' ? g.home : g.away).map((p) => p.id);
    current[index] = userId;
    const next = current.filter(Boolean);
    void run(() => saveTieLineup(token, fixtureId, g.gameNo, side, [...new Set(next)]));
  };

  const picker = (g: TieGameView, side: 'home' | 'away') => {
    const chosen = side === 'home' ? g.home : g.away;
    if (!tie.canPick[side] || g.status === 'finished') return <span>{chosen.map((p) => p.name).join(' & ') || 'To be picked'}</span>;
    return (
      <span className="flex flex-wrap gap-1">
        {Array.from({ length: g.players }, (_, i) => (
          <select key={i} className="input" aria-label={`${side === 'home' ? tie.homeName : tie.awayName} player ${i + 1}`} disabled={busy} value={chosen[i]?.id ?? ''} onChange={(e) => pick(g, side, i, e.target.value)}>
            <option value="">Pick</option>
            {tie.roster[side].map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        ))}
      </span>
    );
  };

  return (
    <Card className="grid gap-3 p-4">
      <p className="m-0 text-[12px] font-bold uppercase tracking-wide text-muted">Individual games</p>
      <p className="m-0 text-[18px] font-black">{tie.homeName} {tie.homeGames} - {tie.awayGames} {tie.awayName}</p>
      <ol className="m-0 grid list-none gap-3 p-0">
        {tie.games.map((g) => (
          <li key={g.gameNo} className="grid gap-1.5 border-t border-line pt-3 first:border-t-0 first:pt-0">
            <div className="flex items-baseline justify-between gap-2">
              <strong>{g.gameNo}. {g.label}</strong>
              <span className="text-[12px] text-muted">Race to {g.raceTo}</span>
            </div>
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-[14px]">
              {picker(g, 'home')}
              <span className="font-black tabular-nums">{g.status === 'finished' ? `${g.homeScore}-${g.awayScore}` : 'v'}</span>
              <span className="text-right">{picker(g, 'away')}</span>
            </div>
            {tie.canScore && g.status !== 'finished' && !tie.finished ? <ScoreEntry raceTo={g.raceTo} names={[tie.homeName, tie.awayName]} busy={busy} onSave={(h, a) => void run(() => recordTieGame(token, fixtureId, g.gameNo, h, a))} /> : null}
            {tie.canCorrect && g.status === 'finished' ? (
              correcting === g.gameNo ? (
                <ScoreEntry
                  raceTo={g.raceTo}
                  names={[tie.homeName, tie.awayName]}
                  current={[g.homeScore ?? 0, g.awayScore ?? 0]}
                  busy={busy}
                  onSave={(h, a) => void run(() => recordTieGame(token, fixtureId, g.gameNo, h, a)).then(() => setCorrecting(null))}
                />
              ) : (
                <button type="button" className="cursor-pointer justify-self-start border-0 bg-transparent p-0 text-[13px] text-muted underline" onClick={() => setCorrecting(g.gameNo)}>
                  Correct this game
                </button>
              )
            ) : null}
          </li>
        ))}
      </ol>
      {note ? <p className="m-0 text-[13px] text-muted" role="status">{note}</p> : null}
    </Card>
  );
}

/** One game's score: typed or stepped, never past the race. */
export function ScoreEntry({ raceTo, names, current, busy, onSave }: { raceTo: number; names: [string, string]; current?: [number, number]; busy: boolean; onSave: (h: number, a: number) => void }) {
  const [h, setH] = useState<number | null>(current?.[0] ?? null);
  const [a, setA] = useState<number | null>(current?.[1] ?? null);
  const valid = h !== null && a !== null && ((h === raceTo && a < raceTo) || (a === raceTo && h < raceTo));
  const same = !!current && h === current[0] && a === current[1];
  return (
    <div className="grid gap-2">
      <div className="grid grid-cols-2 gap-2">
        <ScoreInput name={names[0]} unit="frames" max={raceTo} value={h} onChange={setH} disabled={busy} />
        <ScoreInput name={names[1]} unit="frames" max={raceTo} value={a} onChange={setA} disabled={busy} />
      </div>
      <button type="button" className="btn btn-primary" disabled={busy || !valid || same} onClick={() => onSave(h!, a!)}>
        {current && valid && !same ? `Change ${current[0]}-${current[1]} to ${h}-${a}` : 'Save game'}
      </button>
    </div>
  );
}
