import { useDataChanged } from '../lib/dataChanged';
import PlacePin, { type Pinned } from '../components/PlacePin';
import { useCallback, useEffect, useState } from 'react';
import SportHeader from '../components/ui/SportHeader';
import { Link, useNavigate } from 'react-router-dom';
import { CircleDot, Plus } from 'lucide-react';
import { POOL_FORMAT_LABELS, POOL_FORMATS, POOL_GAME_LABELS, POOL_GAMES, instantIn } from '@chabuka/shared';
import type { PoolFormat } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import Leaders from '../components/pool/Leaders';
import RankingForm from '../components/pool/RankingForm';
import ReportFrames from '../components/pool/ReportFrames';
import { when } from '../components/pool/bits';
import { Check } from '../components/tie/parts';
import * as api from '../lib/pool';
import type { MyPool } from '../lib/pool';
import { Badge, Button, ButtonLink, Card, ErrorNote, ListRow, PageHeader, Section, Segmented, Sheet } from '../components/ui';
import { Field, fieldCls } from '../components/CompetitionForms';
import { myZone, myToday } from '../lib/place';

// Pool and billiards: a player's rating and challenges, the rankings, tournaments and their draws.

const STATUS: Record<string, string> = {
  proposed: 'Challenge sent',
  scheduled: 'To play',
  awaiting_confirmation: 'Waiting for confirmation',
  finished: 'Played',
  disputed: 'Disputed',
  declined: 'Declined',
  cancelled: 'Cancelled',
};

// --- /pool -----------------------------------------------------------------------------------------------------
export function PoolHomePage() {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [mine, setMine] = useState<MyPool | null>(null);
  const navigate = useNavigate();
  const [rankings, setRankings] = useState<{ id: string; name: string; runs: boolean }[]>([]);
  const [making, setMaking] = useState(false);
  const stopMaking = useCallback(() => setMaking(false), []);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!token) return;
    api.fetchMyPool(token).then(setMine).catch((e: Error) => setError(e.message));
    api.fetchMyRankings(token).then((r) => setRankings(r.rankings)).catch(() => setRankings([]));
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
        <Card className="flex flex-col gap-1 p-3.5">
          {(mine.ratings.length ? mine.ratings : [{ ...mine.rating, game: '8-ball' }]).map((r) => (
            <div key={r.game} className="flex items-center justify-between">
              <div>
                <p className="text-[13px] text-muted">Your {POOL_GAME_LABELS[r.game as keyof typeof POOL_GAME_LABELS] ?? r.game} rating</p>
                <p className="text-[28px] font-bold">{r.rating}</p>
              </div>
              <p className="text-[14px] text-muted">{r.played} played · {r.won} won</p>
            </div>
          ))}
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
            <ListRow key={t.id} to={`/pool/${t.id}`} title={t.name} sub={`${when(t.startsAt)} · ${t.wentBy ? 'Date has passed' : t.status === 'registration' ? 'Entries open' : t.status === 'live' ? 'In play' : t.status === 'finished' ? 'Finished' : t.status === 'cancelled' ? 'Cancelled' : t.status}${t.runs ? ' · You run it' : ''}`} />
          ))}
        </Section>
      ) : null}

      <Section title="Rankings" action={<Button size="sm" onClick={() => setMaking(true)}>New ranking</Button>}>
        {rankings.length ? <Card>{rankings.map((r) => <ListRow key={r.id} to={`/pool/ranking/${r.id}`} title={r.name} sub={r.runs ? 'You run it' : undefined} />)}</Card> : <p className="m-0 text-[14px] text-muted">Run several tournaments? A ranking adds up everyone’s finishes.</p>}
      </Section>
      {mine ? <Leaders token={token} first={mine.ratings[0]?.game ?? '8-ball'} /> : null}
      <RankingForm open={making} onClose={stopMaking} token={token} onSaved={(id) => navigate(`/pool/ranking/${id}`)} />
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
  const [twice, setTwice] = useState(false);
  const [everyDays, setEveryDays] = useState(7);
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
          ...(format === 'round_robin' ? { legs: twice ? 2 : 1, roundEveryDays: everyDays } : {}),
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
      {format === 'round_robin' ? (
        <>
          <Field label="When are the rounds?">
            <select className={fieldCls} value={everyDays} onChange={(e) => setEveryDays(Number(e.target.value))}>
              <option value={7}>One round a week</option>
              <option value={14}>One round every two weeks</option>
              <option value={0}>All on the same day</option>
            </select>
          </Field>
          <Check label="Everyone plays everyone twice" on={twice} onChange={setTwice} />
        </>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Race to (frames)"><input className={fieldCls} type="number" min={1} max={25} value={raceTo} onChange={(e) => setRaceTo(Number(e.target.value) || 3)} /></Field>
        <Field label="Most entries"><input className={fieldCls} type="number" min={2} max={128} value={field} onChange={(e) => setField(Number(e.target.value) || 16)} /></Field>
      </div>
      <Field label="Entry fee (0 = free)" hint="In your WaitApp account's currency. Paid entries are taken on WaitApp, from K20: fee K5 up to K100, 5% above."><input className={fieldCls} inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
      <Field label="Prizes" hint="Say what the winners get before anyone enters."><input className={fieldCls} value={prizes} onChange={(e) => setPrizes(e.target.value)} maxLength={300} placeholder="Winner K1,000, runner-up K400" /></Field>
      <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={adultsOnly} onChange={(e) => setAdultsOnly(e.target.checked)} /> 18+ only</label>
      <Button variant="primary" disabled={busy || name.trim().length < 1 || !area.trim() || !date} onClick={() => void create()}>
        Create tournament
      </Button>
    </div>
  );
}
