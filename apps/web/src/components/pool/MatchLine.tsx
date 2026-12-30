import { useState } from 'react';
import { Badge, Button, ErrorNote, Segmented } from '../ui';
import ScoreInput from '../ScoreInput';
import * as api from '../../lib/pool';
import type { PoolMatchView } from '../../lib/pool';
import { givenNote, startNote } from '../../lib/draw';
import ReportFrames from './ReportFrames';
import { DateTime, fromInstant, toInstant, useRun, when } from './bits';

const WAITING: Record<string, string> = { awaiting_confirmation: 'Waiting for confirmation', disputed: 'Disputed', cancelled: 'Cancelled' };

/** One player didn't come, or stopped. The draw or table moves on; nobody's rating changes. */
function Award({ m, token, onDone }: { m: PoolMatchView; token: string; onDone: () => void }) {
  const [kind, setKind] = useState<'walkover' | 'retired'>('walkover');
  const [winner, setWinner] = useState<'a' | 'b' | null>(null);
  const [a, setA] = useState<number | null>(m.startA || null);
  const [b, setB] = useState<number | null>(m.startB || null);
  const { busy, error, run } = useRun();
  const other = winner === 'a' ? m.b : m.a;
  return (
    <div className="mt-2 flex flex-col gap-3">
      <Segmented label="What happened" options={[{ value: 'walkover', label: 'Didn’t come' }, { value: 'retired', label: 'Stopped part way' }]} value={kind} onChange={setKind} />
      <p className="m-0 text-[13px] font-semibold">Who goes through?</p>
      <div className="grid grid-cols-2 gap-2">
        {(['a', 'b'] as const).map((s) => (
          <Button key={s} variant={winner === s ? 'primary' : 'secondary'} aria-pressed={winner === s} className="min-w-0" onClick={() => setWinner(s)}>
            <span className="truncate">{s === 'a' ? m.a : m.b}</span>
          </Button>
        ))}
      </div>
      {kind === 'retired' ? (
        <div className="grid grid-cols-2 gap-2">
          <ScoreInput name={m.a} unit="frames" max={m.raceTo - 1} value={a} onChange={setA} disabled={busy} />
          <ScoreInput name={m.b} unit="frames" max={m.raceTo - 1} value={b} onChange={setB} disabled={busy} />
        </div>
      ) : null}
      <ErrorNote>{error}</ErrorNote>
      <Button
        variant="primary"
        disabled={busy || !winner}
        onClick={() => void run(() => api.awardPoolMatch(token, { matchId: m.id, winner: winner!, kind, ...(kind === 'retired' ? { framesA: a ?? 0, framesB: b ?? 0 } : {}) })).then((ok) => ok && onDone())}
      >
        {winner ? `${other} ${kind === 'walkover' ? 'didn’t come' : 'stopped'}: give it to ${winner === 'a' ? m.a : m.b}` : 'Pick who goes through'}
      </Button>
    </div>
  );
}

function MoveOne({ m, token, onDone }: { m: PoolMatchView; token: string; onDone: () => void }) {
  const [at, setAt] = useState(m.startsAt ? fromInstant(m.startsAt) : { date: '', time: '18:00' });
  const { busy, error, run } = useRun();
  return (
    <div className="mt-2 flex flex-col gap-3">
      <DateTime value={at} onChange={setAt} />
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy || !at.date || !at.time} onClick={() => void run(() => api.movePoolMatch(token, m.id, toInstant(at))).then((ok) => ok && onDone())}>Move this match</Button>
    </div>
  );
}

/** One match: who, the score, and the one or two things this person can do about it. */
export default function MatchLine({ m, token, organiser, over, dated, onChanged }: { m: PoolMatchView; token: string | null; organiser: boolean; /** The tournament was cancelled. */ over: boolean; /** Rounds are on their own dates. */ dated: boolean; onChanged: () => void }) {
  const [doing, setDoing] = useState<'score' | 'award' | 'move' | null>(null);
  const { busy, error, run } = useRun();
  const both = !!m.entryA && !!m.entryB;
  const open = ['scheduled', 'disputed', 'awaiting_confirmation'].includes(m.status);
  const done = m.status === 'finished';
  const canScore = !!token && !over && both && (organiser ? open || done : m.mine && ['scheduled', 'disputed'].includes(m.status));
  const close = () => {
    setDoing(null);
    onChanged();
  };
  const name = (side: 'a' | 'b') => <span className={m.winner === side && done ? 'font-bold' : done ? 'text-muted' : 'font-semibold'}>{side === 'a' ? m.a : m.b}</span>;
  const note = givenNote(done ? m.kind : null) ?? startNote(m);
  return (
    <li id={`match-${m.id}`} className="rounded-xl border border-line px-3 py-2.5 text-[14px]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="m-0">
            {name('a')} <span className="text-muted">v</span> {name('b')}
          </p>
          <p className="m-0 text-[12px] text-muted">
            {[m.matchNo != null ? `#${m.matchNo}` : null, m.court, dated && m.startsAt && !done ? when(m.startsAt) : null, note, WAITING[m.status]].filter(Boolean).join(' · ')}
          </p>
        </div>
        {done || m.status === 'awaiting_confirmation' ? (
          <span className="tnum shrink-0 whitespace-nowrap text-[16px] font-extrabold">{m.kind === 'walkover' ? 'w/o' : `${m.framesA}-${m.framesB}`}</span>
        ) : m.startedAt ? (
          <Badge tone="live">Live</Badge>
        ) : null}
      </div>
      {m.status === 'awaiting_confirmation' && m.mine && !m.reportedByMe && token ? (
        <div className="mt-2 flex gap-2">
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => api.confirmFrames(token, m.id)).then(onChanged)}>Confirm {m.framesA}-{m.framesB}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.disputeFrames(token, m.id)).then(onChanged)}>Dispute</Button>
        </div>
      ) : null}
      <ErrorNote>{error}</ErrorNote>
      {canScore && !doing ? (
        <div className="-ml-3 mt-1 flex flex-wrap">
          <Button size="sm" variant="ghost" onClick={() => setDoing('score')}>{done ? 'Correct' : 'Enter the score'}</Button>
          {organiser ? <Button size="sm" variant="ghost" onClick={() => setDoing('award')}>{done ? 'Give it to someone' : 'Didn’t come'}</Button> : null}
          {organiser && dated && m.status === 'scheduled' ? <Button size="sm" variant="ghost" onClick={() => setDoing('move')}>Move</Button> : null}
        </div>
      ) : null}
      {doing && token ? (
        <>
          {doing === 'score' ? (
            <ReportFrames
              raceTo={m.raceTo}
              names={[m.a, m.b]}
              starts={[m.startA, m.startB]}
              {...(done && m.kind === 'played' ? { current: [m.framesA, m.framesB] as [number, number] } : {})}
              busy={busy}
              onSave={(a, b, how) => api.reportFrames(token, m.id, a, b, done ? { ...how, replace: true } : how).then(close)}
            />
          ) : doing === 'award' ? (
            <Award m={m} token={token} onDone={close} />
          ) : (
            <MoveOne m={m} token={token} onDone={close} />
          )}
          <Button size="sm" variant="ghost" className="mt-1" onClick={() => setDoing(null)}>Close</Button>
        </>
      ) : null}
    </li>
  );
}
