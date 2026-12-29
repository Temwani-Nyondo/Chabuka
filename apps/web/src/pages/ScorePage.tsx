// The scorekeeper's page: no account, just the link and the phone that first opened it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Field, fieldCls } from '../components/CompetitionForms';
import { Button, Card, ErrorNote } from '../components/ui';
import { ScoreRefused, scoreCall } from '../lib/broadcast';
import type { ScoreSheet } from '../lib/broadcast';

type Opened = { state: 'who'; forName: string } | { state: 'open'; name: string; sheet: ScoreSheet };
type Send = (action: string, input: Record<string, unknown>) => Promise<boolean>;
interface Tap {
  action: 'finish' | 'split';
  input: Record<string, unknown>;
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`);
const read = <T,>(key: string, otherwise: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? otherwise;
  } catch {
    return otherwise;
  }
};
const keep = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private browsing: the link then has to be reopened in the same visit.
  }
};
function deviceId(): string {
  const have = read<string | null>('chabuka-score-device', null);
  if (have) return have;
  const made = newId();
  keep('chabuka-score-device', made);
  return made;
}

export default function ScorePage() {
  const token = useLocation().hash.slice(1);
  const [device] = useState(deviceId);
  const queueKey = `chabuka-score-queue-${token.slice(0, 8)}`;
  const [data, setData] = useState<Opened | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(() => read<Tap[]>(queueKey, []).length);
  const sending = useRef(false);

  const open = useCallback(
    async (who?: { name: string; phone: string }) => {
      try {
        setData(await scoreCall<Opened>('open', { token, device, ...who }));
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not open the link.');
        if (e instanceof ScoreRefused && !who) setData(null);
      }
    },
    [token, device],
  );
  useEffect(() => {
    void open();
    const t = window.setInterval(() => void open(), 15_000);
    return () => window.clearInterval(t);
  }, [open]);

  // Race taps are kept on the phone until the server has them, so a poor signal loses nothing.
  const flush = useCallback(async () => {
    if (sending.current) return;
    sending.current = true;
    let sent = false;
    try {
      for (let q = read<Tap[]>(queueKey, []); q.length; q = read<Tap[]>(queueKey, [])) {
        const tap = q[0]!;
        try {
          const r = await scoreCall<{ warning?: string | null; runner?: string | null }>('write', { token, device, ...tap });
          setNote(r.warning ?? `Bib ${String(tap.input['bib'] ?? 'not given')}${r.runner ? `, ${r.runner}` : ''} recorded`);
        } catch (e) {
          if (!(e instanceof ScoreRefused)) break;
          setNote(e.message);
        }
        const rest = read<Tap[]>(queueKey, []).slice(1);
        keep(queueKey, rest);
        setWaiting(rest.length);
        sent = true;
      }
    } finally {
      sending.current = false;
      if (sent) void open();
    }
  }, [queueKey, token, device, open]);
  useEffect(() => {
    void flush();
    const t = window.setInterval(() => void flush(), 4000);
    return () => window.clearInterval(t);
  }, [flush]);

  const tap = (t: Tap) => {
    const q = [...read<Tap[]>(queueKey, []), t];
    keep(queueKey, q);
    setWaiting(q.length);
    void flush();
  };
  const send: Send = async (action, input) => {
    try {
      await scoreCall('write', { token, device, action, input });
      setNote('Saved');
      await open();
      return true;
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'Could not save.');
      return false;
    }
  };

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col gap-4 bg-bg p-4 text-ink">
      <header>
        <p className="m-0 text-[13px] font-bold text-muted">Chabuka scorekeeper</p>
        <h1 className="m-0 text-[22px] font-extrabold">{data?.state === 'open' ? data.sheet.name : 'Keeping score'}</h1>
        {data?.state === 'open' ? <p className="m-0 text-[13px] text-muted">Recording as {data.name}</p> : null}
      </header>
      <ErrorNote>{token ? error : 'This link is incomplete. Ask the organiser to send it again.'}</ErrorNote>
      {data?.state === 'who' ? (
        <Card className="flex flex-col gap-3 p-4">
          <p className="m-0 text-[14px]">This link is for {data.forName}. Tell the organiser who is keeping score.</p>
          <Field label="Your name">
            <input className={fieldCls} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Your phone number">
            <input className={fieldCls} inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <Button variant="primary" disabled={name.trim().length < 2 || phone.trim().length < 7} onClick={() => void open({ name: name.trim(), phone: phone.trim() })}>
            Start
          </Button>
        </Card>
      ) : null}
      {note ? <p className="m-0 text-[14px] font-semibold" role="status">{note}</p> : null}
      {waiting ? <p className="m-0 text-[13px] font-bold text-danger">{waiting} waiting to send. Keep this page open.</p> : null}
      {data?.state === 'open' ? (
        data.sheet.kind === 'race' ? (
          <Race sheet={data.sheet} tap={tap} send={send} />
        ) : data.sheet.kind === 'golf' ? (
          <Golf sheet={data.sheet} send={send} />
        ) : data.sheet.kind === 'matches' ? (
          <Matches sheet={data.sheet} send={send} />
        ) : (
          <Activity sheet={data.sheet} send={send} />
        )
      ) : null}
    </div>
  );
}

type Of<K> = Extract<ScoreSheet, { kind: K }>;

function Race({ sheet, tap, send }: { sheet: Of<'race'>; tap: (t: Tap) => void; send: Send }) {
  const [distanceId, setDistance] = useState(sheet.distances[0]?.id ?? '');
  const [km, setKm] = useState('');
  const [bib, setBib] = useState('');
  const d = sheet.distances.find((x) => x.id === distanceId);
  const at = km && d?.splitKm.includes(Number(km)) ? Number(km) : null;
  const marks = sheet.marks.filter((m) => m.distanceId === distanceId && m.km === at).slice(0, 15);
  const record = (number: number | null) => {
    tap({ action: at ? 'split' : 'finish', input: { distanceId, ...(at ? { km: at } : {}), bib: number, clientId: newId(), deviceAt: new Date().toISOString() } });
    setBib('');
    navigator.vibrate?.(30);
  };
  return (
    <>
      <Field label="Distance">
        <select className={fieldCls} value={distanceId} onChange={(e) => { setDistance(e.target.value); setKm(''); }}>
          {sheet.distances.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </Field>
      {d?.splitKm.length ? (
        <Field label="Where are you standing?">
          <select className={fieldCls} value={km} onChange={(e) => setKm(e.target.value)}>
            <option value="">At the finish</option>
            {d.splitKm.map((k) => <option key={k} value={k}>At {k} km</option>)}
          </select>
        </Field>
      ) : null}
      {d && !d.gunStartedAt ? <p className="m-0 text-[14px]">The organiser has not started the clock for this distance.</p> : null}
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (Number(bib) > 0 && d?.gunStartedAt) record(Number(bib)); }}>
        <input className="h-16 min-w-0 flex-1 rounded-2xl border-2 border-line bg-surface text-center font-mono text-[34px] font-extrabold" inputMode="numeric" autoFocus placeholder="Bib" aria-label="Bib number" value={bib} onChange={(e) => setBib(e.target.value.replace(/\D/g, '').slice(0, 6))} />
        <Button type="submit" variant="primary" size="lg" className="h-16" disabled={!bib || !d?.gunStartedAt}>Record</Button>
      </form>
      {at ? null : <Button disabled={!d?.gunStartedAt} onClick={() => record(null)}>Someone crossed and I missed the bib</Button>}
      {marks.map((m) => (
        <Card key={m.id} className="flex items-center gap-3 p-3 text-[14px]">
          <span className="w-14 font-mono font-bold">{m.bib ?? '?'}</span>
          <span className="min-w-0 flex-1 truncate">{m.bib == null ? 'No bib yet' : (m.runner ?? 'Unknown bib')}</span>
          {m.bib == null ? (
            <Button size="sm" onClick={() => { const n = Number(window.prompt('Which bib was it?')); if (n > 0) void send('resolve', { markId: m.id, bib: n }); }}>Add bib</Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => void send(at ? 'void_split' : 'void_finish', { markId: m.id })}>Undo</Button>
        </Card>
      ))}
    </>
  );
}

function Golf({ sheet, send }: { sheet: Of<'golf'>; send: Send }) {
  const [hole, setHole] = useState(1);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const save = async () => {
    const scores = Object.entries(typed).filter(([, v]) => v !== '').map(([entryId, v]) => ({ entryId, holeNo: hole, strokes: Number(v) }));
    if (scores.length && (await send('golf', { scores }))) setTyped({});
  };
  return (
    <>
      <Field label="Hole">
        <select className={fieldCls} value={hole} onChange={(e) => { setHole(Number(e.target.value)); setTyped({}); }}>
          {Array.from({ length: sheet.holes }, (_, i) => <option key={i + 1} value={i + 1}>Hole {i + 1}</option>)}
        </select>
      </Field>
      {sheet.players.map((p) => (
        <Card key={p.id} className="flex items-center gap-3 p-3">
          <span className="min-w-0 flex-1 truncate text-[15px] font-bold">{p.name}</span>
          <input className="h-11 w-20 rounded-xl border border-line bg-surface text-center text-[20px] font-bold" inputMode="numeric" aria-label={`Strokes for ${p.name}`} value={typed[p.id] ?? String(p.scores[hole] ?? '')} onChange={(e) => setTyped({ ...typed, [p.id]: e.target.value.replace(/\D/g, '').slice(0, 2) })} />
        </Card>
      ))}
      <Button variant="primary" size="lg" disabled={!Object.values(typed).some((v) => v !== '')} onClick={() => void save()}>Save hole {hole}</Button>
    </>
  );
}

function Matches({ sheet, send }: { sheet: Of<'matches'>; send: Send }) {
  const [typed, setTyped] = useState<Record<string, { a?: string; b?: string; winner?: string }>>({});
  const open = sheet.matches.filter((m) => !m.finished);
  return (
    <>
      {open.length ? null : <p className="m-0 text-[14px]">No matches are waiting for a result.</p>}
      {open.map((m) => {
        const t = typed[m.id] ?? {};
        const set = (patch: typeof t) => setTyped({ ...typed, [m.id]: { ...t, ...patch } });
        const needsWinner = !sheet.pool && m.stage === 'knockout' && !!t.a && t.a === t.b;
        const ready = !!t.a && !!t.b && (!needsWinner || !!t.winner);
        return (
          <Card key={m.id} className="flex flex-col gap-2 p-3.5">
            {m.round ? <span className="text-[12px] font-bold text-muted">{m.round}{m.raceTo ? ` · race to ${m.raceTo}` : ''}</span> : null}
            {(['a', 'b'] as const).map((side) => (
              <label key={side} className="flex items-center gap-3">
                <span className="min-w-0 flex-1 truncate text-[15px] font-bold">{m[side]}</span>
                <input className="h-11 w-20 rounded-xl border border-line bg-surface text-center text-[20px] font-bold" inputMode="numeric" value={t[side] ?? ''} onChange={(e) => set({ [side]: e.target.value.replace(/\D/g, '').slice(0, 3) })} />
              </label>
            ))}
            {needsWinner ? (
              <select className={fieldCls} aria-label="Who won on penalties?" value={t.winner ?? ''} onChange={(e) => set({ winner: e.target.value })}>
                <option value="">Who won on penalties?</option>
                <option value="a">{m.a}</option>
                <option value="b">{m.b}</option>
              </select>
            ) : null}
            <Button
              variant="primary"
              disabled={!ready}
              onClick={() => {
                if (window.confirm(`Final result: ${m.a} ${t.a}, ${m.b} ${t.b}. Only the organiser can change it afterwards.`)) void send('match', { matchId: m.id, a: Number(t.a), b: Number(t.b), winner: t.winner });
              }}
            >
              Save result
            </Button>
          </Card>
        );
      })}
      {sheet.matches.filter((m) => m.finished).map((m) => (
        <p key={m.id} className="m-0 text-[13px] text-muted">{m.a} {m.scoreA} - {m.scoreB} {m.b}</p>
      ))}
    </>
  );
}

function Activity({ sheet, send }: { sheet: Of<'activity'>; send: Send }) {
  const [typed, setTyped] = useState<Record<string, string[]>>({});
  return (
    <>
      {sheet.events.length ? null : <p className="m-0 text-[14px]">The school has not added any events yet.</p>}
      {sheet.events.map((e) => {
        const picks = typed[e.id] ?? ['', '', ''];
        return (
          <Card key={e.id} className="flex flex-col gap-2 p-3.5">
            <strong className="text-[15px]">{e.name}</strong>
            {e.done ? (
              e.places.map((p) => <span key={p.place + p.name} className="text-[13px] text-muted">{p.place}. {p.name}</span>)
            ) : (
              <>
                {['1st', '2nd', '3rd'].map((label, i) => (
                  <select key={label} className={fieldCls} aria-label={`${label} in ${e.name}`} value={picks[i]} onChange={(x) => setTyped({ ...typed, [e.id]: picks.map((v, n) => (n === i ? x.target.value : v)) })}>
                    <option value="">{label} place</option>
                    {sheet.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                ))}
                <Button variant="primary" disabled={!picks[0]} onClick={() => void send('places', { eventId: e.id, places: picks.flatMap((unitId, i) => (unitId ? [{ place: i + 1, unitId }] : [])) })}>
                  Save places
                </Button>
              </>
            )}
          </Card>
        );
      })}
    </>
  );
}
