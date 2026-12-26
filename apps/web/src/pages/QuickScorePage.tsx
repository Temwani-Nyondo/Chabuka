import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { fetchPoolOpponents, recordCasualResult } from '../lib/pool';
import { SCOREBOARD_SPORTS, presetFor, reduceScoreboard, validateScoreboardEvent } from '@chabuka/shared';
import { BOARD_CONTINUE_MS } from '@chabuka/shared';
import type { ScoreSide, ScoreboardConfig, ScoreboardEventInput, ScoreboardEventRecord, ScoreboardSport } from '@chabuka/shared';
import { ScoreFace } from '../components/scoreboard/ScoreFace';
import type { PublicBoard } from '../lib/scoreboard';
import { lastTouched, useServerNow } from '../lib/scoreboard';
import { sportBackdrop, sportTheme } from '../components/ui/sport';

// A free scoreboard that lives on this device: pick a sport, type two names, score. No account, nothing is sent
// anywhere. It uses the same scoring rules as a tournament board, so the numbers mean the same thing.

const KEY = 'chabuka:quick-score';
const NAMES: Record<ScoreboardSport, string> = { football: 'Football', futsal: 'Futsal', basketball: 'Basketball', netball: 'Netball', tennis: 'Tennis', padel: 'Padel', pool: 'Pool and snooker' };
const PHOTO: Record<ScoreboardSport, string> = { football: 'football', futsal: 'futsal', basketball: 'basketball', netball: 'netball', tennis: 'tennis', padel: 'padel', pool: 'pool' };

interface Saved {
  sport: ScoreboardSport;
  home: string;
  away: string;
  raceTo: number;
  events: ScoreboardEventRecord[];
}

const load = (): Saved | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null;
  } catch {
    return null;
  }
};

// After a pool game: file the result against someone you played, so they can confirm it and it counts.
function SaveResult({ me, opponentSide, raceTo, framesMine, framesTheirs }: { me: 'home' | 'away'; opponentSide: string; raceTo: number; framesMine: number; framesTheirs: number }) {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [open, setOpen] = useState(false);
  const [players, setPlayers] = useState<{ id: string; name: string }[]>([]);
  const [who, setWho] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  void me;
  useEffect(() => {
    if (open && token) void fetchPoolOpponents(token).then((r) => setPlayers(r.players));
  }, [open, token]);
  if (!token) return <p className="hint"><Link to="/login">Sign in</Link> to save this result and have {opponentSide} confirm it.</p>;
  if (msg === 'done') return <p className="hint">Saved. {opponentSide} will get a request to confirm it.</p>;
  if (!open) return <button className="btn btn-primary" type="button" onClick={() => setOpen(true)}>Save this result</button>;
  return (
    <div className="card grid gap-2 p-3">
      <strong>Who did you play?</strong>
      {players.length === 0 ? <p className="muted">People you share a circle with, or have played before, show here.</p> : (
        <select className="input" value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">Choose a player</option>
          {players.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      )}
      {msg ? <p className="error">{msg}</p> : null}
      <button className="btn btn-primary" type="button" disabled={!who || busy} onClick={() => {
        setBusy(true);
        recordCasualResult(token, { opponentId: who, raceTo, framesMine, framesTheirs })
          .then(() => setMsg('done'))
          .catch((e: Error) => setMsg(e.message))
          .finally(() => setBusy(false));
      }}>Send to confirm</button>
    </div>
  );
}

export default function QuickScorePage() {
  const [game, setGame] = useState<Saved | null>(() => load());
  // Left for hours: ask before carrying on with an old game.
  const [askOld, setAskOld] = useState(() => {
    const last = game?.events.at(-1)?.at;
    return !!last && Date.now() - last > BOARD_CONTINUE_MS;
  });
  const [sport, setSport] = useState<ScoreboardSport | null>(null);
  const [home, setHome] = useState('');
  const [away, setAway] = useState('');
  const [raceTo, setRaceTo] = useState(3);
  const [runout, setRunout] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (game) localStorage.setItem(KEY, JSON.stringify(game));
    else localStorage.removeItem(KEY);
  }, [game]);

  const config: ScoreboardConfig | null = useMemo(() => {
    if (!game) return null;
    const base = presetFor(game.sport);
    return base.kind === 'frames' ? { ...base, raceTo: game.raceTo } : base;
  }, [game]);
  const state = useMemo(() => (game && config ? reduceScoreboard(config, [], game.events) : null), [game, config]);
  const running = state?.kind === 'periods' && state.status === 'live';
  const now = useServerNow(0, running);

  if (!game || !config || !state) {
    return (
      <div className="page grid content-start gap-4">
        <h1>Quick scoreboard</h1>
        <p className="muted">Keep score for any game, right here. Nothing is saved to your account or sent anywhere.</p>
        {!sport ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {SCOREBOARD_SPORTS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSport(s)}
                className="relative grid h-28 items-end overflow-hidden rounded-2xl border-0 p-3 text-left text-white"
                style={{ backgroundColor: sportTheme(s).surface, backgroundImage: `url(${sportBackdrop(PHOTO[s])})`, backgroundSize: 'cover', backgroundPosition: 'center' }}
              >
                <span className="absolute inset-0" style={{ background: `${sportTheme(s).surface}99` }} />
                <span className="relative text-[16px] font-extrabold">{NAMES[s]}</span>
              </button>
            ))}
          </div>
        ) : (
          <form
            className="card grid gap-3 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              setGame({ sport, home: home.trim() || 'Home', away: away.trim() || 'Away', raceTo, events: [] });
            }}
          >
            <strong>{NAMES[sport]}</strong>
            <label className="field">Side one<input className="input" value={home} onChange={(e) => setHome(e.target.value)} placeholder="Home" maxLength={40} /></label>
            <label className="field">Side two<input className="input" value={away} onChange={(e) => setAway(e.target.value)} placeholder="Away" maxLength={40} /></label>
            {sport === 'pool' ? (
              <label className="field">Race to (frames)<input className="input" type="number" min={1} max={25} value={raceTo} onChange={(e) => setRaceTo(Math.max(1, Math.min(25, Number(e.target.value) || 1)))} /></label>
            ) : null}
            <button className="btn btn-primary sb-big" type="submit">Start scoring</button>
            <button className="btn btn-ghost" type="button" onClick={() => setSport(null)}>Pick a different sport</button>
          </form>
        )}
        <Link className="btn btn-ghost" to="/">Chabuka home</Link>
      </div>
    );
  }

  if (askOld) {
    const last = game.events.at(-1)!.at;
    return (
      <div className="page grid content-start gap-4">
        <h1>Quick scoreboard</h1>
        <div className="card sb-panel">
          <strong>Continue or start again?</strong>
          <p className="muted">
            {game.home} {state.score.home} - {state.score.away} {game.away}. Last scored {lastTouched(new Date(last).toISOString())}.
          </p>
          <div className="actions-row">
            <button
              className="btn btn-primary"
              type="button"
              onClick={() => {
                // The hours away are not played time: the clock stopped at the last tap.
                if (state.kind === 'periods' && state.status === 'live') setGame((g) => (g ? { ...g, events: [...g.events, { type: 'clock_pause', clientId: crypto.randomUUID(), at: last, seq: g.events.length + 1 }] } : g));
                setAskOld(false);
              }}
            >
              Continue this game
            </button>
            <button className="btn" type="button" onClick={() => { setGame(null); setSport(null); setAskOld(false); }}>Start again</button>
          </div>
        </div>
      </div>
    );
  }

  const board: PublicBoard = {
    shareCode: 'local', sport: game.sport, config, homeName: game.home, awayName: game.away, status: state.status,
    homeScore: state.score.home, awayScore: state.score.away, officialName: null, mvpPlayerId: null, resultPosted: false,
    startedAt: null, endedAt: null, serverNow: Date.now(), title: null, care: 'open', closedReason: null, lastEventAt: null, result: null,
  };
  const emit = (partial: Omit<ScoreboardEventInput, 'clientId' | 'at'>) => {
    const event: ScoreboardEventInput = { ...partial, clientId: crypto.randomUUID(), at: Date.now() };
    const problem = validateScoreboardEvent(config, [], state, event);
    if (problem) {
      setNotice(problem);
      return false;
    }
    setNotice(null);
    setGame((g) => (g ? { ...g, events: [...g.events, { ...event, seq: g.events.length + 1 }] } : g));
    return true;
  };
  const both = (label: string, make: (s: ScoreSide) => void, primary = true) => (
    <div className="sb-two">
      {(['home', 'away'] as const).map((s) => (
        <button key={s} type="button" className={`btn sb-big${primary ? ' btn-primary' : ''}`} onClick={() => make(s)}>
          {label} {s === 'home' ? game.home : game.away}
        </button>
      ))}
    </div>
  );
  const ended = state.status === 'ended';

  return (
    <div className="page sb-page">
      <div className="sb-top"><strong>{NAMES[game.sport]}</strong><span className="muted">Kept on this device</span></div>
      <ScoreFace board={board} state={state} now={now} />
      {notice ? <p className="error" role="alert">{notice}</p> : null}
      {state.status === 'setup' ? (
        state.kind === 'frames' ? (
          <div className="card sb-panel"><strong>Who breaks first?</strong>{both('Break:', (s) => void emit({ type: 'period_start', breaker: s }))}</div>
        ) : (
          <button className="btn btn-primary sb-big" type="button" onClick={() => void emit({ type: 'period_start' })}>Start</button>
        )
      ) : null}
      {!ended && state.status !== 'setup' ? (
        <>
          {state.kind === 'frames' ? (
            <>
              {both('Frame to', (s) => { if (emit({ type: 'frame', side: s, ...(runout ? { runout: true } : {}) })) setRunout(false); })}
              <label className="sb-toggle"><input type="checkbox" checked={runout} onChange={(e) => setRunout(e.target.checked)} /> Run-out</label>
            </>
          ) : state.kind === 'racket' ? (
            both('Point to', (s) => void emit({ type: 'point', side: s }))
          ) : (
            <>
              {both('Score for', (s) => void emit({ type: 'goal', side: s, points: (config.kind === 'periods' ? config.pointValues[0] : 1) ?? 1 }))}
              <div className="actions-row">
                {state.status === 'live' ? <button className="btn" type="button" onClick={() => void emit({ type: 'clock_pause' })}>Stop clock</button> : null}
                {state.status === 'paused' ? <button className="btn" type="button" onClick={() => void emit({ type: 'clock_resume' })}>Start clock</button> : null}
                {state.status === 'break' ? <button className="btn btn-primary" type="button" onClick={() => void emit({ type: 'period_start' })}>Next period</button> : <button className="btn btn-ghost" type="button" onClick={() => void emit({ type: 'period_end' })}>End period</button>}
              </div>
            </>
          )}
          <button className="btn btn-ghost" type="button" onClick={() => void emit({ type: 'game_end' })}>End the game</button>
        </>
      ) : null}
      {ended ? <p className="hint">Final: {game.home} {state.score.home} - {state.score.away} {game.away}</p> : null}
      {ended && game.sport === 'pool' ? <SaveResult me="home" opponentSide={game.away} raceTo={game.raceTo} framesMine={state.score.home} framesTheirs={state.score.away} /> : null}
      <div className="actions-row">
        <button className="btn btn-ghost" type="button" disabled={game.events.length === 0} onClick={() => setGame((g) => (g ? { ...g, events: g.events.slice(0, -1) } : g))}>Undo last</button>
        <button className="btn btn-ghost" type="button" onClick={() => { setGame(null); setSport(null); }}>New game</button>
      </div>
    </div>
  );
}
