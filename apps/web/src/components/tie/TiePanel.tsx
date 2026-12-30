import { useCallback, useEffect, useState } from 'react';
import type { TieGameView, TieView } from '@chabuka/shared';
import { Button, Card, ErrorNote, Section, Sheet, cx } from '../ui';
import { runAction } from '../../lib/api';
import * as api from '../../lib/ties';
import { fieldCls } from './parts';
import LineupCard from './LineupCard';
import MoveMatch, { matchTime } from './MoveMatch';
import TieScorer, { ScoreEntry } from './TieScorer';
import TieSheet from './TieSheet';

// A team match made of individual games, on the match page: the score so far, the line-ups, scoring as it is played or
// from a paper sheet, and every game. Everyone signed in can follow it; captains and the organiser get the tools.
export default function TiePanel({ token, fixtureId, onChanged }: { token: string; fixtureId: string; onChanged?: () => void }) {
  const [tie, setTie] = useState<TieView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [correcting, setCorrecting] = useState<number | null>(null);
  const [sheet, setSheet] = useState(false);
  const [fixing, setFixing] = useState(false);
  const load = useCallback(() => api.fetchTie(token, fixtureId).then(setTie).catch(() => undefined), [token, fixtureId]);
  useEffect(() => {
    void load();
    // Someone else may be scoring it at the table.
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 12_000);
    return () => window.clearInterval(t);
  }, [load]);
  if (!tie) return null;

  const run = async (fn: () => Promise<unknown>, done?: string): Promise<boolean> => {
    setBusy(true);
    setNote(null);
    setError(null);
    try {
      const out = (await fn()) as { state?: string; note?: string } | undefined;
      if (out?.note ?? done) setNote(out?.note ?? done ?? null);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
      return false;
    } finally {
      // Read again even when it was refused: a refusal usually means someone else got there first.
      await load();
      setBusy(false);
      onChanged?.();
    }
  };

  const picking = (side: 'home' | 'away') => tie.canPick[side] && (tie.size > 0 || tie.rules.hidden);
  const waiting = tie.reported;
  const canConfirm = !!waiting && !!tie.mine && tie.mine !== waiting.side;
  const scorable = tie.canScore && !tie.early && !tie.finished && !waiting && (tie.revealed || !!tie.canCorrect);
  const left = tie.games.filter((g) => g.status === 'scheduled' || g.status === 'live');
  const begun = left.length < tie.games.length || left.some((g) => g.status === 'live');

  // Once the match can be scored, that comes first.
  const ready = begun || (tie.lineups.home.in && tie.lineups.away.in);
  const named = tie.size === 0 || begun || tie.games.some((g) => g.home.length || g.away.length);
  const lineups = !tie.finished && (tie.size > 0 || tie.rules.hidden) && (picking('home') || picking('away') || tie.lineups.home.in || tie.lineups.away.in) ? (
        <Section title="Line-ups">
          <div className="grid gap-3 sm:grid-cols-2">
            {(['home', 'away'] as const).map((side) => (
              <LineupCard
                key={side}
                tie={tie}
                side={side}
                busy={busy}
                onSubmit={(body) => run(() => api.submitLineup(token, { fixtureId, side, ...body }), 'Your line-up is in.')}
                onSwap={(out, into) => run(() => api.substitute(token, { fixtureId, side, out, in: into }), 'Swapped.')}
              />
            ))}
          </div>
        </Section>
      ) : null;
  const scoring = scorable ? (
        <Section title="Score it">
          <TieScorer
            tie={tie}
            busy={busy}
            onFrame={(tap) => void run(() => api.recordTieFrame(token, fixtureId, tap))}
            onGame={(game) => void run(() => api.recordTieGame(token, fixtureId, game))}
            onUndo={() => void run(() => api.undoTie(token, fixtureId))}
            onDecider={(raceTo) => void run(() => api.addDecider(token, fixtureId, raceTo))}
          />
          {left.length > 1 && !tie.needsDecider ? <Button className="self-start" onClick={() => setSheet(true)}>Enter the whole sheet</Button> : null}
        </Section>
      ) : tie.canScore && !tie.finished && tie.early && tie.startsAt ? (
        <p className="m-0 text-[14px] text-muted">This match is on {matchTime(tie.startsAt)}. Scoring opens on the day.</p>
      ) : tie.canScore && !tie.finished && !tie.revealed ? (
        <p className="m-0 text-[14px] text-muted">Scoring opens when both line-ups are in.</p>
      ) : null;

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-2 p-4 text-center">
        <p className="tnum m-0 text-[20px] font-black">{tie.homeName} <span className="whitespace-nowrap">{tie.homeGames}-{tie.awayGames}</span> {tie.awayName}</p>
        {tie.startsAt && !tie.finished ? <p className="m-0 text-[14px]">{matchTime(tie.startsAt)}</p> : null}
        <p className="m-0 text-[13px] text-muted">
          {[tie.rules.target ? `First to ${tie.rules.target}` : `${tie.games.length} games`, tie.rules.count === 'frames' ? 'every frame counts' : null].filter(Boolean).join(', ')}
        </p>
        {waiting ? (
          <div className="flex flex-col gap-2 border-t border-line pt-3">
            <p className="m-0 text-[14px]">{waiting.side === 'home' ? tie.homeName : tie.awayName} sent in {waiting.home}-{waiting.away}. {canConfirm ? 'Is that right?' : 'The other captain confirms it.'}</p>
            {canConfirm ? (
              <Button variant="primary" disabled={busy} onClick={() => void run(() => runAction('confirm_result', { fixtureId }, token), 'Result confirmed.')}>Confirm {waiting.home}-{waiting.away}</Button>
            ) : tie.mine === waiting.side ? (
              <Button size="sm" className="self-center" disabled={busy} onClick={() => void run(() => api.undoTie(token, fixtureId))}>Undo the last game</Button>
            ) : null}
          </div>
        ) : null}
        {note && !waiting ? <p className="m-0 text-[14px]" role="status">{note}</p> : null}
        <ErrorNote>{error}</ErrorNote>
      </Card>

      {!tie.finished && !begun && (tie.rules.moves || tie.move) ? (
        <MoveMatch token={token} fixtureId={fixtureId} move={tie.move} mine={tie.mine} organiser={!!tie.canCorrect} homeName={tie.homeName} awayName={tie.awayName} onChanged={() => { void load(); onChanged?.(); }} />
      ) : null}

      {ready ? scoring : lineups}
      {ready ? lineups : scoring}

      {named ? <Section title="Games">
        <Card className="overflow-hidden">
          {tie.games.map((g, i) => (
            <div key={g.gameNo}>
              {(tie.size > 0 || g.decider) && g.label !== tie.games[i - 1]?.label ? <p className="m-0 border-t border-line bg-surface-2 px-3.5 py-1.5 text-[12px] font-bold text-muted">{g.label}</p> : null}
              <GameRow g={g} tie={tie}>
                {tie.size === 0 && !tie.rules.hidden ? <Pickers tie={tie} g={g} busy={busy} onPick={(side, players) => void run(() => api.saveTieLineup(token, fixtureId, g.gameNo, side, players))} /> : null}
                {(tie.size > 0 || tie.rules.hidden) && g.decider ? <Pickers tie={tie} g={g} busy={busy} onPick={(side, players) => void run(() => api.saveTieLineup(token, fixtureId, g.gameNo, side, players))} /> : null}
                {fixing && g.status === 'finished' ? (
                  correcting === g.gameNo ? (
                    <ScoreEntry tie={tie} g={g} busy={busy} onSave={(game) => void run(() => api.recordTieGame(token, fixtureId, game)).then((ok) => ok && setCorrecting(null))} />
                  ) : (
                    <button type="button" className="min-h-11 cursor-pointer self-start border-0 bg-transparent p-0 text-[13px] text-muted underline" onClick={() => setCorrecting(g.gameNo)}>Change this score</button>
                  )
                ) : null}
              </GameRow>
            </div>
          ))}
        </Card>
        {tie.canCorrect && tie.games.some((g) => g.status === 'finished') ? (
          <Button size="sm" className="self-start" onClick={() => { setFixing((v) => !v); setCorrecting(null); }}>{fixing ? 'Done correcting' : 'Correct a game'}</Button>
        ) : null}
      </Section> : null}

      <Sheet open={sheet} onClose={() => setSheet(false)} title="The whole match" wide>
        {sheet ? <TieSheet tie={tie} busy={busy} error={error} onSave={(games) => void run(() => api.recordTieSheet(token, fixtureId, games)).then((ok) => ok && setSheet(false))} /> : null}
      </Sheet>
    </div>
  );
}

function GameRow({ g, tie, children }: { g: TieGameView; tie: TieView; children?: React.ReactNode }) {
  const shown = g.status === 'finished' || g.status === 'live';
  const name = (side: 'home' | 'away') => g[side].map((p) => p.name).join(' & ') || (tie.size ? 'Nobody yet' : 'To be picked');
  const cls = (side: 'home' | 'away') => cx('min-w-0 break-words', g.winner === side ? 'font-extrabold' : g.winner ? 'text-muted' : '');
  return (
    <div className="flex flex-col gap-2 border-t border-line px-3.5 py-2.5">
      {tie.size === 0 && !g.decider ? (
        <span className="flex items-baseline justify-between gap-2 text-[13px] text-muted">
          <strong className="text-ink">{g.gameNo}. {g.label}</strong>
          {[g.game, `First to ${g.raceTo}`].filter(Boolean).join(', ')}
        </span>
      ) : null}
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 text-[14px]">
        <span className={cls('home')}>{name('home')}</span>
        <span className="tnum text-center font-black">{shown ? `${g.homeScore}-${g.awayScore}` : 'v'}</span>
        <span className={cx('text-right', cls('away'))}>{name('away')}</span>
      </div>
      {g.forfeit ? <span className="text-[12px] text-muted">Given, not played.</span> : g.notNeeded ? <span className="text-[12px] text-muted">Not needed.</span> : null}
      {children}
    </div>
  );
}

/** Players picked game by game: when the organiser has not numbered the line-up, and for a deciding game. */
function Pickers({ tie, g, busy, onPick }: { tie: TieView; g: TieGameView; busy: boolean; onPick: (side: 'home' | 'away', players: string[]) => void }) {
  if (g.status === 'finished' || g.notNeeded || tie.finished || (!tie.canPick.home && !tie.canPick.away)) return null;
  return (
    <div className="grid grid-cols-2 gap-2">
      {(['home', 'away'] as const).map((side) => (
        <span key={side} className="flex min-w-0 flex-col gap-1.5">
          {tie.canPick[side]
            ? Array.from({ length: g.players }, (_, i) => (
                <select
                  key={i}
                  className={fieldCls}
                  aria-label={`${side === 'home' ? tie.homeName : tie.awayName} player ${i + 1}, game ${g.gameNo}`}
                  disabled={busy}
                  value={g[side][i]?.id ?? ''}
                  onChange={(e) => {
                    const next = g[side].map((p) => p.id);
                    next[i] = e.target.value;
                    onPick(side, [...new Set(next.filter(Boolean))]);
                  }}
                >
                  <option value="">Pick a player</option>
                  {tie.roster[side].map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              ))
            : null}
        </span>
      ))}
    </div>
  );
}
