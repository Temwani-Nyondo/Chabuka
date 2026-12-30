import GameHistory from '../components/GameHistory';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import MatchFoundOverlay from '../components/MatchFoundOverlay';
import { sportBackdrop } from '../components/ui/sport';
import { averageFrameMs } from '@chabuka/shared';
import type { FramesState } from '@chabuka/shared';
import { Card, ResultPill, PageSkeleton } from '../components/ui';
import { Lineups, ScoreFace, Timeline } from '../components/scoreboard/ScoreFace';
import StreamEmbed from '../components/StreamEmbed';
import TiePanel from '../components/tie/TiePanel';
import { useAuth } from '../auth/AuthContext';
import { VersusHeader } from '../components/match/VersusHeader';
import { fetchMatchCentre } from '../lib/matchCentre';
import type { CentreSide, MatchCentre } from '../lib/matchCentre';
import { useLiveBoard, useServerNow } from '../lib/scoreboard';

// One match, told as a story: the versus header, the live score (frames for cue sports, the timeline for team sports),
// how each side got here, and the head to head. Public: anyone with the link can follow it.

export default function MatchCentrePage() {
  const { kind = '', id = '' } = useParams();
  const [m, setM] = useState<MatchCentre | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [params] = useSearchParams();
  const { session } = useAuth();
  const [called, setCalled] = useState(params.get('called') === '1');

  useEffect(() => {
    let stop = false;
    const load = () =>
      fetchMatchCentre(kind, id)
        .then((r) => {
          if (!stop) setM(r);
        })
        .catch((e: unknown) => {
          if (!stop) setError(e instanceof Error ? e.message : 'Could not load this match.');
        });
    void load();
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 12_000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [kind, id]);

  const { bundle, state, offset } = useLiveBoard(m?.shareCode ?? undefined);
  const now = useServerNow(offset, state?.kind === 'periods' && state.status === 'live');

  if (error && !m) {
    return (
      <div className="page">
        <h1>Match</h1>
        <p className="error">{error}</p>
        <Link className="btn" to="/">Chabuka home</Link>
      </div>
    );
  }
  if (!m) return <PageSkeleton />;

  // While it is played the scoreboard has the score; once there is a result, the result is the score.
  const framesState = state?.kind === 'frames' ? (state as FramesState) : null;
  const finished = m.status === 'finished';
  const scoring = !finished && state && state.status !== 'setup' ? state : null;
  const scoreA = scoring ? scoring.score.home : m.scoreA;
  const scoreB = scoring ? scoring.score.away : m.scoreB;
  const winnerSide = m.winner;
  const live = m.live && !finished;
  const kicker = [m.competition, m.roundLabel, m.matchNo != null ? `Match ${m.matchNo}` : null].filter(Boolean).join(' · ');
  const share = async () => {
    const url = window.location.href;
    const text = `${m.a.name} ${scoreA ?? ''}${scoreA != null ? '-' : 'vs '}${scoreB ?? ''} ${m.b.name}`.trim();
    try {
      if (navigator.share) await navigator.share({ title: text, text, url });
      else {
        await navigator.clipboard?.writeText(url);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }
    } catch {
      /* cancelled */
    }
  };

  return (
    <div className="page grid content-start gap-4">
      {called && m.court && !finished ? <MatchFoundOverlay home={m.a.name} away={m.b.name} court={m.court} backdrop={sportBackdrop(m.sport)} onClose={() => setCalled(false)} /> : null}
      <Link to={m.kind === 'pool' ? `/pool/${m.competitionId}` : `/competitions/${m.competitionId}`} className="text-[13px] font-semibold text-muted">
        ← {m.competition}
      </Link>
      <VersusHeader
        sport={m.sport}
        a={m.a}
        b={m.b}
        idA={`${m.id}-a`}
        idB={`${m.id}-b`}
        scoreA={scoreA}
        scoreB={scoreB}
        winner={winnerSide}
        live={live}
        kicker={kicker}
        court={m.court}
        raceTo={m.raceTo}
      />
      {m.startA || m.startB ? <p className="m-0 text-center text-[14px] text-muted">{m.startA ? `${m.a.name} starts on ${m.startA}` : `${m.b.name} starts on ${m.startB}`}</p> : null}

      {m.streamUrl && !finished ? <StreamEmbed url={m.streamUrl} /> : null}

      {finished && winnerSide ? (
        <Card className="p-4 text-center">
          <p className="text-[12px] font-bold uppercase tracking-wide text-muted">{m.roundLabel === 'Final' ? 'Champions' : 'Winner'}</p>
          <p className="mt-1 text-[22px] font-black">{winnerSide === 'a' ? m.a.name : m.b.name}</p>
          <p className="muted">
            {m.given === 'walkover' ? 'Walkover' : `${scoreA}-${scoreB}${m.given === 'retired' ? ', other player retired' : ''}`}
            {m.roundLabel && m.roundLabel !== 'Final' ? ` · through from ${m.roundLabel}` : ''}
          </p>
        </Card>
      ) : null}

      {m.kind === 'fixture' && session?.access_token ? <TiePanel token={session.access_token} fixtureId={m.id} onChanged={() => void fetchMatchCentre(kind, id).then(setM).catch(() => undefined)} /> : null}

      {framesState ? <FramesGrid state={framesState} a={m.a.name} b={m.b.name} /> : null}
      {bundle && state && state.kind !== 'frames' ? (
        <>
          <ScoreFace board={bundle.board} state={state} now={now} />
          <h2>Match events</h2>
          <Timeline board={bundle.board} state={state} roster={bundle.roster} />
          {bundle.roster.length > 0 ? (
            <>
              <h2>Line-ups</h2>
              <Lineups board={bundle.board} state={state} roster={bundle.roster} />
            </>
          ) : null}
        </>
      ) : null}

      {m.headToHead && m.headToHead.a + m.headToHead.b + m.headToHead.draws > 0 ? (
        <Card className="p-4">
          <p className="text-[12px] font-bold uppercase tracking-wide text-muted">Head to head</p>
          <p className="mt-1 text-[15px] font-bold">
            {m.a.name} {m.headToHead.a} · {m.headToHead.draws} drawn · {m.headToHead.b} {m.b.name}
          </p>
        </Card>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <Path side={m.a} />
        <Path side={m.b} />
      </div>

      {m.kind === 'fixture' && session?.access_token ? <GameHistory token={session.access_token} kind="fixture" id={m.id} /> : null}

      <div className="actions-row">
        <button className="btn" type="button" onClick={() => void share()}>{copied ? 'Link copied' : 'Share this match'}</button>
        {m.shareCode ? <Link className="btn btn-ghost" to={`/s/${m.shareCode}`}>Open the live scoreboard</Link> : null}
      </div>
    </div>
  );
}

function Path({ side }: { side: CentreSide }) {
  return (
    <Card className="p-4">
      <p className="text-[12px] font-bold uppercase tracking-wide text-muted">{side.name}: the way here</p>
      {side.path.length === 0 ? (
        <p className="muted mt-1 text-[13px]">First match of the event.</p>
      ) : (
        <ul className="mt-2 grid gap-1.5">
          {side.path.map((p, i) => (
            <li key={i} className="flex items-center gap-2 text-[14px]">
              <ResultPill r={p.won ? 'W' : 'L'} size={18} />
              <span className="min-w-0 flex-1 truncate">{p.opponent}</span>
              <span className="font-bold tabular-nums">{p.score}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const minutes = (ms: number | null) => (ms == null ? '-' : `${Math.max(1, Math.round(ms / 60000))} min`);

/** Cue sports: the frames one by one, a cue ball on whoever broke, and the numbers that matter. */
function FramesGrid({ state, a, b }: { state: FramesState; a: string; b: string }) {
  if (state.status === 'setup' && state.frames.length === 0) return null;
  const rows = [
    ['Frames', state.stats.home.frames, state.stats.away.frames],
    ['Break and win', state.stats.home.breakAndWins, state.stats.away.breakAndWins],
    ['Stolen frames', state.stats.home.stolen, state.stats.away.stolen],
    ['Run-outs', state.stats.home.runouts, state.stats.away.runouts],
  ] as const;
  return (
    <Card className="grid gap-3 p-4">
      <p className="text-[12px] font-bold uppercase tracking-wide text-muted">Frame by frame · race to {state.raceTo}</p>
      <ol className="grid gap-1.5">
        {state.frames.map((f) => (
          <li key={f.no} className="flex items-center gap-2 text-[14px]">
            <span className="w-14 text-[12px] font-bold text-muted">Frame {f.no}</span>
            <span className={`flex min-w-0 flex-1 items-center gap-1.5 ${f.winner === 'home' ? 'font-extrabold' : 'opacity-60'}`}>
              {f.breaker === 'home' ? <span className="sb-cue" aria-label="Broke" /> : null}
              <span className="truncate">{a}</span>
            </span>
            <span className={`flex min-w-0 flex-1 items-center justify-end gap-1.5 ${f.winner === 'away' ? 'font-extrabold' : 'opacity-60'}`}>
              <span className="truncate">{b}</span>
              {f.breaker === 'away' ? <span className="sb-cue" aria-label="Broke" /> : null}
            </span>
            {f.runout ? <span className="sb-frame-tag">Run-out</span> : null}
          </li>
        ))}
        {state.frames.length === 0 ? <li className="muted text-[13px]">No frames yet.</li> : null}
      </ol>
      {state.frames.length > 0 ? (
        <div className="grid gap-1 border-t border-line pt-3 text-[14px]">
          {rows.map(([label, x, y]) => (
            <div key={label} className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
              <span className="text-right font-bold tabular-nums">{x}</span>
              <span className="text-[12px] text-muted">{label}</span>
              <span className="font-bold tabular-nums">{y}</span>
            </div>
          ))}
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
            <span />
            <span className="text-[12px] text-muted">Average frame {minutes(averageFrameMs(state))}</span>
            <span />
          </div>
        </div>
      ) : null}
    </Card>
  );
}
