import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { continueCall, fetchTargetInfo, lastTouched } from '../lib/scoreboard';
import type { TargetInfo } from '../lib/scoreboard';
import ScoreInput, { scoreWords } from './ScoreInput';
import type { ScorePair } from './ScoreInput';
import { Badge, Button, ErrorNote, Segmented, Skeleton } from './ui';

// How a game gets its result, for every kind of game. A scoreboard that is running, or was left, speaks first: use its
// score, type a different one, or say the game was not finished. Changing a result shows the old score and the new one.

export interface ResultInput {
  home: number;
  away: number;
  /** Knockout game that ended level: who won on penalties. */
  winner: 'home' | 'away' | null;
  replace: boolean;
  endBoard: boolean;
}

interface Props {
  token: string;
  target: { matchId: string } | { fixtureId: string };
  home: string;
  away: string;
  sport?: string | null;
  /** The final score the game already has. */
  current?: { home: number; away: number; confirmed: boolean } | null;
  /** A score to start from, such as the other captain's report. */
  suggested?: { home: number; away: number; winner?: 'home' | 'away' | null } | null;
  /** A level score needs a winner. */
  knockout?: boolean;
  /** May enter a score of their own over the scoreboard's (the host or an organiser). */
  finalWord: boolean;
  busy: boolean;
  error: string | null;
  note?: ReactNode;
  saveLabel?: string;
  onSave: (r: ResultInput) => void;
  /** It was not finished: play it another day. */
  onPostpone?: () => void;
  /** It counts for nothing. */
  onNoResult?: () => void;
  /** It was played, nobody kept score. */
  onNoScore?: () => void;
  /** Take the result back. */
  onWithdraw?: () => void;
}

type Board = NonNullable<TargetInfo['board']>;

export default function ResultSheet(props: Props) {
  const { token, target, home, away, sport, current, suggested, knockout, finalWord, busy, error, note, onSave } = props;
  const navigate = useNavigate();
  const [board, setBoard] = useState<Board | null | undefined>(undefined);
  const [step, setStep] = useState<'board' | 'enter' | 'unfinished' | 'withdraw'>('enter');
  const start = current ?? suggested ?? null;
  const [score, setScore] = useState<ScorePair>({ home: start?.home ?? null, away: start?.away ?? null });
  const [winner, setWinner] = useState<'home' | 'away' | null>(suggested?.winner ?? null);
  const [continuing, setContinuing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const matchId = 'matchId' in target ? target.matchId : undefined;
  const fixtureId = 'fixtureId' in target ? target.fixtureId : undefined;
  const settled = !!current;

  const look = useCallback(async () => {
    const r = await fetchTargetInfo(token, fixtureId ? { fixtureId } : { matchId }).catch(() => null);
    const b = r?.board ?? null;
    return b && b.status !== 'setup' && b.care !== 'closed' ? b : null;
  }, [token, fixtureId, matchId]);

  // The scoreboard is asked again after a refusal: it may have been started or have moved on since this opened.
  const seen = useRef('');
  useEffect(() => {
    let stop = false;
    void look().then((b) => {
      if (stop) return;
      setBoard(b);
      const now = b ? `${b.homeScore}-${b.awayScore}` : '';
      if (b && !settled && now !== seen.current) setStep('board');
      seen.current = now;
    });
    return () => {
      stop = true;
    };
  }, [look, settled, error]);

  const words = scoreWords(sport);
  const save = (h: number, a: number) => onSave({ home: h, away: a, winner: knockout && h === a ? winner : null, replace: settled, endBoard: !!board && finalWord });

  if (board === undefined) return <Skeleton className="h-40" />;

  if (step === 'board' && board) {
    const level = board.homeScore === board.awayScore;
    const running = board.care === 'open' && board.status !== 'ended';
    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-col items-center gap-1 rounded-2xl bg-surface-2 px-4 py-4 text-center">
          <span className="text-[13px] font-semibold text-muted">{running ? 'The scoreboard is running now' : board.status === 'ended' ? 'The scoreboard finished at' : 'The scoreboard stopped at'}</span>
          <span className="tnum text-[36px] font-extrabold leading-tight">
            {board.homeScore}–{board.awayScore}
          </span>
          <span className="text-[13px] text-muted">
            {board.homeName} v {board.awayName}
          </span>
          {board.lastEventAt && !running ? <span className="text-[13px] text-muted">Last scored {lastTouched(board.lastEventAt)}</span> : null}
        </div>
        <ErrorNote>{error ?? localError}</ErrorNote>
        <Button
          variant="primary"
          size="lg"
          block
          disabled={busy}
          onClick={() => {
            if (knockout && level) {
              setScore({ home: board.homeScore, away: board.awayScore });
              setStep('enter');
            } else save(board.homeScore, board.awayScore);
          }}
        >
          {busy ? 'Saving…' : `Use ${board.homeScore}–${board.awayScore}`}
        </Button>
        {finalWord ? (
          <Button size="lg" block disabled={busy} onClick={() => setStep('enter')}>
            Enter a different score
          </Button>
        ) : (
          <p className="m-0 text-[13px] text-muted">If that is wrong, ask the organiser to enter the right score.</p>
        )}
        {board.canManage && board.status !== 'ended' && (running || board.care === 'quiet') ? (
          running ? (
            <Link to={`/scoreboard/${board.id}/control`} className="py-2 text-center text-[14px] font-semibold text-brand-text">
              Still playing? Go to the scoreboard
            </Link>
          ) : (
            <Button
              variant="ghost"
              block
              disabled={busy || continuing}
              onClick={() => {
                setContinuing(true);
                setLocalError(null);
                continueCall(token, board.id)
                  .then(() => navigate(`/scoreboard/${board.id}/control`))
                  .catch((e: unknown) => setLocalError(e instanceof Error ? e.message : 'Could not carry on with this game.'))
                  .finally(() => setContinuing(false));
              }}
            >
              Still playing? Continue scoring
            </Button>
          )
        ) : null}
        {!running && (props.onPostpone || props.onNoResult) ? (
          <Button variant="ghost" block disabled={busy} onClick={() => setStep('unfinished')}>
            It wasn’t finished
          </Button>
        ) : null}
      </div>
    );
  }

  if (step === 'unfinished') {
    return (
      <div className="flex flex-col gap-3">
        <p className="m-0 text-[14px]">What happens to this game now?</p>
        <ErrorNote>{error}</ErrorNote>
        {props.onPostpone ? (
          <Button size="lg" block disabled={busy} onClick={props.onPostpone}>
            We’ll play it another day
          </Button>
        ) : null}
        {props.onNoResult ? (
          <Button size="lg" block disabled={busy} onClick={props.onNoResult}>
            Close it with no result
          </Button>
        ) : null}
        <p className="m-0 text-[13px] text-muted">With no result it counts for nobody. You can still add a score later.</p>
        <Button variant="ghost" block disabled={busy} onClick={() => setStep(board ? 'board' : 'enter')}>
          Back
        </Button>
      </div>
    );
  }

  if (step === 'withdraw' && current) {
    return (
      <div className="flex flex-col gap-3">
        <p className="m-0 text-[14px]">
          Take back {current.home}–{current.away}? It comes out of the records, ratings and any table, and the game waits for a new result.
        </p>
        <ErrorNote>{error}</ErrorNote>
        <Button variant="danger" size="lg" block disabled={busy} onClick={props.onWithdraw}>
          {busy ? 'Saving…' : 'Take back the result'}
        </Button>
        <Button variant="ghost" block disabled={busy} onClick={() => setStep('enter')}>
          Keep it
        </Button>
      </div>
    );
  }

  const ready = score.home !== null && score.away !== null;
  const needsWinner = !!knockout && ready && score.home === score.away;
  const same = !!current && score.home === current.home && score.away === current.away;
  const label = !ready
    ? (props.saveLabel ?? 'Save final score')
    : current && !same
      ? `Change ${current.home}–${current.away} to ${score.home}–${score.away}`
      : current && !current.confirmed
        ? `Confirm ${current.home}–${current.away}`
        : (props.saveLabel ?? 'Save final score');
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save(score.home!, score.away!);
      }}
    >
      {current ? (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-surface-2 px-3.5 py-2.5 text-[14px]">
          <span className="text-muted">Result now</span>
          <span className="flex items-center gap-2">
            {!current.confirmed ? <Badge tone="hl">From the scoreboard, not confirmed</Badge> : null}
            <strong className="tnum">
              {current.home}–{current.away}
            </strong>
          </span>
        </div>
      ) : null}
      {board && !current ? (
        <p className="m-0 text-[13px] text-muted">
          The scoreboard says {board.homeScore}–{board.awayScore}. Saving a score here closes it.
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <ScoreInput name={home} unit={words.unit} value={score.home} onChange={(n) => setScore((s) => ({ ...s, home: n }))} disabled={busy} />
        <ScoreInput name={away} unit={words.unit} value={score.away} onChange={(n) => setScore((s) => ({ ...s, away: n }))} disabled={busy} />
      </div>
      {words.hint ? <p className="m-0 text-center text-[13px] text-muted">{words.hint}</p> : null}
      {needsWinner ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-semibold">Level after full time: who won on penalties?</span>
          <Segmented
            label="Penalty winner"
            value={winner ?? ''}
            onChange={(v) => setWinner((v || null) as 'home' | 'away' | null)}
            options={[
              { value: 'home', label: home },
              { value: 'away', label: away },
            ]}
          />
        </div>
      ) : null}
      {note ? <p className="m-0 text-[13px] text-muted">{note}</p> : null}
      <ErrorNote>{error}</ErrorNote>
      <Button type="submit" variant="primary" size="lg" block disabled={busy || !ready || (needsWinner && !winner) || (same && !needsWinner && !!current?.confirmed)}>
        {busy ? 'Saving…' : label}
      </Button>
      {!current && board ? (
        <Button variant="ghost" block disabled={busy} onClick={() => setStep('board')}>
          Back to the scoreboard’s score
        </Button>
      ) : null}
      {!current && !board && props.onNoScore ? (
        <Button variant="ghost" block disabled={busy} onClick={props.onNoScore}>
          Played, but nobody kept score
        </Button>
      ) : null}
      {!current && !board && (props.onPostpone || props.onNoResult) ? (
        <Button variant="ghost" block disabled={busy} onClick={() => setStep('unfinished')}>
          It wasn’t played or finished
        </Button>
      ) : null}
      {current && props.onWithdraw ? (
        <Button variant="ghost" block disabled={busy} onClick={() => setStep('withdraw')}>
          Take back this result
        </Button>
      ) : null}
    </form>
  );
}
