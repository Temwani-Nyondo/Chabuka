import { useDataChanged } from '../lib/dataChanged';
import PlacePin, { type Pinned } from '../components/PlacePin';
import { useCallback, useEffect, useState } from 'react';
import SportHeader from '../components/ui/SportHeader';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CircleDot, Plus, Trophy } from 'lucide-react';
import { POOL_FORMAT_LABELS, POOL_FORMATS, POOL_GAME_LABELS, POOL_GAMES, formatMoney, isDrawFormat, instantIn } from '@chabuka/shared';
import type { PoolFormat } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import ScoreInput from '../components/ScoreInput';
import * as api from '../lib/pool';
import type { MyPool, PoolEventView, PoolMatchView, PoolTableRow } from '../lib/pool';
import { Badge, Button, ButtonLink, Card, EmptyState, ErrorNote, ListRow, PageHeader, Section, Segmented, Sheet, PageSkeleton } from '../components/ui';
import { Field, fieldCls } from '../components/CompetitionForms';
import DrawView from '../components/draw/DrawView';
import DrawSetup from '../components/draw/DrawSetup';
import DayBoard from '../components/day/DayBoard';
import { boxesFromPool } from '../lib/draw';
import { myZone, myToday } from '../lib/place';

// Pool and billiards: a player's rating and challenges, the rankings, tournaments and their draws.

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: myZone() }) : '';

const STATUS: Record<string, string> = {
  proposed: 'Challenge sent',
  scheduled: 'To play',
  awaiting_confirmation: 'Waiting for confirmation',
  finished: 'Played',
  disputed: 'Disputed',
  declined: 'Declined',
  cancelled: 'Cancelled',
};

/** Frames entry for one match: the two scores, then report. A scoreboard's score is only replaced after saying so. */
function ReportFrames({
  raceTo,
  names,
  current,
  busy,
  onSave,
}: {
  raceTo: number;
  names: [string, string];
  /** The result being corrected. */
  current?: [number, number];
  busy: boolean;
  onSave: (a: number, b: number, over: { replace?: boolean; endBoard?: boolean }) => Promise<unknown>;
}) {
  const [a, setA] = useState<number | null>(current?.[0] ?? null);
  const [b, setB] = useState<number | null>(current?.[1] ?? null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const valid = a !== null && b !== null && ((a === raceTo && b < raceTo) || (b === raceTo && a < raceTo));
  const boardDiffers = !!problem?.includes('yours replaces it');
  const save = (endBoard: boolean) => {
    if (a === null || b === null) return;
    setSaving(true);
    setProblem(null);
    onSave(a, b, { ...(current ? { replace: true } : {}), ...(endBoard ? { endBoard: true } : {}) })
      .catch((e: unknown) => setProblem(e instanceof Error ? e.message : 'That did not work.'))
      .finally(() => setSaving(false));
  };
  const off = busy || saving;
  return (
    <div className="mt-2 flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2">
        <ScoreInput name={names[0]} unit="frames" max={raceTo} value={a} onChange={setA} disabled={off} />
        <ScoreInput name={names[1]} unit="frames" max={raceTo} value={b} onChange={setB} disabled={off} />
      </div>
      <p className="m-0 text-center text-[12px] text-muted">Race to {raceTo}: one side has exactly {raceTo}.</p>
      <ErrorNote>{problem}</ErrorNote>
      <Button size="sm" variant="primary" disabled={off || !valid || (!!current && a === current[0] && b === current[1])} onClick={() => save(boardDiffers)}>
        {saving ? 'Saving…' : boardDiffers ? `Use ${a}-${b} and close the scoreboard` : current && valid ? `Change ${current[0]}-${current[1]} to ${a}-${b}` : 'Report the result'}
      </Button>
    </div>
  );
}

// --- /pool -----------------------------------------------------------------------------------------------------
export function PoolHomePage() {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [mine, setMine] = useState<MyPool | null>(null);
  const [ranks, setRanks] = useState<Awaited<ReturnType<typeof api.fetchRankings>>['players']>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!token) return;
    api.fetchMyPool(token).then(setMine).catch((e: Error) => setError(e.message));
    api.fetchRankings(token).then((r) => setRanks(r.players)).catch(() => setRanks([]));
  }, [token]);
  useEffect(load, [load]);
  useDataChanged(load);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 pb-24 pt-4">
      <PageHeader title="Pool and billiards" sub="Challenges, tournaments and the rankings." actions={<ButtonLink to="/pool/new" size="sm" variant="primary" icon={<Plus size={15} />}>Tournament</ButtonLink>} />
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {mine ? (
        <Card>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[13px] text-muted">Your rating</p>
              <p className="text-[28px] font-bold">{mine.rating.rating}</p>
            </div>
            <p className="text-[14px] text-muted">{mine.rating.played} played · {mine.rating.won} won</p>
          </div>
          <p className="mt-1 text-[13px] text-muted">Challenge someone from their profile. Results confirmed by both players count.</p>
        </Card>
      ) : null}

      <Section title="Your matches">
        {mine && mine.challenges.length === 0 ? <p className="text-[14px] text-muted">No challenges yet.</p> : null}
        <ul className="flex flex-col gap-2">
          {mine?.challenges.map((c) => {
            const mineScore = c.iAmA ? c.framesA : c.framesB;
            const theirs = c.iAmA ? c.framesB : c.framesA;
            const iWon = c.winner && (c.winner === 'a') === c.iAmA;
            return (
              <li key={c.id} className="rounded-xl border border-line px-3 py-2 text-[14px]">
                <div className="flex items-center justify-between gap-2">
                  <span><strong>v {c.opponent}</strong> <span className="text-muted">· {POOL_GAME_LABELS[c.game as keyof typeof POOL_GAME_LABELS] ?? c.game} · race to {c.raceTo}</span></span>
                  <Badge tone={c.status === 'finished' ? (iWon ? 'brand' : 'muted') : c.status === 'disputed' ? 'live' : 'neutral'}>
                    {c.status === 'finished' ? `${iWon ? 'Won' : 'Lost'} ${mineScore}-${theirs}` : c.incoming ? 'Challenged you' : STATUS[c.status] ?? c.status}
                  </Badge>
                </div>
                {c.startsAt ? <p className="text-[13px] text-muted">{when(c.startsAt)}</p> : null}
                {c.incoming ? (
                  <div className="mt-2 flex gap-2">
                    <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => api.respondChallenge(token, c.id, true))}>Accept</Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.respondChallenge(token, c.id, false))}>Decline</Button>
                  </div>
                ) : null}
                {c.status === 'scheduled' || (c.status === 'disputed') ? (
                  <ReportFrames
                    raceTo={c.raceTo}
                    names={['You', c.opponent]}
                    busy={busy}
                    onSave={(mineF, theirsF, over) => api.reportFrames(token, c.id, c.iAmA ? mineF : theirsF, c.iAmA ? theirsF : mineF, over).then(load)}
                  />
                ) : null}
                {c.toConfirm ? (
                  <div className="mt-2 flex items-center gap-2">
                    <span className="text-[13px]">They reported {mineScore}-{theirs} to you{mineScore > theirs ? '' : ' (them)'}.</span>
                    <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => api.confirmFrames(token, c.id))}>Confirm</Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.disputeFrames(token, c.id))}>Dispute</Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Section>

      {mine?.tournaments.length ? (
        <Section title="Your tournaments">
          {mine.tournaments.map((t) => (
            <ListRow key={t.id} to={`/pool/${t.id}`} title={t.name} sub={`${when(t.startsAt)} · ${t.status === 'registration' ? 'Entries open' : t.status === 'live' ? 'In play' : t.status}`} />
          ))}
        </Section>
      ) : null}

      <Section title="Rankings">
        {ranks.length === 0 ? (
          <EmptyState icon={<Trophy size={22} />} title="No rankings yet" body="Players appear here after three confirmed matches." />
        ) : (
          <ol className="flex flex-col divide-y divide-line">
            {ranks.map((r) => (
              <li key={r.userId} className="flex items-center gap-3 py-2 text-[14px]">
                <span className="w-6 text-right font-semibold text-muted">{r.rank}</span>
                <Link to={`/players/${r.userId}`} className="flex-1 font-semibold">{r.name}</Link>
                <span className="text-muted">{r.won}/{r.played}</span>
                <span className="w-12 text-right font-bold">{r.rating}</span>
              </li>
            ))}
          </ol>
        )}
      </Section>
    </div>
  );
}

/** A challenge button for someone's profile. */
export function PoolChallengeButton({ opponentId, opponentName }: { opponentId: string; opponentName: string }) {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [open, setOpen] = useState(false);
  const [game, setGame] = useState<(typeof POOL_GAMES)[number]>('8-ball');
  const [raceTo, setRaceTo] = useState(3);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button size="sm" icon={<CircleDot size={15} />} onClick={() => setOpen(true)}>Pool</Button>
      <Sheet open={open} onClose={() => setOpen(false)} title={`Challenge ${opponentName}`}>
        <div className="flex flex-col gap-3">
          <Field label="Game">
            <select className={fieldCls} value={game} onChange={(e) => setGame(e.target.value as typeof game)}>
              {POOL_GAMES.map((g) => <option key={g} value={g}>{POOL_GAME_LABELS[g]}</option>)}
            </select>
          </Field>
          <Field label="Race to (frames)">
            <input className={fieldCls} type="number" min={1} max={25} value={raceTo} onChange={(e) => setRaceTo(Math.max(1, Math.min(25, Number(e.target.value) || 1)))} />
          </Field>
          {msg ? <p className="text-[14px]">{msg}</p> : null}
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              api
                .challengePlayer(token, { opponentId, game, raceTo })
                .then(() => setMsg('Challenge sent. It shows under Pool when they answer.'))
                .catch((e: Error) => setMsg(e.message))
                .finally(() => setBusy(false));
            }}
          >
            Send challenge
          </Button>
        </div>
      </Sheet>
    </>
  );
}

// --- /pool/new -------------------------------------------------------------------------------------------------
export function PoolCreatePage() {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [area, setArea] = useState('');
  const [place, setPlace] = useState<Pinned>({ location: '', lat: null, lng: null });
  const [date, setDate] = useState('');
  const [time, setTime] = useState('18:00');
  const [game, setGame] = useState<(typeof POOL_GAMES)[number]>('8-ball');
  const [play, setPlay] = useState<'singles' | 'doubles'>('singles');
  const [format, setFormat] = useState<PoolFormat>('knockout');
  const [raceTo, setRaceTo] = useState(3);
  const [field, setField] = useState(16);
  const [fee, setFee] = useState('');
  const [prizes, setPrizes] = useState('');
  const [adultsOnly, setAdultsOnly] = useState(true);
  const [groupSize, setGroupSize] = useState(4);
  const [advance, setAdvance] = useState(2);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const { competitionId } = await api.createPoolEvent(token, {
        name,
        area,
        ...(place.location.trim() ? { location: place.location.trim() } : {}),
        ...(place.lat != null ? { locationLat: place.lat, locationLng: place.lng } : {}),
        settings: {
          game,
          play,
          format,
          raceTo,
          groupSize,
          advancePerGroup: advance,
          startsAt: instantIn(date, time, myZone()).toISOString(),
          entryFee: Number(fee) || 0,
          ...(prizes ? { prizes } : {}),
          fieldLimit: field,
          adultsOnly,
        },
      });
      navigate(`/pool/${competitionId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the tournament.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-4 px-4 pb-24 pt-4">
      <Link to="/pool" className="text-[13px] font-semibold text-muted">← Pool and billiards</Link>
      <SportHeader sport={game === 'snooker' ? 'snooker' : 'pool'} title="Pool tournament" sub="Your rules: game, format, race and prizes." />
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      <Field label="Name"><input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Friday night 8-ball" /></Field>
      <PlacePin label="Where (bar or club)" value={place} onChange={(p, near) => { setPlace(p); setArea(near ?? (p.lat == null ? p.location.slice(0, 80) : area || p.location.slice(0, 80))); }} />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date"><input className={fieldCls} type="date" value={date} min={myToday()} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Start"><input className={fieldCls} type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
      </div>
      <Field label="Game">
        <select className={fieldCls} value={game} onChange={(e) => setGame(e.target.value as typeof game)}>
          {POOL_GAMES.map((g) => <option key={g} value={g}>{POOL_GAME_LABELS[g]}</option>)}
        </select>
      </Field>
      <Segmented label="Play" options={[{ value: 'singles', label: 'Singles' }, { value: 'doubles', label: 'Doubles' }]} value={play} onChange={setPlay} />
      <Field label="Format">
        <select className={fieldCls} value={format} onChange={(e) => setFormat(e.target.value as PoolFormat)}>
          {POOL_FORMATS.map((f) => <option key={f} value={f}>{POOL_FORMAT_LABELS[f]}</option>)}
        </select>
      </Field>
      {format === 'groups_knockout' ? (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Players per group"><input className={fieldCls} type="number" min={3} max={8} value={groupSize} onChange={(e) => setGroupSize(Number(e.target.value) || 4)} /></Field>
          <Field label="Go through per group"><input className={fieldCls} type="number" min={1} max={4} value={advance} onChange={(e) => setAdvance(Number(e.target.value) || 2)} /></Field>
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Race to (frames)"><input className={fieldCls} type="number" min={1} max={25} value={raceTo} onChange={(e) => setRaceTo(Number(e.target.value) || 3)} /></Field>
        <Field label="Most entries"><input className={fieldCls} type="number" min={2} max={128} value={field} onChange={(e) => setField(Number(e.target.value) || 16)} /></Field>
      </div>
      <Field label="Entry fee (0 = free)" hint="In your WaitApp account's currency. Paid entries are taken on WaitApp."><input className={fieldCls} inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
      <Field label="Prizes" hint="Say what the winners get before anyone enters."><input className={fieldCls} value={prizes} onChange={(e) => setPrizes(e.target.value)} maxLength={300} placeholder="Winner K1,000, runner-up K400" /></Field>
      <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={adultsOnly} onChange={(e) => setAdultsOnly(e.target.checked)} /> 18+ only</label>
      <Button variant="primary" disabled={busy || name.trim().length < 1 || !area.trim() || !date} onClick={() => void create()}>
        Create tournament
      </Button>
    </div>
  );
}

// --- /pool/:id -------------------------------------------------------------------------------------------------
function Table({ rows }: { rows: PoolTableRow[] }) {
  return (
    <table className="w-full text-[14px]">
      <thead className="text-left text-[12px] text-muted">
        <tr><th className="py-1">Player</th><th>P</th><th>W</th><th>L</th><th>Frames</th></tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="border-t border-line">
            <td className="py-1.5">{r.name}</td><td>{r.played}</td><td>{r.won}</td><td>{r.lost}</td><td>{r.framesFor}-{r.framesAgainst}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function PoolEventPage() {
  const navigate = useNavigate();
  const { id = '' } = useParams();
  const { session, profile } = useAuth();
  const token = session?.access_token ?? '';
  const [v, setV] = useState<PoolEventView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [player, setPlayer] = useState('');
  const [partner, setPartner] = useState('');

  const load = useCallback(() => {
    if (!token) return;
    api.fetchPoolEvent(token, id).then(setV).catch((e: Error) => setError(e.message));
  }, [token, id]);
  useEffect(load, [load]);
  useDataChanged(load);
  useEffect(() => {
    if (profile?.name && !player) setPlayer(profile.name);
  }, [profile?.name, player]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  const [correcting, setCorrecting] = useState<string | null>(null);

  if (!v) return <div className="mx-auto max-w-2xl px-4 pt-4">{error ? <ErrorNote>{error}</ErrorNote> : <PageSkeleton />}</div>;
  const s = v.settings;
  // Matches grouped by stage and round in playing order (the draw's bracket keeps losers' rounds apart).
  const keyOf = (m: PoolMatchView) => `${m.stage}|${m.bracket ?? ''}|${m.stage === 'group' ? m.group : m.round}`;
  const ordered = [...v.matches].sort((x, y) => (x.matchNo ?? 0) - (y.matchNo ?? 0));
  const rounds = [...new Set(ordered.map(keyOf))];
  const drawBoxes = boxesFromPool(v.matches, v.entries);
  const matchLine = (m: PoolMatchView) => (
    <li key={m.id} id={`match-${m.id}`} className="rounded-xl border border-line px-3 py-2 text-[14px]">
      <div className="flex items-center justify-between gap-2">
        <span>
          {m.matchNo != null ? <span className="tnum mr-1.5 text-[12px] font-extrabold text-muted">#{m.matchNo}</span> : null}
          {m.court ? <span className="mr-1.5 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-bold text-muted">{m.court}</span> : null}
          <span className={m.winner === 'a' ? 'font-bold' : ''}>{m.a}</span>
          <span className="text-muted"> v </span>
          <span className={m.winner === 'b' ? 'font-bold' : ''}>{m.b}</span>
        </span>
        <span className="text-muted">{m.status === 'finished' || m.status === 'awaiting_confirmation' ? `${m.framesA}-${m.framesB}` : ''} {m.status !== 'scheduled' && m.status !== 'finished' ? `· ${STATUS[m.status] ?? m.status}` : ''}</span>
      </div>
      {v.status !== 'cancelled' && (v.organiser || m.mine) && m.a !== 'To be decided' && m.b !== 'To be decided' && ['scheduled', 'disputed', 'awaiting_confirmation'].includes(m.status) && !(m.status === 'awaiting_confirmation' && !v.organiser) ? (
        <ReportFrames raceTo={s.raceTo} names={[m.a, m.b]} busy={busy} onSave={(a, b, over) => api.reportFrames(token, m.id, a, b, over).then(load)} />
      ) : null}
      {v.status !== 'cancelled' && v.organiser && m.status === 'finished' && m.a !== 'To be decided' && m.b !== 'To be decided' ? (
        correcting === m.id ? (
          <>
            <ReportFrames
              raceTo={s.raceTo}
              names={[m.a, m.b]}
              current={[m.framesA, m.framesB]}
              busy={busy}
              onSave={(a, b, over) =>
                api.reportFrames(token, m.id, a, b, over).then(() => {
                  setCorrecting(null);
                  load();
                })
              }
            />
            <Button size="sm" variant="ghost" onClick={() => setCorrecting(null)}>Keep it as it is</Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setCorrecting(m.id)}>Correct result</Button>
        )
      ) : null}
      {m.status === 'awaiting_confirmation' && m.mine && !m.reportedByMe ? (
        <div className="mt-2 flex gap-2">
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => api.confirmFrames(token, m.id))}>Confirm {m.framesA}-{m.framesB}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => api.disputeFrames(token, m.id))}>Dispute</Button>
        </div>
      ) : null}
    </li>
  );

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 pb-24 pt-4">
      <PageHeader
        title={v.name}
        sub={`${when(s.startsAt)}${v.location ? ` · ${v.location}` : ''}${v.area ? ` · ${v.area}` : ''}`}
        back="/pool"
      />
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {v.status === 'cancelled' ? (
        <Card className="flex flex-col gap-1 p-3.5">
          <strong className="text-[16px] text-danger">This tournament was cancelled</strong>
          <span className="text-[13px] text-muted">No more matches will be played.{v.myEntries.length && s.entryFee > 0 ? ' If you paid for an entry, ask the organiser for your refund.' : ''}</span>
        </Card>
      ) : null}
      <Card className="p-3.5">
        <div className="flex flex-wrap gap-2">
          <Badge>{POOL_GAME_LABELS[s.game]}</Badge>
          <Badge>{s.play === 'doubles' ? 'Doubles' : 'Singles'}</Badge>
          <Badge>{POOL_FORMAT_LABELS[s.format]}</Badge>
          <Badge>Race to {s.raceTo}</Badge>
          {s.adultsOnly ? <Badge>18+</Badge> : null}
          <Badge tone="brand">{s.entryFee > 0 ? formatMoney(s.entryFee, v.currency) : 'Free entry'}</Badge>
        </div>
        {s.prizes ? <p className="mt-2 text-[14px]"><strong>Prizes:</strong> {s.prizes}</p> : null}
        {v.description ? <p className="mt-2 text-[14px] text-muted">{v.description}</p> : null}
      </Card>

      {v.status === 'registration' ? (
        <Section title={`Enter (${v.spotsLeft} ${v.spotsLeft === 1 ? 'place' : 'places'} left)`}>
          {v.myEntries.length ? (
            <div className="flex items-center justify-between gap-2 text-[14px]">
              <span>You're entered{v.myEntries.some((e) => e.status === 'pending_payment') ? ' (payment pending)' : ''}.</span>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => { if (window.confirm('Withdraw your entry?')) void run(() => api.cancelPoolEntry(token, v.myEntries[0]!.id)); }}>Withdraw</Button>
            </div>
          ) : !v.checkoutOpen ? (
            <p className="text-[14px] text-muted">Paid entry opens soon.</p>
          ) : (
            <div className="flex flex-col gap-2">
              <Field label="Player name"><input className={fieldCls} value={player} onChange={(e) => setPlayer(e.target.value)} /></Field>
              {s.play === 'doubles' ? <Field label="Partner"><input className={fieldCls} value={partner} onChange={(e) => setPartner(e.target.value)} /></Field> : null}
              <Button
                variant="primary"
                disabled={busy || player.trim().length < 2 || (s.play === 'doubles' && partner.trim().length < 2)}
                onClick={() =>
                  void run(async () => {
                    const r = await api.enterPool(token, { competitionId: v.id, playerName: player, ...(s.play === 'doubles' ? { partnerName: partner } : {}) });
                    if (r.checkoutUrl) window.location.href = r.checkoutUrl;
                  })
                }
              >
                {s.entryFee > 0 ? `Enter and pay ${formatMoney(s.entryFee, v.currency)}` : 'Enter'}
              </Button>
            </div>
          )}
        </Section>
      ) : null}

      {v.organiser && v.status !== 'cancelled' ? (
        <Section title="Organiser">
          <div className="flex flex-wrap gap-2">
            {s.entryFee > 0 && !v.checkoutOpen ? <Button size="sm" disabled={busy} onClick={() => void run(() => api.openPoolEntries(token, v.id))}>Open paid entries</Button> : null}
            {v.status === 'registration' || (v.status === 'live' && !v.matches.some((m) => m.status === 'finished')) ? (
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => api.drawPool(token, v.id))}>{v.matches.length ? 'Redo the draw' : 'Make the draw'}</Button>
            ) : null}
            {s.format === 'groups_knockout' && v.status === 'live' && !v.matches.some((m) => m.stage === 'knockout') ? (
              <Button size="sm" disabled={busy} onClick={() => void run(() => api.startPoolKnockout(token, v.id))}>Start the knockout</Button>
            ) : null}
            {v.status !== 'finished' ? (
              <Button
                size="sm"
                variant="danger"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(`Cancel ${v.name}? Entrants are told and it cannot be undone.${s.entryFee > 0 ? ' Paid entries are not refunded automatically: refund them on WaitApp.' : ''}`)) return;
                  void run(() => api.cancelPool(token, v.id));
                }}
              >
                Cancel the tournament
              </Button>
            ) : null}
          </div>
          {v.status === 'registration' && s.format !== 'round_robin' ? (
            <div className="mt-3">
              <DrawSetup
                format={s.format}
                entrants={v.entries.filter((e) => e.status === 'confirmed').length}
                noun="players"
                ratingHelp="Chabuka pool rating (unrated players go last)"
                value={{ seedingMethod: s.seedingMethod, protectedSeeds: s.protectedSeeds, thirdPlace: s.thirdPlace, secondChanceUntil: s.secondChanceUntil }}
                onChange={async (patch) => {
                  await api.updatePoolSettings(token, v.id, { ...s, ...patch, secondChanceUntil: patch.secondChanceUntil ?? s.secondChanceUntil });
                  load();
                }}
                loadPreview={async () => {
                  const p = await api.previewPoolDraw(token, v.id);
                  return { ...p, seeds: p.seeds.map((x) => ({ seed: x.seed, id: x.entryId, name: x.name })) };
                }}
                saveOrder={async (order) => {
                  await api.setPoolSeeds(token, v.id, order);
                  load();
                }}
              />
            </div>
          ) : null}
          <p className="mt-2 text-[13px] text-muted">You can enter or correct any result; a correction moves the right players on until their next match is played. Players report and the opponent confirms.</p>
        </Section>
      ) : null}

      {drawBoxes.length && (isDrawFormat(s.format) || s.format === 'groups_knockout') ? (
        <Section title={s.format === 'groups_knockout' ? 'Knockout' : 'The draw'}>
          <DrawView boxes={drawBoxes} onOpen={(b) => navigate(`/match/pool/${b.id}`)} />
        </Section>
      ) : null}

      {v.organiser && v.status === 'live' ? (
        <Section title="Day board">
          <DayBoard token={token} competitionId={v.id} onChanged={load} />
        </Section>
      ) : null}

      {v.league ? <Section title="Table"><Table rows={v.league} /></Section> : null}
      {v.groups.map((g) => (
        <Section key={g.label} title={`Group ${g.label}`}><Table rows={g.table} /></Section>
      ))}

      {rounds.length ? (
        <Section title="Matches">
          <div className="flex flex-col gap-4">
            {rounds.map((key) => {
              const ms = ordered.filter((m) => keyOf(m) === key);
              return (
                <div key={key}>
                  <h3 className="mb-2 text-[13px] font-semibold text-muted">{ms[0]?.roundName}</h3>
                  <ul className="flex flex-col gap-2">{ms.map(matchLine)}</ul>
                </div>
              );
            })}
          </div>
        </Section>
      ) : null}

      <Section title={`Entries (${v.entries.filter((e) => e.status === 'confirmed').length})`}>
        <ul className="flex flex-col gap-1 text-[14px]">
          {v.entries.map((e) => (
            <li key={e.id} className="flex justify-between">
              <span>{e.seed ? <span className="text-muted">{e.seed}. </span> : null}{e.name}{e.mine ? ' (you)' : ''}</span>
              {e.status !== 'confirmed' ? <span className="text-muted">payment pending</span> : null}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
