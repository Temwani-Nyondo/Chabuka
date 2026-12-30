import { useState } from 'react';
import type { TieView } from '@chabuka/shared';
import { Button, Card } from '../ui';
import { Field, fieldCls } from './parts';

type Side = 'home' | 'away';
type Send = { places?: (string | null)[]; games?: { gameNo: number; players: string[] }[] };

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** One side's line-up: handing it in, what the other side is told, and swapping a player once it is fixed. */
export default function LineupCard({ tie, side, busy, onSubmit, onSwap }: { tie: TieView; side: Side; busy: boolean; onSubmit: (body: Send) => Promise<boolean>; onSwap: (out: string, into: string) => Promise<boolean> }) {
  const name = side === 'home' ? tie.homeName : tie.awayName;
  const line = tie.lineups[side];
  const admin = !!tie.canCorrect;
  const template = tie.games.filter((g) => !g.decider);
  // Numbered places when the organiser set them, otherwise one box for each player each game needs.
  const slots = tie.size
    ? Array.from({ length: tie.size }, (_, i) => ({ key: `p${i}`, label: `${i + 1}`, gameNo: 0, now: line.places?.[i]?.id ?? '' }))
    : template.flatMap((g) => Array.from({ length: g.players }, (_, i) => ({ key: `g${g.gameNo}.${i}`, label: `${g.gameNo}. ${g.label}`, gameNo: g.gameNo, now: g[side][i]?.id ?? '' })));
  const begun = tie.games.some((g) => g.status === 'live' || g.status === 'finished');
  const bothIn = tie.lineups.home.in && tie.lineups.away.in;
  const closed = !admin && !!tie.lineupsCloseAt && new Date(tie.lineupsCloseAt).getTime() <= Date.now();
  const canHandIn = tie.canPick[side] && !tie.finished && !begun && !closed && !(tie.rules.hidden && bothIn && !admin) && (tie.size > 0 || tie.rules.hidden);
  const canSwap = tie.canPick[side] && !tie.finished && !canHandIn && tie.revealed && tie.size > 0 && (admin || tie.rules.subs) && (begun || tie.rules.hidden);
  const [edit, setEdit] = useState<Record<string, string> | null>(null);
  const [swap, setSwap] = useState<{ out: string; in: string } | null>(null);
  const picks = slots.map((s) => edit?.[s.key] ?? s.now);
  const roster = tie.roster[side];
  const editing = canHandIn && (edit !== null || !line.in);

  const send = () => {
    const body: Send = tie.size
      ? { places: picks.map((p) => p || null) }
      : { games: template.map((g) => ({ gameNo: g.gameNo, players: slots.flatMap((s, i) => (s.gameNo === g.gameNo && picks[i] ? [picks[i]!] : [])) })) };
    void onSubmit(body).then((ok) => ok && setEdit(null));
  };
  const status = line.in ? 'In' : closed ? 'Not handed in' : 'Not in yet';
  const inLeft = [...new Map(tie.games.filter((g) => g.status === 'scheduled' && !g.notNeeded).flatMap((g) => g[side]).map((p) => [p.id, p])).values()];

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex items-baseline justify-between gap-2">
        <strong className="min-w-0 truncate text-[15px]">{name}</strong>
        <span className="shrink-0 text-[13px] text-muted">{status}</span>
      </div>
      {editing ? (
        <>
          {tie.rules.hidden ? <p className="m-0 text-[13px] text-muted">The other side sees it when both line-ups are in.</p> : null}
          {tie.lineupsCloseAt && !admin ? <p className="m-0 text-[13px] text-muted">Closes {when(tie.lineupsCloseAt)}.</p> : null}
          {roster.length ? (
            slots.map((s, i) => (
              <label key={s.key} className="flex items-center gap-2 text-[14px]">
                <span className={tie.size ? 'tnum w-5 shrink-0 font-bold text-muted' : 'w-28 shrink-0 truncate text-muted'}>{s.label}</span>
                <select className={fieldCls} disabled={busy} value={picks[i]} onChange={(e) => setEdit({ ...(edit ?? {}), [s.key]: e.target.value })}>
                  <option value="">Nobody</option>
                  {roster.map((p) => (
                    // With numbered places a player can only hold one of them.
                    <option key={p.id} value={p.id} disabled={tie.size > 0 && picks.some((x, j) => x === p.id && j !== i)}>{p.name}</option>
                  ))}
                </select>
              </label>
            ))
          ) : (
            <p className="m-0 text-[14px]">There is nobody to pick yet. Add players to the squad first.</p>
          )}
          {roster.length ? <Button variant="primary" disabled={busy || !picks.some(Boolean)} onClick={send}>{line.in ? 'Change the line-up' : 'Hand in the line-up'}</Button> : null}
          {line.in ? <Button disabled={busy} onClick={() => setEdit(null)}>Keep it as it was</Button> : null}
        </>
      ) : (
        <>
          {line.places && line.places.some(Boolean) ? (
            <ol className="m-0 flex list-none flex-col gap-1 p-0 text-[14px]">
              {line.places.map((p, i) => (
                <li key={i} className="flex gap-2"><span className="tnum w-5 text-muted">{i + 1}</span>{p?.name ?? 'Nobody'}</li>
              ))}
            </ol>
          ) : line.in && !line.places && !tie.revealed ? (
            <p className="m-0 text-[14px] text-muted">Secret until both line-ups are in.</p>
          ) : null}
          {canHandIn ? <Button size="sm" className="self-start" onClick={() => setEdit({})}>Change it</Button> : null}
        </>
      )}
      {canSwap && inLeft.length ? (
        swap ? (
          <div className="flex flex-col gap-2 border-t border-line pt-3">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Coming off">
                <select className={fieldCls} value={swap.out} onChange={(e) => setSwap({ ...swap, out: e.target.value })}>
                  <option value="">Pick</option>
                  {inLeft.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
              <Field label="Coming on">
                <select className={fieldCls} value={swap.in} onChange={(e) => setSwap({ ...swap, in: e.target.value })}>
                  <option value="">Pick</option>
                  {roster.filter((p) => !inLeft.some((x) => x.id === p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
            </div>
            <p className="m-0 text-[13px] text-muted">They take over the games that have not started.</p>
            <Button variant="primary" disabled={busy || !swap.out || !swap.in} onClick={() => void onSwap(swap.out, swap.in).then((ok) => ok && setSwap(null))}>Swap them</Button>
            <Button disabled={busy} onClick={() => setSwap(null)}>Cancel</Button>
          </div>
        ) : (
          <Button size="sm" className="self-start" onClick={() => setSwap({ out: '', in: '' })}>Swap a player</Button>
        )
      ) : null}
    </Card>
  );
}
