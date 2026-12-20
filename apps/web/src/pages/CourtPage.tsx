import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { enterCourtCall, fetchCourtView, ScoreboardApiError } from '../lib/scoreboard';
import type { CourtView } from '../lib/scoreboard';
import ScoreboardControlPage from './ScoreboardControlPage';
import CourtTie from '../components/CourtTie';

// Scoring at a court with a code, no account. The organiser gives each court table or pitch a short code (or a QR that
// opens /c/<code>). The code becomes a token kept on this device. The screen follows whatever match is on the court.

const KEY = 'chabuka:court-session';
const DEVICE = 'chabuka:device-id';

interface Stored {
  token: string;
  expiresAt: string;
}

const load = (): Stored | null => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Stored | null;
    return s && new Date(s.expiresAt).getTime() > Date.now() ? s : null;
  } catch {
    return null;
  }
};

function deviceId(): string {
  let d = localStorage.getItem(DEVICE);
  if (!d) {
    d = crypto.randomUUID();
    localStorage.setItem(DEVICE, d);
  }
  return d;
}

export default function CourtPage() {
  const { code: codeParam } = useParams();
  const [session, setSession] = useState<Stored | null>(() => load());
  const [code, setCode] = useState(codeParam ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<CourtView | null>(null);
  const [justFinished, setJustFinished] = useState(false);
  const hadBoard = useRef(false);

  const enter = useCallback(async (value: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await enterCourtCall(value, deviceId());
      const next = { token: r.token, expiresAt: r.expiresAt };
      localStorage.setItem(KEY, JSON.stringify(next));
      setSession(next);
      setJustFinished(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open the court.');
    } finally {
      setBusy(false);
    }
  }, []);

  // A QR or link carries the code: open the court straight away.
  useEffect(() => {
    if (codeParam && !load()) void enter(codeParam);
  }, [codeParam, enter]);

  const refresh = useCallback(async () => {
    if (!session) return;
    try {
      const v = await fetchCourtView(session.token);
      setView(v);
      if (v.board || v.tie) hadBoard.current = true;
      else if (hadBoard.current) {
        hadBoard.current = false;
        setJustFinished(true);
      }
    } catch (err) {
      if (err instanceof ScoreboardApiError && err.status === 401) {
        localStorage.removeItem(KEY);
        setSession(null);
        setView(null);
        setError(err.message);
      }
    }
  }, [session]);

  useEffect(() => {
    void refresh();
    if (!session) return;
    const t = window.setInterval(() => void refresh(), view?.board ? 12_000 : 5_000);
    return () => window.clearInterval(t);
  }, [session, refresh, view?.board]);

  const leave = () => {
    localStorage.removeItem(KEY);
    setSession(null);
    setView(null);
    setCode('');
    hadBoard.current = false;
  };

  if (!session) {
    return (
      <div className="page court-page">
        <h1>Score a match</h1>
        <p className="muted">Type the code on your table, court or pitch. You do not need an account.</p>
        <form
          className="card court-enter"
          onSubmit={(e) => {
            e.preventDefault();
            void enter(code);
          }}
        >
          <label className="field">
            Court code
            <input
              className="input court-code"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              maxLength={12}
              placeholder="ABC123"
              inputMode="text"
            />
          </label>
          {error ? <p className="error" role="alert">{error}</p> : null}
          <button className="btn btn-primary sb-big" type="submit" disabled={busy || code.trim().length < 4}>
            {busy ? 'Checking…' : 'Open this court'}
          </button>
        </form>
        <p className="hint">The organiser gives out the codes. Ask at the desk if you do not have one.</p>
        <Link className="btn btn-ghost" to="/">Chabuka home</Link>
      </div>
    );
  }

  if (!view) return <div className="page"><p className="loading">Opening the court…</p></div>;

  if (view.board && view.match) {
    return (
      <>
        <div className="page court-bar">
          <p className="muted">
            {view.court.competition} · {view.match.matchNo != null ? `Match ${view.match.matchNo} · ` : ''}
            {view.match.roundLabel ?? ''}
          </p>
        </div>
        <ScoreboardControlPage key={view.board.id} court={{ token: session.token, boardId: view.board.id, label: view.court.label }} />
      </>
    );
  }

  return (
    <div className="page court-page">
      <h1>{view.court.label}</h1>
      <p className="muted">{view.court.competition}</p>
      {justFinished ? <p className="hint">Result recorded. Thank you.</p> : null}
      {view.tie && view.match ? (
        <>
          <p className="muted">{view.match.matchNo != null ? `Match ${view.match.matchNo} · ` : ''}{view.match.roundLabel ?? ''}</p>
          <CourtTie token={session.token} tie={view.tie} onChanged={() => void refresh()} />
        </>
      ) : null}
      <div className={view.tie ? 'hidden' : 'card court-wait'}>
        <strong>{view.match ? `${view.match.a} vs ${view.match.b}` : 'Waiting for the next match'}</strong>
        <p className="muted">{view.note ?? 'The organiser will send the next match to this court. This screen updates by itself.'}</p>
      </div>
      <button className="btn btn-ghost" type="button" onClick={leave}>Use a different court</button>
    </div>
  );
}
