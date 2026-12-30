import { useEffect, useState } from 'react';
import CrowdField from '../CrowdField';
import type { Crowd } from '@chabuka/shared';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Check, Globe, Lock, Repeat, Users } from 'lucide-react';
import { LEVEL_LABELS, addDaysYmd, formatMoney, priceLine, sportsForSpace } from '@chabuka/shared';
import { runAction } from '../../lib/api';
import { fetchCircles } from '../../lib/circles';
import type { CircleListing } from '../../lib/circles';
import { fetchMyMatches, fetchSports } from '../../lib/matches';
import { supabase } from '../../lib/supabase';
import { fetchMyTeams } from '../../lib/teams';
import type { MyTeam } from '../../lib/teams';
import { longDay } from '../../lib/venueBooking';
import { startGuestBooking } from '../../lib/venuePublic';
import type { PublicSlot, PublicSpace } from '../../lib/venuePublic';
import { Button, Chip, ErrorNote, Sheet, cx } from '../ui';
import { Field, fieldCls } from '../CompetitionForms';
import { slotLength } from './SlotTypesEditor';

// Book a slot in three short steps: the slot, who is playing, then check and send. The bar at the bottom always shows
// the time and the price. A fixture or an existing game already says who is playing, so that step is left out.
// Without an account it is a private booking: name, phone and email, sent straight to the venue.

export interface BookingFixed {
  fixtureId?: string;
  matchId?: string;
  competitionId?: string;
  date?: string;
}

interface Made {
  id: string;
  date: string;
  status: string;
  checkoutUrl: string | null;
}

type Result =
  | { state: 'needs_confirm'; free: string[]; taken: string[] }
  | { state: 'requested'; linked: boolean; groupId: string | null; made: Made[]; failed: string[] };

type Purpose = 'team' | 'open' | 'private';
type Level = keyof typeof LEVEL_LABELS;

function Choice({ on, icon, title, body, onClick, children }: { on: boolean; icon: ReactNode; title: string; body: string; onClick: () => void; children?: ReactNode }) {
  return (
    <div className={cx('rounded-2xl border-2', on ? 'border-brand bg-brand-soft' : 'border-line bg-surface')}>
      <button type="button" onClick={onClick} aria-pressed={on} className="flex w-full cursor-pointer items-center gap-3 border-0 bg-transparent p-3.5 text-left text-ink">
        <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-full', on ? 'bg-brand text-on-brand' : 'bg-surface-2 text-muted')}>{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-bold">{title}</span>
          <span className="block text-[13px] text-muted">{body}</span>
        </span>
        {on ? <Check size={18} className="text-brand-text" /> : null}
      </button>
      {on && children ? <div className="flex flex-col gap-3 px-3.5 pb-3.5">{children}</div> : null}
    </div>
  );
}

function SportPick({ list, value, onChange }: { list: { id: string; name: string }[]; value: string; onChange: (id: string) => void }) {
  return (
    <Field label="Sport">
      <select className={fieldCls} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose</option>
        {list.map((s) => (
          <option key={s.id} value={s.id}>{s.name}</option>
        ))}
      </select>
    </Field>
  );
}

export default function BookingSheet({
  token,
  userId,
  venueId,
  space,
  date,
  slot,
  run = [slot],
  linked,
  sports,
  fixed,
  onClose,
  onDone,
  onSignIn,
}: {
  /** Absent for a guest. */
  token?: string;
  userId?: string;
  venueId: string;
  space: PublicSpace;
  date: string;
  slot: PublicSlot;
  /** Slot-type spaces: the picked slot and the free ones straight after it. */
  run?: PublicSlot[];
  linked: boolean;
  /** The venue's sport names, for a space that names none. */
  sports: string[];
  fixed?: BookingFixed;
  onClose: () => void;
  onDone: () => void;
  onSignIn?: () => void;
}) {
  const guest = !token;
  const navigate = useNavigate();
  const tee = space.booking_kind === 'tee' ? space.tee : null;
  const typed = !tee && !!space.sessions?.length;
  const asksWho = !guest && !tee && !fixed?.fixtureId && !fixed?.matchId && !fixed?.competitionId;

  const [step, setStep] = useState(0);
  const steps = asksWho ? ['Your slot', "Who's playing?", 'Check and send'] : ['Your slot', 'Check and send'];
  const current = steps[step]!;

  const [hours, setHours] = useState(1);
  const [count, setCount] = useState(1);
  const [players, setPlayers] = useState(1);
  const [repeat, setRepeat] = useState(false);
  const [weeks, setWeeks] = useState(4);

  const [purpose, setPurpose] = useState<Purpose | null>(null);
  const [teamId, setTeamId] = useState('');
  const [kind, setKind] = useState<'training' | 'match'>('training');
  const [crowd, setCrowd] = useState<Crowd | ''>('');
  const [opponent, setOpponent] = useState<{ id: string; name: string } | null>(null);
  const [opponentQuery, setOpponentQuery] = useState('');
  const [opponents, setOpponents] = useState<{ id: string; name: string; area: string | null }[]>([]);
  const [sportId, setSportId] = useState('');
  const [capacity, setCapacity] = useState(10);
  const [level, setLevel] = useState<Level | ''>('');
  const [circleId, setCircleId] = useState('');
  const [invite, setInvite] = useState(false);
  const [gameId, setGameId] = useState('');

  const [note, setNote] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [adult, setAdult] = useState(false);
  const [teams, setTeams] = useState<MyTeam[]>([]);
  const [circles, setCircles] = useState<CircleListing[]>([]);
  const [games, setGames] = useState<{ id: string; title: string }[]>([]);
  const [sportList, setSportList] = useState<{ id: string; name: string }[]>([]);
  // Only teams that play what this space is for. Until the sports have loaded, all of them.
  const fitting = sportList.length ? teams.filter((t) => sportList.some((s) => s.id === t.team.sport_id)) : teams;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    if (!asksWho || !userId) return;
    fetchMyTeams(userId)
      .then((list) => setTeams(list.filter((t) => t.role === 'owner' || t.role === 'captain')))
      .catch(() => setTeams([]));
    fetchCircles(userId)
      .then((list) => setCircles(list.filter((c) => c.isMember)))
      .catch(() => setCircles([]));
    fetchMyMatches(userId)
      .then((list) => setGames(list.filter((l) => l.match.organiser_id === userId && new Date(l.match.starts_at) > new Date()).map((l) => ({ id: l.match.id, title: l.match.title }))))
      .catch(() => setGames([]));
    fetchSports()
      .then((list) => {
        const played = sportsForSpace(list, space.sports, sports);
        setSportList(played);
        setSportId((cur) => (played.some((s) => s.id === cur) ? cur : played.length < list.length ? played[0]!.id : ''));
      })
      .catch(() => setSportList([]));
  }, [asksWho, userId, space, sports]);

  const team = fitting.find((t) => t.team.id === teamId)?.team;

  // Teams to challenge: same sport, found by name.
  useEffect(() => {
    if (!supabase || !team || opponentQuery.trim().length < 2) {
      setOpponents([]);
      return;
    }
    let live = true;
    void supabase
      .from('teams')
      .select('id,name,area')
      .eq('sport_id', team.sport_id)
      .neq('id', team.id)
      .ilike('name', `%${opponentQuery.trim().replace(/[%_]/g, '')}%`)
      .limit(6)
      .then(({ data }) => {
        if (live) setOpponents((data ?? []) as { id: string; name: string; area: string | null }[]);
      });
    return () => {
      live = false;
    };
  }, [team, opponentQuery]);

  const maxHours = tee || typed ? 0 : Math.min(8, slot.maxHours ?? 1);
  // A venue on WaitApp takes one slot type booking at a time.
  const maxCount = typed && !linked ? run.length : 1;
  const price = tee
    ? tee.pricePerPlayer
      ? `${formatMoney(tee.pricePerPlayer * players, space.currency)}, paid at the course`
      : 'Free'
    : priceLine({ hourly_price: typed ? slot.price : space.hourly_price, currency: space.currency }, typed ? count : hours, linked);
  const end = typed ? run[count - 1]?.end : tee ? slot.end : (() => {
    const [h, m] = slot.start.split(':').map(Number) as [number, number];
    return `${String((h + hours) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  })();
  // A slot named after its own length ("30 min") adds nothing next to the total.
  const length = slotLength((slot.minutes ?? 0) * count);
  const booked = !slot.name || slot.name === slotLength(slot.minutes ?? 0) ? length : `${slot.name}, ${length}`;
  const time = tee ? slot.start : `${slot.start} to ${end}`;
  const instant = space.booking_mode === 'instant';
  const lastDate = addDaysYmd(date, (weeks - 1) * 7);

  const whoReady =
    purpose === 'team' ? !!team : purpose === 'open' ? !!sportId && capacity >= 2 && !!crowd : purpose === 'private' ? !invite || !!sportId : false;
  const named = name.trim().length >= 2 && phone.trim().length >= 6;
  const contactReady = guest ? named && /^\S+@\S+\.\S+$/.test(email.trim()) && adult : !linked || named;
  const ready = current === "Who's playing?" ? whoReady || !!gameId : current === 'Check and send' ? contactReady : true;

  // A greyed button always says what it is waiting for.
  const missing = ready
    ? ''
    : current !== "Who's playing?"
      ? guest ? 'Add your name, phone and email, and tick the box.' : 'Add your name and phone for the venue.'
      : purpose === 'team' ? 'Choose a team you run.'
        : purpose === 'open' ? (!crowd ? 'Answer "Who is it for?".' : !sportId ? 'Choose the sport.' : 'Say how many people, 2 or more.')
          : purpose === 'private' ? 'Choose the sport.' : 'Choose who it is for.';

  const game = () => {
    if (purpose === 'team') return { kind, ...(kind === 'match' && opponent ? { opponentTeamId: opponent.id } : {}) };
    if (purpose === 'open') return { sportId, capacity, ...(crowd ? { crowd } : {}), ...(level ? { level } : {}), ...(circleId ? { circleId } : {}) };
    return invite ? { invite: true, sportId } : {};
  };

  const send = async (skipTaken: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (!token) {
        const r = await startGuestBooking({
          venueId,
          spaceId: space.id,
          date,
          startTime: slot.start,
          hours: tee || typed ? 1 : hours,
          ...(typed ? { sessionId: slot.sessionId, count } : {}),
          ...(tee ? { players } : {}),
          weeks: repeat ? weeks : 1,
          ...(note.trim() ? { note: note.trim() } : {}),
          name: name.trim(),
          phone: phone.trim(),
          email: email.trim(),
          ageConfirmed: adult,
        });
        // Their booking page is underneath, so coming back from paying lands on it.
        navigate(`/booking/${r.token}`);
        if (r.payUrl) window.location.assign(r.payUrl);
        return;
      }
      const r = await runAction<Result>(
        'request_space',
        {
          venueId,
          spaceId: space.id,
          date,
          startTime: slot.start,
          hours: tee || typed ? 1 : hours,
          ...(typed ? { sessionId: slot.sessionId, count } : {}),
          ...(tee ? { players } : {}),
          weeks: repeat ? weeks : 1,
          ...(gameId ? { matchId: gameId } : purpose ? { purpose, game: game(), ...(purpose === 'team' ? { teamId } : {}) } : {}),
          ...(fixed?.matchId ? { matchId: fixed.matchId } : {}),
          ...(fixed?.fixtureId ? { fixtureId: fixed.fixtureId } : {}),
          ...(fixed?.competitionId ? { competitionId: fixed.competitionId } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(linked ? { name: name.trim(), phone: phone.trim() } : {}),
          skipTaken,
        },
        token,
      );
      setResult(r);
      const pay = r.state === 'requested' && !r.failed.length ? r.made.find((m) => m.checkoutUrl)?.checkoutUrl : null;
      if (pay) window.location.assign(pay);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the request.');
    } finally {
      setBusy(false);
    }
  };

  /** Who hears what, and when, in the player's words. */
  const whoHears = (): string => {
    const once = instant && !linked && !slot.price ? 'As soon as you book' : 'Once the venue confirms (or you have paid, if it asks first)';
    if (gameId) return 'This is added to what you are already hosting.';
    if (purpose === 'team') {
      const extra = kind === 'match' && opponent ? ` ${opponent.name} get your challenge for this time.` : '';
      return `${once}, everyone in ${team?.name ?? 'the team'} is asked if they are in.${extra}`;
    }
    if (purpose === 'open') {
      const circle = circles.find((c) => c.circle.id === circleId)?.circle.name;
      return `${once}, it opens to players. People who follow this venue${circle ? ` and ${circle}` : ''} are told.`;
    }
    if (purpose === 'private') return invite ? 'Only the people you invite are told. It shows nowhere else.' : 'Nobody else is told. Others only see that the time is booked.';
    return 'Only you and the venue are told.';
  };

  if (result?.state === 'requested') {
    const pay = result.made.filter((m) => m.checkoutUrl);
    const sent = result.made.every((m) => m.status === 'confirmed') ? 'Booked' : 'Request sent';
    return (
      <Sheet open onClose={onDone} title={result.made.length > 1 ? `${sent}: ${result.made.length} weeks` : sent}>
        <div className="flex flex-col gap-3">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full text-white" style={{ background: 'var(--slot-mine)' }}>
            <Check size={30} strokeWidth={3} />
          </span>
          <p className="m-0 text-center text-[16px] font-bold">{space.name}, {longDay(date)}, {time}</p>
          <p className="m-0 text-center text-[14px]">
            {pay.length > 0
              ? 'Held for you. Pay now to keep it.'
              : sent === 'Booked'
                ? 'It is yours.'
                : linked
                  ? 'The venue answers through WaitApp. You will get a notification with the payment link once they accept.'
                  : 'The venue will confirm. You will get a notification, and your booking code appears under You, My bookings.'}
          </p>
          {asksWho ? <p className="m-0 text-center text-[13px] text-muted">{whoHears()}</p> : null}
          {result.failed.length > 0 ? <ErrorNote>{`These weeks could not be booked: ${result.failed.map(longDay).join(', ')}.`}</ErrorNote> : null}
          {pay.length > 0 ? (
            <a href={pay[0]!.checkoutUrl!} target="_blank" rel="noreferrer" className="text-center font-bold text-brand-text">
              {pay.length > 1 ? `Pay for all ${pay.length} weeks in one payment on WaitApp` : `Pay for ${longDay(pay[0]!.date)} on WaitApp`}
            </a>
          ) : null}
          <Button variant="primary" block onClick={onDone}>Done</Button>
        </div>
      </Sheet>
    );
  }

  const row = (label: string, value: string) => (
    <div className="flex justify-between gap-4 py-1.5 text-[14px]">
      <span className="shrink-0 text-muted">{label}</span>
      <span className="text-right font-semibold">{value}</span>
    </div>
  );

  return (
    <Sheet open onClose={onClose} title={current}>
      <div className="flex flex-col gap-4">
        <div className="flex gap-1.5" aria-label={`Step ${step + 1} of ${steps.length}`}>
          {steps.map((s, i) => (
            <span key={s} className={cx('h-1.5 flex-1 rounded-full', i <= step ? 'bg-brand' : 'bg-surface-3')} />
          ))}
        </div>

        {current === 'Your slot' ? (
          <>
            <div>
              <p className="m-0 text-[13px] font-semibold text-muted">{space.name}, {longDay(date)}</p>
              <p className="m-0 text-[28px] font-extrabold leading-tight tabular-nums">{time}</p>
              {typed ? <p className="m-0 text-[14px] font-semibold">{booked}</p> : null}
            </div>
            {tee ? (
              <div className="flex flex-wrap gap-2" role="group" aria-label="Golfers">
                {Array.from({ length: Math.max(1, slot.unitsFree) }, (_, i) => i + 1).map((n) => (
                  <Chip key={n} on={n === players} onClick={() => setPlayers(n)}>{n} {n === 1 ? 'golfer' : 'golfers'}</Chip>
                ))}
              </div>
            ) : null}
            {maxCount > 1 ? (
              <div>
                <p className="m-0 mb-1.5 text-[13px] font-semibold text-muted">How long? Each slot is {slotLength(slot.minutes)}.</p>
                <div className="flex flex-wrap gap-2" role="group" aria-label="How long">
                  {Array.from({ length: maxCount }, (_, i) => i + 1).map((n) => (
                    <Chip key={n} on={n === count} onClick={() => setCount(n)}>{slotLength((slot.minutes ?? 0) * n)}</Chip>
                  ))}
                </div>
              </div>
            ) : null}
            {maxHours > 1 ? (
              <div className="flex flex-wrap gap-2" role="group" aria-label="How long">
                {Array.from({ length: maxHours }, (_, i) => i + 1).map((h) => (
                  <Chip key={h} on={h === hours} onClick={() => setHours(h)}>{h} hour{h === 1 ? '' : 's'}</Chip>
                ))}
              </div>
            ) : null}
            <div className="rounded-2xl border border-line p-3">
              <label className="flex items-center gap-3">
                <input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} className="h-5 w-5 accent-[var(--brand)]" />
                <Repeat size={18} className="text-muted" />
                <span className="flex-1 text-[14px] font-semibold">Same time every week</span>
                {repeat ? (
                  <select value={weeks} onChange={(e) => setWeeks(Number(e.target.value))} className="h-9 rounded-lg border border-line bg-surface px-2 text-[14px]" aria-label="Number of weeks">
                    {[2, 3, 4, 6, 8, 10, 12].map((w) => (
                      <option key={w} value={w}>{w} weeks</option>
                    ))}
                  </select>
                ) : null}
              </label>
              {repeat ? <p className="m-0 mt-2 text-[13px] text-muted">Until {longDay(lastDate)}. We check every week is free before sending.</p> : null}
            </div>
          </>
        ) : null}

        {current === "Who's playing?" ? (
          <div className="flex flex-col gap-2.5">
            <Choice on={purpose === 'team' && !gameId} icon={<Users size={19} />} title="My team" body="Everyone in the team is asked if they are in." onClick={() => { setPurpose('team'); setGameId(''); setTeamId((t) => (fitting.some((x) => x.team.id === t) ? t : fitting[0]?.team.id || '')); }}>
              {fitting.length === 0 ? (
                <p className="m-0 text-[13px] text-muted">Only a team's owner or captain can book for it. You do not run a team that plays here yet.</p>
              ) : (
                <>
                  <Field label="Team">
                    <select className={fieldCls} value={teamId} onChange={(e) => { setTeamId(e.target.value); setOpponent(null); }}>
                      {fitting.map((t) => (
                        <option key={t.team.id} value={t.team.id}>{t.team.name}</option>
                      ))}
                    </select>
                  </Field>
                  <div className="flex gap-2" role="group" aria-label="Training or match">
                    <Chip on={kind === 'training'} onClick={() => setKind('training')}>Training</Chip>
                    <Chip on={kind === 'match'} onClick={() => setKind('match')}>A match</Chip>
                  </div>
                  {kind === 'match' ? (
                    opponent ? (
                      <div className="flex items-center justify-between rounded-xl border border-line bg-surface px-3 py-2 text-[14px]">
                        <span>Against <strong>{opponent.name}</strong></span>
                        <button type="button" onClick={() => setOpponent(null)} className="cursor-pointer border-0 bg-transparent text-[13px] font-bold text-brand-text">Change</button>
                      </div>
                    ) : (
                      <div>
                        <Field label="Challenge a team on Chabuka (optional)">
                          <input className={fieldCls} value={opponentQuery} onChange={(e) => setOpponentQuery(e.target.value)} placeholder="Type their name" />
                        </Field>
                        {opponents.map((o) => (
                          <button key={o.id} type="button" onClick={() => { setOpponent(o); setOpponentQuery(''); }} className="mt-1 flex w-full cursor-pointer justify-between rounded-xl border border-line bg-surface px-3 py-2 text-left text-[14px] text-ink">
                            <strong>{o.name}</strong>
                            <span className="text-muted">{o.area}</span>
                          </button>
                        ))}
                      </div>
                    )
                  ) : null}
                </>
              )}
            </Choice>
            <Choice on={purpose === 'open' && !gameId} icon={<Globe size={19} />} title="Open to others" body="Adults it is for can join. People who follow this venue are told." onClick={() => { setPurpose('open'); setGameId(''); }}>
              <CrowdField value={crowd} onChange={setCrowd} />
              <div className="grid grid-cols-2 gap-3">
                {sportList.length > 1 ? <SportPick list={sportList} value={sportId} onChange={setSportId} /> : null}
                <Field label="People in all">
                  <input className={fieldCls} type="number" min={2} max={100} value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} />
                </Field>
                <Field label="Level (optional)">
                  <select className={fieldCls} value={level} onChange={(e) => setLevel(e.target.value as Level | '')}>
                    <option value="">Any</option>
                    {(Object.keys(LEVEL_LABELS) as Level[]).map((l) => (
                      <option key={l} value={l}>{LEVEL_LABELS[l]}</option>
                    ))}
                  </select>
                </Field>
                {circles.length ? (
                  <Field label="Tell a circle (optional)">
                    <select className={fieldCls} value={circleId} onChange={(e) => setCircleId(e.target.value)}>
                      <option value="">No circle</option>
                      {circles.map((c) => (
                        <option key={c.circle.id} value={c.circle.id}>{c.circle.name}</option>
                      ))}
                    </select>
                  </Field>
                ) : null}
              </div>
            </Choice>
            <Choice on={purpose === 'private' && !gameId} icon={<Lock size={19} />} title="Private" body="Just a booking. It shows nowhere else." onClick={() => { setPurpose('private'); setGameId(''); }}>
              <label className="flex items-center gap-2.5 text-[14px]">
                <input type="checkbox" checked={invite} onChange={(e) => setInvite(e.target.checked)} className="h-5 w-5 accent-[var(--brand)]" />
                I want to invite people
              </label>
              {invite && sportList.length > 1 ? <SportPick list={sportList} value={sportId} onChange={setSportId} /> : null}
            </Choice>
            {games.length ? (
              <Field label="Or add it to something you already host">
                <select className={fieldCls} value={gameId} onChange={(e) => { setGameId(e.target.value); if (e.target.value) setPurpose(null); }}>
                  <option value="">Choose</option>
                  {games.map((g) => (
                    <option key={g.id} value={g.id}>{g.title}</option>
                  ))}
                </select>
              </Field>
            ) : null}
          </div>
        ) : null}

        {current === 'Check and send' ? (
          <>
            <div className="divide-y divide-line rounded-2xl border border-line px-3">
              {row('Where', space.name)}
              {row('When', `${longDay(date)}, ${time}`)}
              {typed ? row('Booking', booked) : null}
              {repeat ? row('Every week', `${weeks} weeks, until ${longDay(lastDate)}`) : null}
              {tee ? row('Golfers', String(players)) : null}
              {purpose === 'team' && team ? row('For', `${team.name}, ${kind === 'match' ? (opponent ? `match against ${opponent.name}` : 'a match') : 'training'}`) : null}
              {purpose === 'open' ? row('For', `Open to ${capacity} people`) : null}
              {purpose === 'private' ? row('For', 'Private') : null}
              {row(repeat ? 'Price each week' : 'Price', price ?? 'Free')}
            </div>
            {asksWho ? <p className="m-0 rounded-xl bg-surface-2 px-3 py-2.5 text-[13px] font-semibold">{whoHears()}</p> : null}
            {linked || guest ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Your name">
                  <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" />
                </Field>
                <Field label="Phone for the venue">
                  <input className={fieldCls} value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} inputMode="tel" autoComplete="tel" />
                </Field>
              </div>
            ) : null}
            {guest ? (
              <>
                <Field label="Email, for your ticket">
                  <input className={fieldCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={120} autoComplete="email" />
                </Field>
                <label className="flex items-start gap-2.5 text-[13px]">
                  <input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--brand)]" />
                  <span>
                    I am 18 or older and agree to the <a href="/terms" target="_blank" rel="noreferrer" className="text-brand-text">terms</a> and{' '}
                    <a href="/privacy" target="_blank" rel="noreferrer" className="text-brand-text">privacy policy</a>.
                  </span>
                </label>
                {onSignIn ? (
                  <button type="button" onClick={onSignIn} className="cursor-pointer self-start border-0 bg-transparent p-0 text-[13px] font-bold text-brand-text">
                    Have an account? Sign in to book for a team or open a game
                  </button>
                ) : null}
              </>
            ) : null}
            <Field label="Note for the venue (optional)">
              <input className={fieldCls} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. we need bibs" />
            </Field>
          </>
        ) : null}

        {result?.state === 'needs_confirm' ? (
          <div className="flex flex-col gap-2 rounded-xl border border-line p-3">
            <p className="m-0 text-[14px] font-semibold">{result.taken.length} of {result.taken.length + result.free.length} weeks are already taken:</p>
            <p className="m-0 text-[13px] text-muted">{result.taken.map(longDay).join(', ')}</p>
            <Button variant="primary" block disabled={busy} onClick={() => void send(true)}>
              Request the {result.free.length} free week{result.free.length === 1 ? '' : 's'}
            </Button>
          </div>
        ) : null}
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        {missing ? <p className="m-0 text-[13px] font-semibold text-muted" role="status">{missing}</p> : null}

        <div className="sticky -bottom-5 -mx-4 -mb-5 flex items-center gap-3 border-t border-line bg-surface px-4 py-3">
          {step > 0 ? (
            <button type="button" onClick={() => { setStep(step - 1); setResult(null); setError(null); }} aria-label="Back" className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border border-line bg-surface text-ink">
              <ArrowLeft size={18} />
            </button>
          ) : null}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-bold tabular-nums">{time}</span>
            <span className="block truncate text-[13px] text-muted">{price}</span>
          </span>
          {current !== 'Check and send' ? (
            <Button variant="primary" size="lg" disabled={!ready} onClick={() => setStep(step + 1)}>Next</Button>
          ) : result?.state === 'needs_confirm' ? null : (
            <Button variant="primary" size="lg" disabled={busy || !ready} onClick={() => void send(false)}>
              {busy ? 'Sending…' : instant ? (slot.price ? 'Book and pay' : 'Book') : 'Request'}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}
