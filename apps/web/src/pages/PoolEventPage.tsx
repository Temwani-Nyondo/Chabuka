import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { CalendarClock, ListPlus, Play, Repeat, Users } from 'lucide-react';
import { POOL_FORMAT_LABELS, POOL_GAME_LABELS, formatMoney, isDrawFormat } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import * as api from '../lib/pool';
import type { PoolEventView, PoolMatchView } from '../lib/pool';
import { drawText, inviteText, resultsText, tableText } from '../lib/poolShare';
import { boxesFromPool } from '../lib/draw';
import { useDataChanged } from '../lib/dataChanged';
import { Badge, Button, Card, ErrorNote, PageHeader, PageSkeleton, Section, buttonClass } from '../components/ui';
import { Field, fieldCls } from '../components/CompetitionForms';
import DrawView from '../components/draw/DrawView';
import DrawSetup from '../components/draw/DrawSetup';
import DayBoard from '../components/day/DayBoard';
import AddPlayers from '../components/pool/AddPlayers';
import Entries from '../components/pool/Entries';
import LatePlayer from '../components/pool/LatePlayer';
import MatchLine from '../components/pool/MatchLine';
import Starts from '../components/pool/Starts';
import { MovePool, RunAgain } from '../components/pool/Dates';
import { PoolTable, ShareButton, useRun, when } from '../components/pool/bits';

// One pool tournament: enter it, follow it, and (for the organiser) run it. Anyone with the link can read it; entering
// and scoring ask who you are.

/** /p/:id, the link people share. Signed in, it opens inside the app. */
export function PoolSharedPage() {
  const { loading, user } = useAuth();
  const { id = '' } = useParams();
  if (loading) return <PageSkeleton />;
  return user ? <Navigate to={`/pool/${id}`} replace /> : <PoolEventPage />;
}

type Doing = 'add' | 'late' | 'starts' | 'move' | 'again' | null;

export function PoolEventPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { id = '' } = useParams();
  const { loading, session, profile } = useAuth();
  const token = session?.access_token ?? null;
  const [v, setV] = useState<PoolEventView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [player, setPlayer] = useState('');
  const [partner, setPartner] = useState('');
  const [doing, setDoing] = useState<Doing>(null);
  const { busy, error, run: attempt } = useRun();

  const load = useCallback(() => {
    if (loading) return;
    api.fetchPoolEvent(token, id).then(setV).catch((e: Error) => setFailed(e.message));
  }, [loading, token, id]);
  useEffect(load, [load]);
  useDataChanged(load);
  const live = v?.status === 'live';
  useEffect(() => {
    if (!live) return;
    // Results come in from the tables while people watch.
    const t = window.setInterval(() => document.visibilityState === 'visible' && load(), 30_000);
    return () => window.clearInterval(t);
  }, [live, load]);
  useEffect(() => {
    if (profile?.name) setPlayer((p) => p || (profile.name ?? ''));
  }, [profile?.name]);
  const stop = useCallback(() => setDoing(null), []);

  if (!v) return <div className="mx-auto max-w-2xl px-4 pt-4">{failed ? <ErrorNote>{failed}</ErrorNote> : <PageSkeleton />}</div>;

  const run = (fn: () => Promise<unknown>) => void attempt(fn).then((ok) => ok && load());
  const done = () => {
    setDoing(null);
    load();
  };
  const s = v.settings;
  const over = v.status === 'cancelled';
  const confirmed = v.entries.filter((e) => e.status === 'confirmed');
  const played = v.matches.some((m) => m.status === 'finished');
  const dated = s.format === 'round_robin' && s.roundEveryDays > 0;
  const drawBoxes = boxesFromPool(v.matches, v.entries);
  // Matches grouped by stage and round in playing order (the draw's bracket keeps losers' rounds apart).
  const keyOf = (m: PoolMatchView) => `${m.stage}|${m.bracket ?? ''}|${m.stage === 'group' ? m.group : m.round}`;
  const ordered = [...v.matches].sort((x, y) => x.round - y.round || (x.matchNo ?? x.slot) - (y.matchNo ?? y.slot));
  const rounds = [...new Set(ordered.map(keyOf))].map((key) => ordered.filter((m) => keyOf(m) === key));
  const redraw = v.status === 'registration' || (v.status === 'live' && !v.matches.some((m) => ['finished', 'awaiting_confirmation', 'disputed'].includes(m.status)));
  const closeIt = () => {
    if (!window.confirm(`Cancel ${v.name}? Entrants are told and it cannot be undone.${s.entryFee > 0 ? ' Paid entries are not refunded automatically: refund them on WaitApp.' : ''}`)) return;
    run(() => api.cancelPool(token!, v.id));
  };
  const drawButton = (
    <Button
      variant={v.matches.length ? 'secondary' : 'primary'}
      icon={<Play size={16} />}
      disabled={busy || confirmed.length < 2}
      onClick={() => {
        if (v.matches.length && !window.confirm('Make a new draw? Everyone may get a different opponent.')) return;
        run(() => api.drawPool(token!, v.id));
      }}
    >
      {v.matches.length ? 'Redo the draw' : s.format === 'round_robin' ? 'Make the matches' : 'Make the draw'}
    </Button>
  );

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 pb-24 pt-4">
      <PageHeader
        title={v.name}
        sub={[when(s.startsAt), v.location, v.area && v.area !== v.location ? v.area : null].filter(Boolean).join(' · ')}
        back={token ? '/pool' : '/'}
        actions={!over ? <ShareButton text={v.status === 'registration' && !v.wentBy ? inviteText(v, when(s.startsAt)) : played ? resultsText(v) : drawText(v)} /> : undefined}
      />
      <ErrorNote>{error}</ErrorNote>
      {over ? (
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
          {s.format === 'round_robin' && s.legs === 2 ? <Badge>Twice each</Badge> : null}
          {dated ? <Badge>{s.roundEveryDays === 7 ? 'A round a week' : `A round every ${s.roundEveryDays} days`}</Badge> : null}
          <Badge>Race to {s.raceTo}</Badge>
          {s.adultsOnly ? <Badge>18+</Badge> : null}
          <Badge tone="brand">{s.entryFee > 0 ? formatMoney(s.entryFee, v.currency) : 'Free entry'}</Badge>
        </div>
        {s.prizes ? <p className="mb-0 mt-2 text-[14px]"><strong>Prizes:</strong> {s.prizes}</p> : null}
        {v.rankings.length ? <p className="mb-0 mt-2 text-[14px]">Counts towards {v.rankings.map((r, i) => <span key={r.id}>{i ? ', ' : ''}<Link to={`/pool/ranking/${r.id}`} className="font-semibold text-brand-text">{r.name}</Link></span>)}</p> : null}
        {v.description ? <p className="mb-0 mt-2 text-[14px] text-muted">{v.description}</p> : null}
      </Card>

      {v.wentBy ? (
        <Card className="flex flex-col gap-3 p-3.5">
          <strong className="text-[16px]">The date has passed</strong>
          <p className="m-0 text-[14px] text-muted">{v.organiser ? 'Entries are closed. Run it now, give it a new date, or close it.' : 'Entries are closed. The organiser hasn’t said yet if it will be played.'}</p>
          {v.organiser ? (
            <div className="flex flex-wrap gap-2">
              {confirmed.length >= 2 ? drawButton : null}
              <Button onClick={() => setDoing('move')}>Give it a new date</Button>
              <Button variant="danger" disabled={busy} onClick={closeIt}>Close it</Button>
            </div>
          ) : null}
        </Card>
      ) : null}

      {v.status === 'registration' && !v.wentBy ? (
        <Section title={`Enter (${v.spotsLeft} ${v.spotsLeft === 1 ? 'place' : 'places'} left)`}>
          {!token ? (
            <Link to="/login" state={{ from: `/pool/${v.id}` }} className={buttonClass('primary', 'md', true)}>Sign in to enter</Link>
          ) : v.myEntries.length ? (
            <div className="flex items-center justify-between gap-2 text-[14px]">
              <span>You're entered{v.myEntries.some((e) => e.status === 'pending_payment') ? ' (payment pending)' : ''}.</span>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => { if (window.confirm('Withdraw your entry?')) run(() => api.cancelPoolEntry(token, v.myEntries[0]!.id)); }}>Withdraw</Button>
            </div>
          ) : !v.checkoutOpen ? (
            <p className="text-[14px] text-muted">{v.organiser ? 'Open paid entries below so people can enter and pay, or add players yourself.' : 'Paid entry opens soon.'}</p>
          ) : v.spotsLeft === 0 ? (
            <p className="text-[14px] text-muted">It’s full.</p>
          ) : (
            <div className="flex flex-col gap-2">
              <Field label="Player name"><input className={fieldCls} value={player} onChange={(e) => setPlayer(e.target.value)} /></Field>
              {s.play === 'doubles' ? <Field label="Partner"><input className={fieldCls} value={partner} onChange={(e) => setPartner(e.target.value)} /></Field> : null}
              <Button
                variant={v.organiser ? 'secondary' : 'primary'}
                disabled={busy || player.trim().length < 2 || (s.play === 'doubles' && partner.trim().length < 2)}
                onClick={() =>
                  run(async () => {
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

      {v.organiser && !over ? (
        <Section title="Run it">
          <div className="flex flex-wrap gap-2">
            {v.status === 'registration' ? <Button icon={<ListPlus size={16} />} variant={confirmed.length < 2 ? 'primary' : 'secondary'} onClick={() => setDoing('add')}>Add players</Button> : null}
            {redraw && !v.wentBy ? drawButton : null}
            {live ? <Button icon={<ListPlus size={16} />} onClick={() => setDoing('late')}>Late player</Button> : null}
            {s.format === 'groups_knockout' && live && !v.matches.some((m) => m.stage === 'knockout') ? (
              <Button disabled={busy} onClick={() => run(() => api.startPoolKnockout(token!, v.id))}>Start the knockout</Button>
            ) : null}
            {s.entryFee > 0 && !v.checkoutOpen && v.status === 'registration' ? <Button disabled={busy} onClick={() => run(() => api.openPoolEntries(token!, v.id))}>Open paid entries</Button> : null}
            {v.status !== 'finished' && confirmed.length ? <Button icon={<Users size={16} />} onClick={() => setDoing('starts')}>Head starts</Button> : null}
            {v.status !== 'finished' && !v.wentBy ? <Button icon={<CalendarClock size={16} />} onClick={() => setDoing('move')}>New date</Button> : null}
            <Button icon={<Repeat size={16} />} variant={v.status === 'finished' ? 'primary' : 'secondary'} onClick={() => setDoing('again')}>Run it again</Button>
          </div>
          {v.status === 'registration' && s.format !== 'round_robin' ? (
            <div className="mt-3">
              <DrawSetup
                format={s.format}
                entrants={confirmed.length}
                noun="players"
                ratingHelp="Chabuka pool rating (unrated players go last)"
                value={{ seedingMethod: s.seedingMethod, protectedSeeds: s.protectedSeeds, thirdPlace: s.thirdPlace, secondChanceUntil: s.secondChanceUntil }}
                onChange={async (patch) => {
                  await api.updatePoolSettings(token!, v.id, { ...s, ...patch, secondChanceUntil: patch.secondChanceUntil ?? s.secondChanceUntil });
                  load();
                }}
                loadPreview={async () => {
                  const p = await api.previewPoolDraw(token!, v.id);
                  return { ...p, seeds: p.seeds.map((x) => ({ seed: x.seed, id: x.entryId, name: x.name })) };
                }}
                saveOrder={async (order) => {
                  await api.setPoolSeeds(token!, v.id, order);
                  load();
                }}
              />
            </div>
          ) : null}
          {v.status !== 'finished' && !v.wentBy ? <Button size="sm" variant="ghost" className="mt-2 text-danger" disabled={busy} onClick={closeIt}>Cancel the tournament</Button> : null}
        </Section>
      ) : null}

      {v.organiser && live ? (
        <Section title="Day board">
          <DayBoard token={token!} competitionId={v.id} onChanged={load} />
        </Section>
      ) : null}

      {drawBoxes.length && (isDrawFormat(s.format) || s.format === 'groups_knockout') ? (
        <Section title={s.format === 'groups_knockout' ? 'Knockout' : 'The draw'} action={<ShareButton text={drawText(v)} label="Share the draw" />}>
          <DrawView boxes={drawBoxes} onOpen={(b) => navigate(`/match/pool/${b.id}`)} />
        </Section>
      ) : null}

      {v.league && v.matches.length ? <Section title="Table" action={<ShareButton text={tableText(v, v.league)} label="Share the table" />}><PoolTable rows={v.league} /></Section> : null}
      {v.groups.map((g) => (
        <Section key={g.label} title={`Group ${g.label}`}><PoolTable rows={g.table} /></Section>
      ))}

      {rounds.length ? (
        <Section title="Matches" action={played ? <ShareButton text={resultsText(v)} label="Share results" /> : <ShareButton text={drawText(v)} label="Share matches" />}>
          <div className="flex flex-col gap-4">
            {rounds.map((ms) => (
              <div key={keyOf(ms[0]!)}>
                <h3 className="mb-2 mt-0 text-[13px] font-semibold text-muted">{ms[0]?.roundName}{dated && ms[0]?.startsAt ? ` · ${when(ms[0].startsAt)}` : ''}</h3>
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {ms.map((m) => <MatchLine key={m.id} m={m} token={token} organiser={v.organiser} over={over} dated={dated} onChanged={load} />)}
                </ul>
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      {v.players ? <Section title="Players" action={<ShareButton text={tableText(v, v.players)} label="Share" />}><PoolTable rows={v.players} /></Section> : null}

      <Section title={`Entries (${confirmed.length})`}>
        {v.entries.length ? <Entries v={v} token={token} onChanged={load} /> : <p className="m-0 text-[14px] text-muted">Nobody yet.</p>}
      </Section>
      {!token && location.pathname.startsWith('/p') ? <p className="m-0 text-center text-[13px] text-muted">Played on <Link to="/" className="font-semibold text-brand-text">Chabuka</Link></p> : null}

      {v.organiser && token ? (
        <>
          <AddPlayers open={doing === 'add'} onClose={stop} v={v} token={token} onDone={done} />
          <LatePlayer open={doing === 'late'} onClose={stop} v={v} token={token} onDone={done} />
          <Starts open={doing === 'starts'} onClose={stop} v={v} token={token} onDone={done} />
          <MovePool open={doing === 'move'} onClose={stop} v={v} token={token} onDone={done} />
          <RunAgain open={doing === 'again'} onClose={stop} v={v} token={token} />
        </>
      ) : null}
    </div>
  );
}
