import { useEffect, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { settleTieGame, tieLevel, tieScore } from '@chabuka/shared';
import type { TieGameView, TieView } from '@chabuka/shared';
import ScoreInput from '../ScoreInput';
import { Button, Card } from '../ui';
import type { FrameTap, GameScore } from '../../lib/ties';
import { Check } from './parts';

// Scoring a team match as it is played, on a phone or at the table: the game being played, the two names, and one tap
// for whoever won the frame. When the game is over the next one comes up by itself.

type Side = 'home' | 'away';
export const sideNames = (tie: TieView, g: TieGameView): [string, string] => [g.home.map((p) => p.name).join(' & ') || tie.homeName, g.away.map((p) => p.name).join(' & ') || tie.awayName];
const rest = (tie: TieView, g: TieGameView) => tie.games.filter((x) => x.gameNo !== g.gameNo);

/** Why a score can't stand for this game, or null. */
export function scoreProblem(tie: TieView, g: TieGameView, homeScore: number, awayScore: number): string | null {
  const out = settleTieGame(rest(tie, g), { homeScore, awayScore, raceTo: g.raceTo }, tie.rules);
  return out.ok ? null : out.reason;
}

/** The match score if this were how the game ended, when that ends the match. */
function endsMatch(tie: TieView, g: TieGameView, homeScore: number, awayScore: number): { home: number; away: number } | null {
  const out = settleTieGame(rest(tie, g), { homeScore, awayScore, raceTo: g.raceTo }, tie.rules);
  if (!out.ok) return null;
  const score = tieScore([...rest(tie, g), { homeScore, awayScore, winner: out.winner, status: 'finished' }], tie.rules);
  return score.complete && !tieLevel(score, tie.rules, tie.knockout) ? score : null;
}

export interface ScorerActions {
  onFrame: (tap: FrameTap) => void;
  onGame: (game: GameScore) => void;
  onUndo: () => void;
  onDecider: (raceTo: number) => void;
}

export default function TieScorer({ tie, busy, onFrame, onGame, onUndo, onDecider }: { tie: TieView; busy: boolean } & ScorerActions) {
  const open = tie.games.filter((g) => (g.status === 'scheduled' || g.status === 'live') && !g.notNeeded);
  const next = open.find((g) => g.status === 'live') ?? open[0];
  const [chosen, setChosen] = useState<number | null>(null);
  const [typing, setTyping] = useState(false);
  const [runout, setRunout] = useState(false);
  const [asking, setAsking] = useState<Side | null>(null);
  const g = open.find((x) => x.gameNo === chosen) ?? next;
  const scored = tie.games.some((x) => x.status === 'live' || x.status === 'finished');
  const at = g ? `${g.gameNo}:${g.homeScore}-${g.awayScore}` : '';
  // A new frame or game starts clean, whoever scored the last one.
  useEffect(() => {
    setAsking(null);
    setRunout(false);
  }, [at]);
  useEffect(() => setTyping(false), [g?.gameNo]);

  const undo = scored && !tie.finished ? (
    <Button size="sm" variant="ghost" icon={<Undo2 size={16} />} disabled={busy} onClick={onUndo}>Undo the last one</Button>
  ) : null;

  if (tie.finished) return null;
  if (tie.needsDecider) return <Decider key={tie.games.length} raceTo={tie.games.at(-1)?.raceTo ?? 1} busy={busy} onDecider={onDecider} undo={undo} />;
  if (!g) return undo ? <div>{undo}</div> : null;

  const names = sideNames(tie, g);
  const tap = (side: Side) => {
    const h = g.homeScore + (side === 'home' ? 1 : 0);
    const a = g.awayScore + (side === 'away' ? 1 : 0);
    if (asking !== side && endsMatch(tie, g, h, a)) setAsking(side);
    else onFrame({ gameNo: g.gameNo, side, ...(runout ? { runout: true } : {}), seen: { home: g.homeScore, away: g.awayScore } });
  };
  const final = asking ? endsMatch(tie, g, g.homeScore + (asking === 'home' ? 1 : 0), g.awayScore + (asking === 'away' ? 1 : 0)) : null;

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-[15px]">Game {g.gameNo} of {tie.games.length}</strong>
        <span className="text-[13px] text-muted">{[g.game, g.raceTo > 1 ? `first to ${g.raceTo}` : null].filter(Boolean).join(', ')}</span>
      </div>
      {typing ? (
        <ScoreEntry key={g.gameNo} tie={tie} g={g} busy={busy} onSave={onGame} />
      ) : final && asking ? (
        <div className="flex flex-col gap-3" role="alertdialog" aria-label="End the match">
          <p className="m-0 text-[16px]">
            That ends the match: <strong>{tie.homeName} <span className="whitespace-nowrap">{final.home}-{final.away}</span> {tie.awayName}</strong>
          </p>
          <Button variant="primary" size="lg" disabled={busy} onClick={() => tap(asking)}>Yes, {names[asking === 'home' ? 0 : 1]} won it</Button>
          <Button disabled={busy} onClick={() => setAsking(null)}>Not yet</Button>
        </div>
      ) : (
        <>
          <p className="m-0 text-[13px] text-muted">{g.raceTo > 1 ? 'Tap who won the frame.' : 'Tap who won.'}</p>
          <div className="grid grid-cols-2 gap-2">
            {(['home', 'away'] as const).map((side, i) => (
              <button
                key={side}
                type="button"
                disabled={busy}
                aria-label={`${names[i]} won`}
                onClick={() => tap(side)}
                className="flex min-h-32 min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border-2 border-line-strong bg-surface px-2 py-4 text-ink disabled:opacity-60"
              >
                <span className="line-clamp-2 max-w-full break-words text-center text-[17px] font-extrabold leading-tight">{names[i]}</span>
                {names[i] !== (side === 'home' ? tie.homeName : tie.awayName) ? <span className="max-w-full truncate text-[13px] text-muted">{side === 'home' ? tie.homeName : tie.awayName}</span> : null}
                {g.raceTo > 1 ? <span className="tnum text-[34px] font-black leading-none">{side === 'home' ? g.homeScore : g.awayScore}</span> : null}
              </button>
            ))}
          </div>
          <Check label="Run-out" on={runout} onChange={setRunout} />
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {undo}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setTyping((v) => !v)}>{typing ? 'Tap frames instead' : g.raceTo > 1 ? 'Type the score' : 'It wasn’t played'}</Button>
      </div>
      {open.length > 1 ? (
        <label className="flex items-center gap-2 text-[13px] text-muted">
          Playing
          <select className="h-11 min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 text-[15px] text-ink" value={g.gameNo} onChange={(e) => setChosen(Number(e.target.value))}>
            {open.map((x) => <option key={x.gameNo} value={x.gameNo}>{x.gameNo}. {sideNames(tie, x).join(' v ')}</option>)}
          </select>
        </label>
      ) : null}
    </Card>
  );
}

function Decider({ raceTo, busy, onDecider, undo }: { raceTo: number; busy: boolean; onDecider: (raceTo: number) => void; undo: React.ReactNode }) {
  const [to, setTo] = useState<number | null>(raceTo);
  return (
    <Card className="flex flex-col items-center gap-3 p-4">
      <strong className="text-[15px]">The match is level. Play a deciding game.</strong>
      <ScoreInput name="First to" unit="frames" max={25} value={to} onChange={setTo} disabled={busy} />
      <Button variant="primary" block disabled={busy || !to} onClick={() => onDecider(to!)}>Add the deciding game</Button>
      {undo}
    </Card>
  );
}

/** One game's score, typed or stepped, or given to one side because it was never played. */
export function ScoreEntry({ tie, g, busy, onSave }: { tie: TieView; g: TieGameView; busy: boolean; onSave: (game: GameScore) => void }) {
  const was = g.status === 'finished' ? ([g.homeScore, g.awayScore] as const) : null;
  const [h, setH] = useState<number | null>(was ? was[0] : g.homeScore || null);
  const [a, setA] = useState<number | null>(was ? was[1] : g.awayScore || null);
  const names = sideNames(tie, g);
  const filled = h !== null && a !== null;
  const problem = filled ? scoreProblem(tie, g, h, a) : null;
  const same = !!was && h === was[0] && a === was[1] && !g.forfeit;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2">
        <ScoreInput name={names[0]} unit="frames" max={g.raceTo} value={h} onChange={setH} disabled={busy} />
        <ScoreInput name={names[1]} unit="frames" max={g.raceTo} value={a} onChange={setA} disabled={busy} />
      </div>
      {problem ? <p className="m-0 text-[13px] text-muted">{problem}</p> : null}
      <Button variant="primary" disabled={busy || !filled || !!problem || same} onClick={() => onSave({ gameNo: g.gameNo, homeScore: h!, awayScore: a! })}>
        {was && filled && !same ? `Change ${was[0]}-${was[1]} to ${h}-${a}` : 'Save game'}
      </Button>
      <div className="flex flex-col gap-2 border-t border-line pt-3">
        <span className="text-[13px] text-muted">Not played? Give the game to one side. It won’t count on any player’s record.</span>
        <div className="grid grid-cols-2 gap-2">
          <Button size="sm" disabled={busy} onClick={() => onSave({ gameNo: g.gameNo, homeScore: g.raceTo, awayScore: 0, forfeit: true })}>{tie.homeName}</Button>
          <Button size="sm" disabled={busy} onClick={() => onSave({ gameNo: g.gameNo, homeScore: 0, awayScore: g.raceTo, forfeit: true })}>{tie.awayName}</Button>
        </div>
      </div>
    </div>
  );
}
