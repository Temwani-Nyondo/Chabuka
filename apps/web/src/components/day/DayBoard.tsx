import { useCallback, useEffect, useState } from 'react';
import EventScreens from './EventScreens';
import { ArrowRight, Check, Copy, KeyRound, Plus, Power, Trash2 } from 'lucide-react';
import { courtWords } from '@chabuka/shared';
import type { CourtKind, DayBoardView, DayCourt, DayMatch } from '@chabuka/shared';
import { Badge, Button, Card, EmptyState, ErrorNote, Section, cx, RowsSkeleton } from '../ui';
import * as api from '../../lib/courts';

// The organiser's Day board: every court, table or pitch with what is on it, the matches ready to play, and one tap to
// send a match to a court (both sides are told). Works the same for team fixtures and pool events.

const vs = (m: DayMatch) => `${m.a ?? 'To be decided'} v ${m.b ?? 'To be decided'}`;

export default function DayBoard({ token, competitionId, onChanged }: { token: string; competitionId: string; onChanged?: () => void }) {
  const [view, setView] = useState<DayBoardView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [count, setCount] = useState(2);
  const [renaming, setRenaming] = useState<{ id: string; label: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .fetchDayBoard(token, competitionId)
      .then((v) => {
        setView(v);
        setError(null);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load the day board.'));
  }, [token, competitionId]);

  useEffect(() => {
    load();
    // Results come in from the courts: keep the board fresh while it is open.
    const t = window.setInterval(load, 20_000);
    return () => window.clearInterval(t);
  }, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      load();
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  if (!view) return error ? <ErrorNote>{error}</ErrorNote> : <RowsSkeleton />;

  const kind: CourtKind = view.kind;
  const words = courtWords(kind);
  const free = view.courts.filter((c) => !c.current);
  const send = (m: DayMatch, courtId: string | null) =>
    run(() => api.sendToCourt(token, { competitionId, matchKind: m.kind, matchId: m.id, courtId }));
  const copy = (code: string) => {
    void navigator.clipboard?.writeText(`${window.location.origin}/c/${code}`);
    setCopied(code);
    window.setTimeout(() => setCopied((c) => (c === code ? null : c)), 1500);
  };

  const adder = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex items-center rounded-full border border-line bg-surface">
        <button type="button" aria-label="Fewer" disabled={count <= 1} onClick={() => setCount((n) => Math.max(1, n - 1))} className="grid h-9 w-9 place-items-center text-[18px] font-bold disabled:opacity-30">
          −
        </button>
        <span className="tnum w-8 text-center text-[15px] font-extrabold">{count}</span>
        <button type="button" aria-label="More" disabled={count >= 16} onClick={() => setCount((n) => Math.min(16, n + 1))} className="grid h-9 w-9 place-items-center text-[18px] font-bold disabled:opacity-30">
          +
        </button>
      </div>
      <Button size="sm" variant="primary" icon={<Plus size={15} />} disabled={busy} onClick={() => void run(() => api.addCourts(token, { competitionId, kind, count }))}>
        Add {count} {count === 1 ? words.one.toLowerCase() : words.many.toLowerCase()}
      </Button>
    </div>
  );

  if (view.courts.length === 0) {
    return (
      <Card className="flex flex-col gap-3 p-3.5">
        <EmptyState
          title={`Set up your ${words.many.toLowerCase()}`}
          body={`Add the ${words.many.toLowerCase()} you are playing on. Each gets a code for the person scoring there, and you can send matches to them and tell the players.`}
        />
        {adder}
        {error ? <ErrorNote>{error}</ErrorNote> : null}
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      <EventScreens token={token} competitionId={competitionId} />
      <Section title={words.many} count={view.courts.length}>
        <div className="grid gap-3 sm:grid-cols-2">
          {view.courts.map((c) => (
            <CourtCard
              key={c.id}
              court={c}
              busy={busy}
              copied={copied === c.code}
              renaming={renaming?.id === c.id ? renaming.label : null}
              confirmRemove={confirmRemove === c.id}
              onCopy={() => copy(c.code)}
              onRenameStart={() => setRenaming({ id: c.id, label: c.label })}
              onRenameChange={(label) => setRenaming({ id: c.id, label })}
              onRenameSave={() => {
                if (renaming && renaming.label.trim()) void run(() => api.updateCourt(token, { courtId: c.id, label: renaming.label.trim() })).then(() => setRenaming(null));
              }}
              onSuggest={(m) => void send(m, c.id)}
              onTakeOff={(m) => void send(m, null)}
              onNewCode={() => void run(() => api.updateCourt(token, { courtId: c.id, newCode: true }))}
              onToggleCode={() => void run(() => api.updateCourt(token, { courtId: c.id, codeActive: !c.codeActive }))}
              stripUrl={`${window.location.origin}/tv/${competitionId}/strip?table=${c.id}`}
              onSaveStream={(url) => void run(() => api.updateCourt(token, { courtId: c.id, streamUrl: url }))}
              onRemoveAsk={() => setConfirmRemove(c.id)}
              onRemove={() => void run(() => api.removeCourt(token, c.id)).then(() => setConfirmRemove(null))}
              onRemoveCancel={() => setConfirmRemove(null)}
            />
          ))}
        </div>
        <div className="mt-3">{adder}</div>
      </Section>

      <Section title="Up next" count={view.queue.length}>
        {view.queue.length === 0 ? (
          <p className="m-0 text-[14px] text-muted">
            {view.waiting > 0 ? `Nothing ready yet: ${view.waiting} match${view.waiting === 1 ? ' is' : 'es are'} waiting for earlier results.` : 'No matches left to send.'}
          </p>
        ) : (
          <Card className="divide-y divide-line overflow-hidden">
            {view.queue.map((m) => (
              <div key={m.id} className="flex flex-col gap-2 px-3.5 py-3">
                <div className="flex items-baseline gap-2">
                  {m.matchNo != null ? <span className="tnum text-[13px] font-extrabold text-muted">#{m.matchNo}</span> : null}
                  <strong className="min-w-0 flex-1 truncate text-[14px]">{vs(m)}</strong>
                  <span className="shrink-0 text-[12px] font-semibold text-muted">{m.label}</span>
                </div>
                {m.busy ? (
                  <span className="text-[12px] font-semibold text-muted">Someone in this match is playing now.</span>
                ) : free.length === 0 ? (
                  <span className="text-[12px] font-semibold text-muted">Every {words.one.toLowerCase()} is busy.</span>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {free.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        disabled={busy}
                        onClick={() => void send(m, c.id)}
                        className="inline-flex h-8 items-center gap-1 rounded-full border border-line bg-surface px-3 text-[13px] font-bold text-ink hover:border-line-strong disabled:opacity-40"
                      >
                        <ArrowRight size={13} /> {c.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </Card>
        )}
        <p className="mt-2 text-[12px] text-muted">
          {view.played} played{view.waiting ? ` · ${view.waiting} waiting for earlier results` : ''}
        </p>
      </Section>
    </div>
  );
}

function CourtCard({
  court,
  busy,
  copied,
  renaming,
  confirmRemove,
  onCopy,
  onRenameStart,
  onRenameChange,
  onRenameSave,
  onSuggest,
  onTakeOff,
  onNewCode,
  onToggleCode,
  stripUrl,
  onSaveStream,
  onRemoveAsk,
  onRemove,
  onRemoveCancel,
}: {
  court: DayCourt;
  busy: boolean;
  copied: boolean;
  renaming: string | null;
  confirmRemove: boolean;
  onCopy: () => void;
  onRenameStart: () => void;
  onRenameChange: (label: string) => void;
  onRenameSave: () => void;
  onSuggest: (m: DayMatch) => void;
  onTakeOff: (m: DayMatch) => void;
  onNewCode: () => void;
  onToggleCode: () => void;
  stripUrl: string;
  onSaveStream: (url: string) => void;
  onRemoveAsk: () => void;
  onRemove: () => void;
  onRemoveCancel: () => void;
}) {
  const m = court.current;
  const [streamText, setStreamText] = useState<string | null>(null);
  const [strip, setStrip] = useState(false);
  const score = m && m.scoreA != null && m.scoreB != null ? `${m.scoreA}-${m.scoreB}` : null;
  return (
    <Card className={cx('flex flex-col gap-2.5 p-3.5', m && 'border-ink/50')}>
      <div className="flex items-center gap-2">
        {renaming != null ? (
          <input
            autoFocus
            value={renaming}
            maxLength={30}
            onChange={(e) => onRenameChange(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && onRenameSave()}
            onBlur={onRenameSave}
            className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-[15px] font-extrabold"
          />
        ) : (
          <button type="button" onClick={onRenameStart} className="min-w-0 flex-1 truncate text-left text-[16px] font-extrabold text-ink" title="Rename">
            {court.label}
          </button>
        )}
        <Badge tone={m ? 'brand' : 'neutral'}>{m ? 'On now' : 'Free'}</Badge>
      </div>

      {m ? (
        <div className="flex flex-col gap-1.5 rounded-xl bg-surface-2 p-2.5">
          <div className="flex items-baseline gap-2 text-[12px] font-semibold text-muted">
            {m.matchNo != null ? <span className="tnum font-extrabold text-ink">#{m.matchNo}</span> : null}
            <span className="min-w-0 flex-1 truncate">{m.label}</span>
            {score ? <span className="tnum text-[14px] font-extrabold text-ink">{score}</span> : null}
          </div>
          <strong className="text-[14px]">{vs(m)}</strong>
          <Button size="sm" variant="ghost" className="self-start" disabled={busy} onClick={() => onTakeOff(m)}>
            Take off {court.label}
          </Button>
        </div>
      ) : court.suggestion ? (
        <Button variant="primary" size="sm" className="self-start" disabled={busy} icon={<ArrowRight size={14} />} onClick={() => onSuggest(court.suggestion!)}>
          Send #{court.suggestion.matchNo ?? '·'} {vs(court.suggestion)}
        </Button>
      ) : (
        <p className="m-0 text-[13px] text-muted">Nothing ready to send here.</p>
      )}

      <div className="flex flex-wrap items-center gap-1.5 border-t border-line pt-2.5">
        <span className="text-[12px] font-semibold text-muted">Scoring code</span>
        <code className={cx('rounded-md bg-surface-2 px-2 py-0.5 text-[14px] font-extrabold tracking-[0.12em]', !court.codeActive && 'line-through opacity-50')}>{court.code}</code>
        <button type="button" aria-label="Copy the court link" onClick={onCopy} className="grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-line/40">
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
        <button type="button" aria-label="Make a new code" title="New code" disabled={busy} onClick={onNewCode} className="grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-line/40">
          <KeyRound size={14} />
        </button>
        <button type="button" aria-label={court.codeActive ? 'Switch the code off' : 'Switch the code on'} title={court.codeActive ? 'Switch off' : 'Switch on'} disabled={busy} onClick={onToggleCode} className={cx('grid h-7 w-7 place-items-center rounded-md hover:bg-line/40', court.codeActive ? 'text-muted' : 'text-ink')}>
          <Power size={14} />
        </button>
        <span className="flex-1" />
        {confirmRemove ? (
          <span className="flex items-center gap-1.5 text-[12px] font-semibold">
            Remove?
            <button type="button" onClick={onRemove} className="font-extrabold text-ink underline">Yes</button>
            <button type="button" onClick={onRemoveCancel} className="text-muted">No</button>
          </span>
        ) : (
          <button type="button" aria-label={`Remove ${court.label}`} disabled={busy || !!m} onClick={onRemoveAsk} className="grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-line/40 disabled:opacity-30">
            <Trash2 size={14} />
          </button>
        )}
      </div>
      <button type="button" className="self-start text-left text-[12px] font-semibold text-muted underline" onClick={() => void navigator.clipboard?.writeText(stripUrl).then(() => setStrip(true))}>
        {strip ? 'Copied. In OBS, add it as a Browser source, 1920 by 1080' : 'Copy the score strip for your livestream (OBS)'}
      </button>
      {streamText === null ? (
        <button type="button" className="self-start text-[12px] font-semibold text-muted underline" onClick={() => setStreamText(court.streamUrl ?? '')}>
          {court.streamUrl ? 'Change this table\'s stream link' : 'Add a stream link for this table'}
        </button>
      ) : (
        <div className="flex items-center gap-2">
          <input className="input min-w-0 flex-1" value={streamText} onChange={(e) => setStreamText(e.target.value)} placeholder="https://www.youtube.com/live/..." inputMode="url" autoCapitalize="none" aria-label="Stream link" />
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => { onSaveStream(streamText); setStreamText(null); }}>Save</button>
          <button type="button" className="btn btn-ghost" onClick={() => setStreamText(null)}>Cancel</button>
        </div>
      )}
    </Card>
  );
}
