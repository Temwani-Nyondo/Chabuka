import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BOARD_CONTINUE_MS, reduceScoreboard, rulesFor, timeoutLengthMs, validateScoreboardEvent } from '@chabuka/shared';
import type { PeriodsConfig, PeriodsState, RosterPlayer, ScoreSide, ScoreboardEventInput, ScoreboardEventRecord } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { Lineups, ScoreFace, Timeline, playerLabel } from '../components/scoreboard/ScoreFace';
import { supabase } from '../lib/supabase';
import {
  ScoreboardApiError,
  addPlayerCall,
  appointOfficialCall,
  appointTimekeeperCall,
  continueCall,
  COURT_PREFIX,
  fetchControlBoard,
  finishCall,
  lastTouched,
  movePlayerCall,
  postEventsCall,
  scoreboardUrl,
  setLineupCall,
  undoCall,
  useServerNow,
} from '../lib/scoreboard';
import type { ControlBundle } from '../lib/scoreboard';
import { fetchRuleBook } from '../lib/teamAdmin';
import type { RuleBookView } from '../lib/teamAdmin';
import { Segmented, PageSkeleton, RowsSkeleton } from '../components/ui';

type Role = 'score' | 'time' | 'rules';

type Picker =
  | { kind: 'goal'; side: ScoreSide; points: number; step: 'points' | 'scorer' | 'assist' | 'own'; playerId?: string }
  | { kind: 'sub'; side: ScoreSide; outId?: string }
  | { kind: 'card'; side: ScoreSide; playerId?: string }
  | { kind: 'foul'; side: ScoreSide; playerId?: string }
  | null;

const queueKey = (id: string) => `chabuka:sb-queue:${id}`;

function loadQueue(id: string): ScoreboardEventInput[] {
  try {
    const raw = window.localStorage.getItem(queueKey(id));
    return raw ? (JSON.parse(raw) as ScoreboardEventInput[]) : [];
  } catch {
    return [];
  }
}

function saveQueue(id: string, q: ScoreboardEventInput[]): void {
  try {
    if (q.length === 0) window.localStorage.removeItem(queueKey(id));
    else window.localStorage.setItem(queueKey(id), JSON.stringify(q));
  } catch {
    // Private mode: the queue just will not survive a refresh.
  }
}

// The scorekeeper's screen. Every tap becomes an event with its own id and is
// queued locally, so a dropped connection never loses a goal: the queue is sent
// in order, retried, and applied once.
export default function ScoreboardControlPage({ court }: { court?: { token: string; boardId: string; label: string } } = {}) {
  const params = useParams();
  const id = court?.boardId ?? params['id'];
  const { session, user } = useAuth();
  // At a court the code is the sign-in: the court token stands in for an account's token.
  const token = court ? COURT_PREFIX + court.token : session?.access_token;
  const [runout, setRunout] = useState(false);
  const [otherBreak, setOtherBreak] = useState(false);
  const [bundle, setBundle] = useState<ControlBundle | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pending, setPending] = useState<ScoreboardEventInput[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [picker, setPicker] = useState<Picker>(null);
  const pickerChanged = useRef(0);
  useEffect(() => {
    pickerChanged.current = Date.now();
  }, [picker === null]);
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [role, setRole] = useState<Role>('score');
  const roleChosen = useRef(false);
  // A timekeeper lands on the clock; everyone else on the score.
  useEffect(() => {
    if (!bundle || roleChosen.current) return;
    roleChosen.current = true;
    if (bundle.isTimekeeper && !bundle.isOfficial) setRole('time');
  }, [bundle]);
  const flushing = useRef(false);
  const pendingRef = useRef<ScoreboardEventInput[]>([]);
  pendingRef.current = pending;

  const reload = useCallback(async () => {
    if (!token || !id) return;
    try {
      const sentAt = Date.now();
      const data = await fetchControlBoard(token, id);
      setOffset(Math.round(data.board.serverNow - (sentAt + Date.now()) / 2));
      setBundle(data);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load the scoreboard.');
    }
  }, [token, id]);

  useEffect(() => {
    if (id) setPending(loadQueue(id));
    void reload();
  }, [id, reload]);

  useEffect(() => {
    if (!id) return;
    saveQueue(id, pending);
  }, [id, pending]);

  // Keep the screen fresh (appointments, line-up changes) when nothing is waiting to send.
  useEffect(() => {
    const t = window.setInterval(() => {
      if (pendingRef.current.length === 0) void reload();
    }, 15_000);
    return () => window.clearInterval(t);
  }, [reload]);

  // Send the queue in order. Network trouble keeps it and retries; a refused event is dropped with a message.
  const flush = useCallback(async () => {
    if (!token || !id || flushing.current || pendingRef.current.length === 0) return;
    flushing.current = true;
    try {
      while (pendingRef.current.length > 0) {
        const batch = pendingRef.current.slice(0, 20);
        try {
          const result = await postEventsCall(token, id, batch);
          setOffline(false);
          const handled = result.error ? result.error.index + 1 : batch.length;
          const done = new Set(batch.slice(0, handled).map((e) => e.clientId));
          setPending((q) => q.filter((e) => !done.has(e.clientId)));
          pendingRef.current = pendingRef.current.filter((e) => !done.has(e.clientId));
          if (result.error) setNotice(result.error.message);
          else if (result.late) {
            const r = result.late.result;
            setNotice(`This game ${r ? `already has its result (${r.home}-${r.away})` : 'is already settled'}. Your last taps are kept in its history but don’t change it. The host has been told if they would.`);
          }
        } catch (err) {
          if (err instanceof ScoreboardApiError && err.status > 0 && err.status < 500) {
            // Refused for good (not the official any more, game over...): drop the batch and say why.
            const done = new Set(batch.map((e) => e.clientId));
            setPending((q) => q.filter((e) => !done.has(e.clientId)));
            pendingRef.current = pendingRef.current.filter((e) => !done.has(e.clientId));
            setNotice(err.message);
          } else {
            setOffline(true);
            return;
          }
        }
      }
      await reload();
    } finally {
      flushing.current = false;
    }
  }, [token, id, reload]);

  useEffect(() => {
    if (pending.length === 0) return;
    void flush();
    if (!offline) return;
    const t = window.setInterval(() => void flush(), 3000);
    return () => window.clearInterval(t);
  }, [pending.length, offline, flush]);

  const roster: RosterPlayer[] = useMemo(
    () => (bundle?.roster ?? []).map((r) => ({ id: r.id, side: r.side, name: r.name, number: r.number, starter: r.starter })),
    [bundle?.roster],
  );

  // What the screen shows: the server's log plus the taps still waiting to be sent.
  const records: ScoreboardEventRecord[] = useMemo(() => {
    const base = bundle?.events ?? [];
    const top = base.reduce((m, e) => Math.max(m, e.seq), 0);
    return [...base, ...pending.map((e, i) => ({ ...e, seq: top + i + 1 }))];
  }, [bundle?.events, pending]);

  const state = useMemo(
    () => (bundle ? reduceScoreboard(bundle.board.config, roster, records) : null),
    [bundle, roster, records],
  );
  // The screen ticks while the clock runs, and during a timeout (its countdown).
  // What the server last said about this scoreboard; a tap still on its way means someone is scoring right now.
  const care = bundle && (bundle.board.care === 'closed' || pending.length === 0) ? bundle.board.care : 'open';
  const running = care === 'open' && state?.kind === 'periods' && (state.status === 'live' || !!(state as PeriodsState).timeout);
  const ticking = useServerNow(offset, running);
  // Nobody is tending it: the clock shows the time of the last tap, not the hours since.
  const now = care !== 'open' && bundle?.board.lastEventAt ? Math.min(ticking, new Date(bundle.board.lastEventAt).getTime()) : ticking;

  if (!user && !court) return null;
  if (loadError && !bundle) {
    return (
      <div className="page">
        <h1>Scoreboard</h1>
        <p className="error">{loadError}</p>
        {court ? null : <Link className="btn" to="/today">Back to Home</Link>}
      </div>
    );
  }
  if (!bundle || !state) return <PageSkeleton />;

  const { board } = bundle;
  const cfg = board.config;
  const canClock = bundle.isOfficial || bundle.isTimekeeper;
  const byId = new Map(bundle.roster.map((p) => [p.id, p]));
  const isOfficial = bundle.isOfficial;

  const emit = (partial: Omit<ScoreboardEventInput, 'clientId' | 'at'>): boolean => {
    const event: ScoreboardEventInput = { ...partial, clientId: crypto.randomUUID(), at: Math.round(Date.now() + offset) };
    const problem = validateScoreboardEvent(cfg, roster, state, event);
    if (problem) {
      setNotice(problem);
      return false;
    }
    setNotice(null);
    setPending((q) => [...q, event]);
    pendingRef.current = [...pendingRef.current, event];
    setPicker(null);
    return true;
  };

  const undo = () => {
    if (!token || !id) return;
    // The second half of a double tap on "Goal" lands here once the picker has moved the page: it is not an undo.
    if (picker || Date.now() - pickerChanged.current < 700) return;
    // A tap that has not been sent yet is simply taken back.
    if (pending.length > 0) {
      setPending((q) => q.slice(0, -1));
      pendingRef.current = pendingRef.current.slice(0, -1);
      setNotice(null);
      return;
    }
    setBusy(true);
    undoCall(token, id)
      .then(() => reload())
      .catch((err: unknown) => setNotice(err instanceof Error ? err.message : 'Could not undo.'))
      .finally(() => setBusy(false));
  };

  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    setNotice(null);
    fn()
      .then(() => reload())
      .catch((err: unknown) => setNotice(err instanceof Error ? err.message : 'Something went wrong.'))
      .finally(() => setBusy(false));
  };

  const periodsState = state.kind === 'periods' ? (state as PeriodsState) : null;
  const periodsCfg = cfg.kind === 'periods' ? (cfg as PeriodsConfig) : null;
  // What this sport's officiating has: cards and own goals (football), fouls (basketball), neither (netball).
  const rules = rulesFor(cfg.sport);
  const sideName = (s: ScoreSide) => (s === 'home' ? board.homeName : board.awayName);
  const onCourt = (side: ScoreSide) => (periodsState ? periodsState.onCourt[side] : []).map((pid) => byId.get(pid)).filter((p): p is NonNullable<typeof p> => !!p);
  const bench = (side: ScoreSide) =>
    bundle.roster.filter(
      (p) =>
        p.side === side &&
        !(periodsState?.onCourt[side] ?? []).includes(p.id) &&
        !(periodsState?.sentOff ?? []).includes(p.id) &&
        !(periodsState?.fouledOut ?? []).includes(p.id),
    );

  const pickList = (players: { id: string; side: ScoreSide; name: string; number: number | null }[], onPick: (pid: string) => void, extra?: { label: string; onClick: () => void }) => (
    <div className="sb-pick">
      {players.map((p) => (
        <button key={p.id} className="btn sb-pick-btn" type="button" onClick={() => onPick(p.id)}>
          {playerLabel(p as never)}
        </button>
      ))}
      {extra ? (
        <button className="btn btn-ghost sb-pick-btn" type="button" onClick={extra.onClick}>
          {extra.label}
        </button>
      ) : null}
      <button className="btn btn-ghost sb-pick-btn" type="button" onClick={() => setPicker(null)}>
        Cancel
      </button>
    </div>
  );

  const renderPicker = () => {
    if (!picker) return null;
    if (picker.kind === 'goal') {
      const { side } = picker;
      if (picker.step === 'points' && periodsCfg) {
        return (
          <div className="card sb-panel">
            <strong>Score for {sideName(side)}</strong>
            <div className="sb-pick">
              {periodsCfg.pointValues.map((v) => (
                <button key={v} className="btn btn-primary sb-pick-btn" type="button" onClick={() => setPicker({ ...picker, points: v, step: 'scorer' })}>
                  {v} {v === 1 ? 'point' : 'points'}
                </button>
              ))}
              <button className="btn btn-ghost sb-pick-btn" type="button" onClick={() => setPicker(null)}>Cancel</button>
            </div>
          </div>
        );
      }
      if (picker.step === 'scorer') {
        return (
          <div className="card sb-panel">
            <strong>Who scored for {sideName(side)}?</strong>
            {pickList(
              onCourt(side),
              (pid) => (rules.assists ? setPicker({ ...picker, playerId: pid, step: 'assist' }) : void emit({ type: 'goal', side, playerId: pid, points: picker.points })),
              { label: 'Unknown scorer', onClick: () => void emit({ type: 'goal', side, points: picker.points }) },
            )}
            {rules.ownGoal ? (
              <button className="btn btn-ghost" type="button" onClick={() => setPicker({ ...picker, step: 'own' })}>Own goal</button>
            ) : null}
          </div>
        );
      }
      if (picker.step === 'own') {
        const other: ScoreSide = side === 'home' ? 'away' : 'home';
        return (
          <div className="card sb-panel">
            <strong>Own goal by which {sideName(other)} player?</strong>
            {pickList(onCourt(other), (pid) => void emit({ type: 'goal', side, playerId: pid, ownGoal: true, points: picker.points }))}
          </div>
        );
      }
      return (
        <div className="card sb-panel">
          <strong>Assist for {playerLabel(byId.get(picker.playerId ?? ''))}?</strong>
          {pickList(
            onCourt(side).filter((p) => p.id !== picker.playerId),
            (pid) => void emit({ type: 'goal', side, playerId: picker.playerId, assistId: pid, points: picker.points }),
            { label: 'No assist', onClick: () => void emit({ type: 'goal', side, playerId: picker.playerId, points: picker.points }) },
          )}
        </div>
      );
    }
    if (picker.kind === 'sub') {
      const { side } = picker;
      if (!picker.outId) {
        return (
          <div className="card sb-panel">
            <strong>{sideName(side)}: who goes off?</strong>
            {pickList(onCourt(side), (pid) => setPicker({ ...picker, outId: pid }))}
          </div>
        );
      }
      return (
        <div className="card sb-panel">
          <strong>Who comes on for {playerLabel(byId.get(picker.outId))}?</strong>
          {pickList(bench(side), (pid) => void emit({ type: 'sub', side, outId: picker.outId, inId: pid }))}
        </div>
      );
    }
    if (picker.kind === 'foul') {
      const { side } = picker;
      if (!picker.playerId) {
        return (
          <div className="card sb-panel">
            <strong>{sideName(side)}: foul by whom?</strong>
            {pickList(onCourt(side), (pid) => setPicker({ ...picker, playerId: pid }), {
              label: 'Bench or coach (team foul)',
              onClick: () => void emit({ type: 'foul', side, foul: 'technical' }),
            })}
          </div>
        );
      }
      const count = periodsState?.stats[picker.playerId]?.fouls ?? 0;
      return (
        <div className="card sb-panel">
          <strong>Foul on {playerLabel(byId.get(picker.playerId))} ({count} so far)</strong>
          <div className="sb-pick">
            <button className="btn btn-primary sb-pick-btn" type="button" onClick={() => void emit({ type: 'foul', side, playerId: picker.playerId, foul: 'personal' })}>Personal</button>
            <button className="btn sb-pick-btn" type="button" onClick={() => void emit({ type: 'foul', side, playerId: picker.playerId, foul: 'technical' })}>Technical</button>
            <button className="btn sb-pick-btn" type="button" onClick={() => void emit({ type: 'foul', side, playerId: picker.playerId, foul: 'unsportsmanlike' })}>Unsportsmanlike</button>
            <button className="btn btn-ghost sb-pick-btn" type="button" onClick={() => setPicker(null)}>Cancel</button>
          </div>
        </div>
      );
    }
    const { side } = picker;
    if (!picker.playerId) {
      return (
        <div className="card sb-panel">
          <strong>{sideName(side)}: card for whom?</strong>
          {pickList(bundle.roster.filter((p) => p.side === side && !(periodsState?.sentOff ?? []).includes(p.id)), (pid) => setPicker({ ...picker, playerId: pid }))}
        </div>
      );
    }
    return (
      <div className="card sb-panel">
        <strong>Card for {playerLabel(byId.get(picker.playerId))}</strong>
        <div className="sb-pick">
          <button className="btn sb-pick-btn sb-yellow" type="button" onClick={() => void emit({ type: 'card', side, playerId: picker.playerId, card: 'yellow' })}>Yellow card</button>
          <button className="btn sb-pick-btn sb-red" type="button" onClick={() => void emit({ type: 'card', side, playerId: picker.playerId, card: 'red' })}>Red card</button>
          <button className="btn btn-ghost sb-pick-btn" type="button" onClick={() => setPicker(null)}>Cancel</button>
        </div>
      </div>
    );
  };

  const sideButtons = (label: string, make: (side: ScoreSide) => void, primary = false) => (
    <div className="sb-two">
      {(['home', 'away'] as const).map((side) => (
        <button key={side} className={`btn sb-big${primary ? ' btn-primary' : ''}`} type="button" onClick={() => make(side)}>
          {label} {sideName(side)}
        </button>
      ))}
    </div>
  );

  const periodWord = periodsCfg?.periods === 2 ? ((periodsState?.period ?? 1) === 1 ? 'first half' : 'second half') : (periodsCfg?.periodNames[(periodsState?.period ?? 1) - 1] ?? 'period');
  const activeTimeout = periodsState?.timeout ?? null;
  const timeoutLeftMs = activeTimeout && periodsCfg ? Math.max(0, timeoutLengthMs(periodsCfg) - (now - activeTimeout.startedAt)) : 0;
  const mmss = (ms: number) => {
    const sec = Math.ceil(ms / 1000);
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  };
  const timeoutsLeft = (side: ScoreSide) => (periodsCfg ? Math.max(0, periodsCfg.timeoutsPerSide - (periodsState?.timeouts[side] ?? 0)) : 0);

  /** Game controls: the clock, the timeout in progress and the end of the period. Never per team. */
  const gameBar = (withAbandon: boolean) => (
    <section className="sb-game" aria-label="Game controls">
      <div className="sb-game-head">
        <span className="sb-game-tag">Game</span>
        <span>{state.status === 'live' ? 'Clock running' : activeTimeout ? 'Timeout: clock stopped' : 'Clock stopped'}</span>
      </div>
      {activeTimeout ? (
        <div className={`sb-timeout${timeoutLeftMs === 0 ? ' sb-timeout-up' : ''}`} role="status" aria-live="polite">
          <span>
            Timeout called by <strong>{sideName(activeTimeout.side)}</strong>
          </span>
          <span className="sb-timeout-clock">{timeoutLeftMs > 0 ? mmss(timeoutLeftMs) : 'Time up'}</span>
        </div>
      ) : null}
      {state.status === 'live' ? (
        <button className="btn sb-big sb-clock-btn sb-clock-stop" type="button" onClick={() => void emit({ type: 'clock_pause' })}>
          Stop clock
        </button>
      ) : (
        <button className="btn btn-primary sb-big sb-clock-btn" type="button" onClick={() => void emit({ type: 'clock_resume' })}>
          {activeTimeout ? 'Resume play' : 'Start clock'}
        </button>
      )}
      <div className="sb-game-row">
        <button className="btn" type="button" onClick={() => void emit({ type: 'period_end' })}>
          End {periodWord}
        </button>
        {withAbandon ? (
          <button className="btn btn-ghost" type="button" onClick={() => void emit({ type: 'game_end' })}>
            Abandon game
          </button>
        ) : null}
      </div>
    </section>
  );

  const timeoutButton = (side: ScoreSide) => {
    if (!periodsCfg || periodsCfg.timeoutsPerSide === 0) return null;
    const mine = activeTimeout?.side === side;
    const left = timeoutsLeft(side);
    return (
      <button
        className={`btn sb-to-btn${mine ? ' sb-to-on' : ''}`}
        type="button"
        aria-pressed={mine}
        disabled={!!activeTimeout || left <= 0}
        onClick={() => void emit({ type: 'timeout', side })}
      >
        {mine ? 'Timeout running' : left <= 0 ? 'No timeouts left' : `Timeout · ${left} left`}
      </button>
    );
  };

  /** One column per team: everything in it belongs to that team. */
  const teamPanels = (full: boolean) => (
    <div className="sb-sides">
      {(['home', 'away'] as const).map((side) => {
        const fouls = periodsState?.teamFouls[Math.max(0, periodsState.period - 1)]?.[side] ?? 0;
        return (
          <section key={side} className={`sb-side sb-side-${side}`} aria-label={`${sideName(side)} controls`}>
            <h3 className="sb-side-name">{sideName(side)}</h3>
            {full ? (
              <>
                <button className="btn btn-primary sb-big" type="button" onClick={() => startGoal(side)}>{rules.scoreWord}</button>
                <button className="btn" type="button" onClick={() => setPicker({ kind: 'sub', side })}>Sub</button>
                {rules.cards ? <button className="btn" type="button" onClick={() => setPicker({ kind: 'card', side })}>Card</button> : null}
                {rules.fouls ? <button className="btn" type="button" onClick={() => setPicker({ kind: 'foul', side })}>Foul</button> : null}
                {rules.fouls ? (
                  <span className="sb-side-note">
                    Team fouls: {fouls}
                    {fouls >= rules.fouls.teamBonusAt ? ' (bonus)' : ''}
                  </span>
                ) : null}
              </>
            ) : null}
            {timeoutButton(side)}
          </section>
        );
      })}
    </div>
  );

  const startGoal = (side: ScoreSide) => {
    if (!periodsCfg) return;
    const single = periodsCfg.pointValues.length === 1;
    setPicker({ kind: 'goal', side, points: single ? (periodsCfg.pointValues[0] ?? 1) : 1, step: single ? 'scorer' : 'points' });
  };

  const controls = () => {
    if (!isOfficial || care !== 'open') return null;
    if (state.kind === 'frames') {
      if (state.status === 'ended') return null;
      if (state.status === 'setup') {
        return (
          <div className="card sb-panel">
            <strong>Who breaks the first frame?</strong>
            <p className="muted">Race to {state.raceTo}. Pick the player who won the lag, then start.</p>
            {sideButtons('Break:', (side) => void emit({ type: 'period_start', breaker: side }), true)}
          </div>
        );
      }
      const breaker: ScoreSide = otherBreak ? (state.nextBreaker === 'home' ? 'away' : 'home') : state.nextBreaker;
      const sendFrame = (side: ScoreSide) => {
        const ok = emit({ type: 'frame', side, ...(runout ? { runout: true } : {}), ...(otherBreak ? { breaker } : {}) });
        if (ok) {
          setRunout(false);
          setOtherBreak(false);
        }
      };
      return (
        <>
          <div className="sb-frames-head">
            <span className="sb-cue" aria-hidden="true" />
            <span>
              <strong>{sideName(breaker)}</strong> to break · frame {state.frames.length + 1}
            </span>
          </div>
          {sideButtons('Frame to', sendFrame, true)}
          <div className="sb-toggles">
            <label className="sb-toggle">
              <input type="checkbox" checked={runout} onChange={(e) => setRunout(e.target.checked)} /> Run-out (cleared the table)
            </label>
            <label className="sb-toggle">
              <input type="checkbox" checked={otherBreak} onChange={(e) => setOtherBreak(e.target.checked)} /> The other player broke
            </label>
          </div>
          <button className="btn btn-ghost" type="button" onClick={() => void emit({ type: 'game_end' })}>End match early</button>
        </>
      );
    }
    if (state.kind === 'racket') {
      if (state.status === 'setup') {
        return <button className="btn btn-primary sb-big" type="button" onClick={() => void emit({ type: 'period_start' })}>Start match</button>;
      }
      if (state.status === 'ended') return null;
      return (
        <>
          {sideButtons('Point to', (side) => void emit({ type: 'point', side }), true)}
          <button className="btn btn-ghost" type="button" onClick={() => void emit({ type: 'game_end' })}>End match early</button>
        </>
      );
    }
    switch (state.status) {
      case 'setup':
        return <button className="btn btn-primary sb-big" type="button" onClick={() => void emit({ type: 'period_start' })}>{rules.startWord}</button>;
      case 'break':
        return <button className="btn btn-primary sb-big" type="button" onClick={() => void emit({ type: 'period_start' })}>Start {periodsCfg?.periodNames[state.period] ?? 'next period'}</button>;
      case 'ended':
        return null;
      default:
        return (
          <>
            {gameBar(true)}
            {teamPanels(true)}
          </>
        );
    }
  };

  const clockControls = () => {
    if (care !== 'open') return null;
    if (!canClock) {
      return <p className="hint">The timekeeper or the scorekeeper runs the clock. You can follow it here.</p>;
    }
    if (state.kind === 'racket') return <p className="hint">Tennis and padel have no game clock. The scorekeeper starts the match.</p>;
    switch (state.status) {
      case 'setup':
        return <button className="btn btn-primary sb-big" type="button" onClick={() => void emit({ type: 'period_start' })}>Start the clock: kick off</button>;
      case 'break':
        return <button className="btn btn-primary sb-big" type="button" onClick={() => void emit({ type: 'period_start' })}>Start {periodsCfg?.periodNames[state.period] ?? 'next period'}</button>;
      case 'ended':
        return <p className="hint">Full time.</p>;
      default:
        return (
          <>
            {gameBar(false)}
            {teamPanels(false)}
          </>
        );
    }
  };

  return (
    <div className="page sb-page">
      <div className="sb-top">
        {court ? <strong>{court.label}</strong> : <Link to="/today">← Home</Link>}
        <span className={`sb-live-dot${offline ? '' : ' sb-live-on'}`}>
          {offline ? `Offline · ${pending.length} waiting` : pending.length > 0 ? `Saving ${pending.length}…` : 'All saved'}
        </span>
      </div>
      {board.title ? <p className="muted sb-title">{board.title} · {board.sport}</p> : null}
      <ScoreFace board={board} state={state} now={now} />
      {notice ? <p className="error" role="alert">{notice}</p> : null}

      {care === 'closed' ? <SettledPanel bundle={bundle} /> : null}
      {care === 'quiet' || care === 'stopped' ? <LeftPanel bundle={bundle} court={!!court} busy={busy} onContinue={() => token && id && run(() => continueCall(token, id))} /> : null}

      {!court && user && care === 'open' && state.status === 'setup' && pending.length === 0 ? (
        <SetupPanel
          key={bundle.roster.map((p) => `${p.id}${p.side}${p.starter ? 1 : 0}`).join('|')}
          bundle={bundle}
          token={token}
          userId={user.id}
          busy={busy}
          run={run}
        />
      ) : null}

      {!isOfficial && care === 'open' && state.status !== 'setup' ? (
        <p className="hint">
          {board.officialName ? `${board.officialName} is running the scoreboard.` : 'No scorekeeper has been appointed.'}
          {bundle.canManage ? ' You can appoint someone else from the setup panel before kickoff, or watch below.' : ''}
        </p>
      ) : null}

      {state.kind !== 'frames' ? (
      <Segmented<Role>
        label="Official role"
        value={role}
        onChange={(r) => {
          setPicker(null);
          setRole(r);
        }}
        options={[
          { value: 'score', label: 'Scorekeeper' },
          { value: 'time', label: 'Timekeeper' },
          ...(court ? [] : [{ value: 'rules' as const, label: 'Rule book' }]),
        ]}
      />
      ) : null}

      {role === 'score' ? (
        <>
          {!isOfficial && bundle.isTimekeeper ? (
            <p className="hint">You are the timekeeper. {board.officialName ? `${board.officialName} keeps the score.` : 'No scorekeeper yet.'}</p>
          ) : null}
          {picker && care === 'open' ? renderPicker() : controls()}
          {isOfficial && (care === 'open' || (care === 'closed' && canReopen(board))) ? (
            <div className="actions-row">
              <button className="btn btn-ghost" type="button" disabled={busy || records.length === 0 || picker !== null} onClick={undo}>{care === 'closed' ? 'Undo the last tap and reopen' : 'Undo last'}</button>
            </div>
          ) : null}
        </>
      ) : null}

      {role === 'time' ? (
        <>
          {clockControls()}
          {!court && user ? <TimekeeperPanel bundle={bundle} userId={user.id} busy={busy} onAppoint={(tk) => token && id && run(() => appointTimekeeperCall(token, id, tk))} /> : null}
        </>
      ) : null}

      {role === 'rules' ? (
        <RulesPanel
          token={token}
          target={bundle.fixtureId ? { type: 'fixture', id: bundle.fixtureId } : bundle.matchId ? { type: 'match', id: bundle.matchId } : null}
        />
      ) : null}

      {state.status === 'ended' && care !== 'closed' && !board.resultPosted && pending.length === 0 && (isOfficial || bundle.canManage) ? (
        <ResultPanel bundle={bundle} busy={busy} onConfirm={(opts) => token && id && run(() => finishCall(token, id, opts))} />
      ) : null}

      <div className="actions-row">
        <Link className="btn btn-ghost" to={`/s/${board.shareCode}`}>Open public view</Link>
        <button className="btn btn-ghost" type="button" onClick={() => void navigator.clipboard?.writeText(scoreboardUrl(board.shareCode))}>
          Copy viewer link
        </button>
      </div>

      <h2>Match events</h2>
      <Timeline board={board} state={state} roster={bundle.roster} />
      <h2>Line-ups</h2>
      <Lineups board={board} state={state} roster={bundle.roster} />
    </div>
  );
}

function TimekeeperPanel({ bundle, userId, busy, onAppoint }: { bundle: ControlBundle; userId: string; busy: boolean; onAppoint: (id: string | null) => void }) {
  const canAppoint = bundle.canManage || bundle.isOfficial;
  const tk = bundle.timekeeper;
  const who = tk ? (tk.userId === userId ? 'You are' : `${tk.name} is`) : null;
  return (
    <div className="card sb-panel">
      <strong>Timekeeper</strong>
      <p className="muted">
        {who ? `${who} keeping time.` : 'No separate timekeeper: the scorekeeper runs the clock.'} The timekeeper starts and stops the clock, ends periods and calls
        timeouts, but cannot change the score.
      </p>
      {canAppoint && bundle.board.status !== 'ended' ? (
        <div className="actions-row">
          {tk?.userId !== userId ? (
            <button className="btn" type="button" disabled={busy} onClick={() => onAppoint(userId)}>
              I will keep time
            </button>
          ) : null}
          {bundle.candidates
            .filter((c) => c.userId !== tk?.userId && c.userId !== userId)
            .slice(0, 8)
            .map((c) => (
              <button key={c.userId} className="btn btn-ghost" type="button" disabled={busy} onClick={() => onAppoint(c.userId)}>
                {c.name}
              </button>
            ))}
          {tk ? (
            <button className="btn btn-ghost" type="button" disabled={busy} onClick={() => onAppoint(null)}>
              Remove timekeeper
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function RulesPanel({ token, target }: { token: string | undefined; target: { type: 'fixture' | 'match'; id: string } | null }) {
  const [book, setBook] = useState<RuleBookView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const type = target?.type;
  const targetId = target?.id;
  useEffect(() => {
    if (!token || !type || !targetId) return;
    fetchRuleBook(token, type, targetId)
      .then(setBook)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load the rules.'));
  }, [token, type, targetId]);
  if (!target) return <p className="hint">This scoreboard is not linked to a game, so it has no rule book.</p>;
  if (error) return <p className="error">{error}</p>;
  if (!book) return <RowsSkeleton />;
  return (
    <div className="card sb-panel">
      <strong>{book.title}</strong>
      <p className="muted">
        {book.source === 'template'
          ? 'Starter rules for this sport.'
          : book.source === 'competition'
            ? 'Set by the competition organiser.'
            : `Set by the host · version ${book.version}`}
      </p>
      <ol className="m-0 flex flex-col gap-2 pl-5">
        {book.rules.map((r, i) => (
          <li key={i}>
            <strong>{r.title}</strong>
            {r.body ? <span className="muted"> {r.body}</span> : null}
          </li>
        ))}
      </ol>
      {book.canEdit ? (
        <Link className="btn btn-ghost" to={`/rules/${target.type}/${target.id}`}>
          Edit the rule book
        </Link>
      ) : null}
    </div>
  );
}

/** Where this game's result is entered by hand. */
function resultLink(b: ControlBundle): string | null {
  if (b.matchId) return `/games/${b.matchId}?result=1`;
  if (b.fixtureId && b.competitionId) return `/competitions/${b.competitionId}?tab=fixtures&result=${b.fixtureId}`;
  return null;
}

/** A result this scoreboard gave can be reopened by undoing its last tap, for as long as the game could still be carried on. */
const canReopen = (board: ControlBundle['board']) =>
  board.closedReason === 'result' && !!board.lastEventAt && board.serverNow - new Date(board.lastEventAt).getTime() < BOARD_CONTINUE_MS;

const WHY_CLOSED: Record<string, string> = {
  result: 'The result came from this scoreboard.',
  manual_result: 'The result was entered by hand.',
  awarded: 'The organiser awarded this game.',
  cancelled: 'This game was called off.',
  postponed: 'This game was postponed.',
  no_result: 'This game was closed without a result.',
};

function SettledPanel({ bundle }: { bundle: ControlBundle }) {
  const { board } = bundle;
  const r = board.result;
  const link = resultLink(bundle);
  return (
    <div className="card sb-panel" role="status">
      <strong>{r ? `Final score: ${board.homeName} ${r.home} - ${r.away} ${board.awayName}` : 'This scoreboard is closed'}</strong>
      <p className="muted">
        {WHY_CLOSED[board.closedReason ?? ''] ?? 'This game is settled.'}
        {r && !r.confirmed ? ' Nobody has confirmed it yet.' : ''}
      </p>
      {link && bundle.canManage && (r || board.closedReason === 'no_result') ? (
        <Link className="btn btn-ghost" to={link}>
          {r ? 'Correct or confirm it' : 'Add a score'}
        </Link>
      ) : null}
    </div>
  );
}

/** Nobody has scored for hours: someone says what happened before anything else counts. */
function LeftPanel({ bundle, court, busy, onContinue }: { bundle: ControlBundle; court: boolean; busy: boolean; onContinue: () => void }) {
  const { board } = bundle;
  const link = resultLink(bundle);
  const quiet = board.care === 'quiet';
  return (
    <div className="card sb-panel" role="status">
      <strong>
        The scoreboard stopped at {board.homeScore}-{board.awayScore}
      </strong>
      <p className="muted">
        {board.lastEventAt ? `Last scored ${lastTouched(board.lastEventAt)}. ` : ''}
        {quiet ? 'If you are still playing, continue. If not, enter the result.' : 'That is too long ago to carry on. Enter the result instead.'}
        {court ? ' Ask the organiser to do this.' : ''}
      </p>
      {!court && (bundle.canManage || bundle.isOfficial) ? (
        <div className="actions-row">
          {link ? (
            <Link className="btn btn-primary" to={link}>
              Enter the result
            </Link>
          ) : null}
          {quiet && board.status !== 'ended' ? (
            <button className="btn" type="button" disabled={busy} onClick={onContinue}>
              Continue this game
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ResultPanel({ bundle, busy, onConfirm }: { bundle: ControlBundle; busy: boolean; onConfirm: (opts: { mvpPlayerId?: string; winnerSide?: ScoreSide }) => void }) {
  const [mvp, setMvp] = useState('');
  const [winner, setWinner] = useState<ScoreSide | null>(null);
  const needsWinner = bundle.knockout && bundle.board.homeScore === bundle.board.awayScore;
  return (
    <div className="card sb-panel">
      <strong>Confirm the result</strong>
      <p className="muted">
        {bundle.board.homeName} {bundle.board.homeScore} - {bundle.board.awayScore} {bundle.board.awayName}. Confirming sends it to the tournament table and the players.
      </p>
      {bundle.roster.length > 0 ? (
        <label className="field">
          Player of the match (optional)
          <select className="input" value={mvp} onChange={(e) => setMvp(e.target.value)}>
            <option value="">No pick</option>
            {bundle.roster.map((p) => (
              <option key={p.id} value={p.id}>{playerLabel(p)} ({p.side === 'home' ? bundle.board.homeName : bundle.board.awayName})</option>
            ))}
          </select>
        </label>
      ) : null}
      {needsWinner ? (
        <div className="field">
          Level after full time: who won on penalties?
          <Segmented<ScoreSide | ''>
            label="Penalty winner"
            value={winner ?? ''}
            onChange={(v) => setWinner(v || null)}
            options={[
              { value: 'home', label: bundle.board.homeName },
              { value: 'away', label: bundle.board.awayName },
            ]}
          />
        </div>
      ) : null}
      <button
        className="btn btn-primary"
        type="button"
        disabled={busy || (needsWinner && !winner)}
        onClick={() => onConfirm({ ...(mvp ? { mvpPlayerId: mvp } : {}), ...(needsWinner && winner ? { winnerSide: winner } : {}) })}
      >
        Confirm result
      </button>
    </div>
  );
}

interface SetupProps {
  bundle: ControlBundle;
  token: string | undefined;
  userId: string;
  busy: boolean;
  run: (fn: () => Promise<unknown>) => void;
}

// Before kickoff: who runs it, who starts, and who is playing.
function SetupPanel({ bundle, token, userId, busy, run }: SetupProps) {
  const [starters, setStarters] = useState<Set<string>>(() => new Set(bundle.roster.filter((p) => p.starter).map((p) => p.id)));
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ id: string; name: string }[]>([]);
  const [guestName, setGuestName] = useState('');
  const [guestNumber, setGuestNumber] = useState('');
  const [guestSide, setGuestSide] = useState<ScoreSide>('home');
  const { board, id, roster } = bundle;
  const racket = board.config.kind === 'racket';
  const pickup = bundle.pickup;

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2 || !supabase) {
      setFound([]);
      return;
    }
    const t = window.setTimeout(() => {
      void supabase!
        .from('public_profiles')
        .select('id,name')
        .ilike('name', `%${q}%`)
        .limit(6)
        .then(({ data }) => setFound(((data ?? []) as { id: string; name: string | null }[]).map((r) => ({ id: r.id, name: r.name ?? 'Player' }))));
    }, 250);
    return () => window.clearTimeout(t);
  }, [query]);

  const appoint = (officialId: string) => token && run(() => appointOfficialCall(token, id, officialId));
  const toggle = (pid: string) => {
    setStarters((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      return next;
    });
  };

  return (
    <div className="card sb-panel">
      <strong>Set up the game</strong>
      <p className="muted">
        Scorekeeper: {board.officialName ?? 'nobody yet'}
        {bundle.isOfficial ? ' (you)' : ''}
      </p>
      {bundle.canManage ? (
        <div>
          <div className="actions-row">
            {!bundle.isOfficial ? (
              <button className="btn" type="button" disabled={busy} onClick={() => appoint(userId)}>I will run it</button>
            ) : null}
            {bundle.candidates
              .filter((c) => c.userId !== userId)
              .map((c) => (
                <button key={c.userId} className="btn btn-ghost" type="button" disabled={busy} onClick={() => appoint(c.userId)}>
                  Appoint {c.name}
                </button>
              ))}
          </div>
          <label className="field">
            Appoint someone else on Chabuka
            <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name" />
          </label>
          {found.map((f) => (
            <button key={f.id} className="btn btn-ghost" type="button" disabled={busy} onClick={() => { appoint(f.id); setQuery(''); }}>
              Appoint {f.name}
            </button>
          ))}
        </div>
      ) : null}

      {!racket ? (
        <>
          <p className="muted">Starting players ({starters.size}). Tap to change.</p>
          {(['home', 'away'] as const).map((side) => (
            <div key={side}>
              <h3>{side === 'home' ? board.homeName : board.awayName}</h3>
              <div className="sb-pick">
                {roster.filter((p) => p.side === side).map((p) => (
                  <span key={p.id} className="sb-setup-player">
                    <button
                      className={`btn sb-pick-btn${starters.has(p.id) ? ' btn-primary' : ''}`}
                      type="button"
                      aria-pressed={starters.has(p.id)}
                      onClick={() => toggle(p.id)}
                    >
                      {playerLabel(p)}
                    </button>
                    {pickup ? (
                      <button
                        className="btn btn-ghost"
                        type="button"
                        disabled={busy}
                        onClick={() => token && run(() => movePlayerCall(token, id, p.id, side === 'home' ? 'away' : 'home'))}
                      >
                        Swap side
                      </button>
                    ) : null}
                  </span>
                ))}
              </div>
            </div>
          ))}
          <button
            className="btn"
            type="button"
            disabled={busy || !token}
            onClick={() => token && run(() => setLineupCall(token, id, [...starters]))}
          >
            Save starting line-ups
          </button>
        </>
      ) : null}

      <label className="field">
        Add a player who is not on Chabuka
        <div className="actions-row">
          <input className="input" value={guestName} onChange={(e) => setGuestName(e.target.value)} placeholder="Name" maxLength={60} />
          <input className="input" value={guestNumber} onChange={(e) => setGuestNumber(e.target.value)} placeholder="No." inputMode="numeric" style={{ maxWidth: 72 }} />
          <select className="input" value={guestSide} onChange={(e) => setGuestSide(e.target.value as ScoreSide)}>
            <option value="home">{board.homeName}</option>
            <option value="away">{board.awayName}</option>
          </select>
          <button
            className="btn"
            type="button"
            disabled={busy || !token || !guestName.trim()}
            onClick={() => {
              if (!token) return;
              const n = guestNumber.trim() ? Number(guestNumber) : undefined;
              run(() => addPlayerCall(token, id, { side: guestSide, name: guestName.trim(), ...(n !== undefined && Number.isFinite(n) ? { number: n } : {}) }));
              setGuestName('');
              setGuestNumber('');
            }}
          >
            Add
          </button>
        </div>
      </label>
    </div>
  );
}
