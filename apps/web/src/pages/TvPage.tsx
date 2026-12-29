import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { sportLabel } from '../components/GameCard';
import { sportTheme } from '../components/ui/sport';
import StreamEmbed from '../components/StreamEmbed';
import { CUT_MS, LiveMark, STING_MS, Sting } from '../components/tv/brand';
import { Phone } from '../components/tv/Phone';
import { PhoneTurns } from '../components/tv/PhoneTurns';
import { useChannels, useMedia, useTurn } from '../components/tv/useTv';
import { Bracket, HeadToHead, NowScene, Results, Table, UpNext, Winner, resultLine } from '../components/tv/scenes';
import { champion, headToHeads, losersDraw, mainDraw, winnerName } from '../components/tv/story';
import type { TvView } from '../lib/tv';
import { boardScenes } from '../components/tv/eventScenes';
import type { Scene } from '../components/tv/eventScenes';
import { Follow, boardTicker } from '../components/tv/events';
import { Slide, SponsorBadge, SponsorWall } from '../components/tv/air';

// The venue TV: public, no sign-in, built to be watched from across a room like a sports channel. It cuts between
// what is on each court, a head to head, the draw, results and the table, with a Chabuka sting between them, and breaks
// in when a match finishes. ?courts=a,b limits it to some courts, ?scene=draw holds one scene, ?calm=1 stops motion.
// /tv/rotate?ids=a,b follows several events on one screen: a few scenes from one, then on to the next.

/** The organiser's choices: screens they switched off, then sponsors and their slides woven in after every third one. */
function onAir(v: TvView, list: Scene[]): Scene[] {
  const b = v.broadcast;
  if (!b) return list;
  const hidden = new Set<string>(b.hidden);
  const kept = list.filter((s) => !hidden.has(s.kind === 'losers' ? 'draw' : s.kind));
  const sport = kept.length ? kept : list.slice(0, 1);
  const ads: Scene[] = [];
  if (b.sponsorScreen && v.sponsors?.length) ads.push({ key: 'sponsors', kind: 'sponsors', title: 'Our sponsors', seconds: 12, body: <SponsorWall sponsors={v.sponsors} /> });
  for (const s of b.slides) ads.push({ key: `slide-${s.id}`, kind: 'slide', title: 'Sponsored', seconds: s.seconds, body: <Slide slide={s} /> });
  if (!ads.length) return sport;
  const out: Scene[] = [];
  let next = 0;
  sport.forEach((s, i) => {
    out.push(s);
    if (i % 3 === 2 || i === sport.length - 1) {
      out.push({ ...ads[next % ads.length]!, key: `${ads[next % ads.length]!.key}-${next}` });
      next += 1;
    }
  });
  // Every slide gets on at least once a round.
  for (; next < ads.length; next += 1) out.push({ ...ads[next]!, key: `${ads[next]!.key}-${next}` });
  return out;
}

function scenesOf(v: TvView, courts: TvView['courts']): Scene[] {
  if (v.board) return onAir(v, boardScenes(v));
  const list: Scene[] = [];
  const champ = champion(v);
  if (champ) {
    list.push({
      key: 'champion',
      kind: 'champion',
      title: 'Champions',
      seconds: 24,
      body: <Winner v={v} title={v.kind === 'pool' ? 'Champion' : 'Champions'} name={champ.name} line={`${champ.final.roundLabel}: ${resultLine(champ.final)}`} />,
    });
  }
  const onCourt = courts.some((c) => c.now);
  if (onCourt) list.push({ key: 'now', kind: 'now', title: 'On now', seconds: 22, body: <NowScene v={v} courts={courts} /> });
  for (const m of headToHeads(v)) list.push({ key: `h2h-${m.id}`, kind: 'h2h', title: 'Head to head', seconds: 20, body: <HeadToHead v={v} m={m} /> });
  if (mainDraw(v).length) list.push({ key: 'draw', kind: 'draw', title: 'The road to the final', seconds: 24, body: <Bracket matches={mainDraw(v)} /> });
  if (losersDraw(v).length) list.push({ key: 'losers', kind: 'losers', title: 'Second chance', seconds: 22, body: <Bracket matches={losersDraw(v)} /> });
  if (v.standings.length) list.push({ key: 'table', kind: 'table', title: 'The table', seconds: 20, body: <Table v={v} /> });
  if (v.results.length) list.push({ key: 'results', kind: 'results', title: 'Results', seconds: 18, body: <Results v={v} /> });
  if (v.queue.length) list.push({ key: 'next', kind: 'next', title: 'Up next', seconds: 16, body: <UpNext v={v} /> });
  if (!list.length) list.push({ key: 'idle', kind: 'now', title: 'Starting soon', seconds: 22, body: <NowScene v={v} courts={courts} /> });
  return onAir(v, list);
}

const PER_PAGE = 2;
/** How many scenes one event gets before the screen moves on to the next one being followed. */
const PER_VISIT = 3;

/** The scores along the bottom: a few at a time, held long enough to read, then the next few. */
function Ticker({ items }: { items: string[] }) {
  const turn = useTurn(9000);
  const pages = Math.max(Math.ceil(items.length / PER_PAGE), 1);
  const at = turn % pages;
  return (
    <footer className="tvx-ticker">
      <b>chabuka</b>
      <div key={at}>
        {items.slice(at * PER_PAGE, at * PER_PAGE + PER_PAGE).map((t) => (
          <span key={t}>{t}</span>
        ))}
      </div>
    </footer>
  );
}

export default function TvPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const ids = id ? [id] : [...new Set((params.get('ids') ?? '').split(',').filter(Boolean))].slice(0, 6);
  const many = ids.length > 1;
  const held = many ? null : params.get('scene');
  const calm = params.get('calm') === '1';
  const view = params.get('view');
  const bib = Number(params.get('bib')) || null;
  const small = useMedia('(max-width: 760px), (max-height: 500px)');
  const phone = view === 'phone' || (view !== 'tv' && small);
  const { views, errors, flash, nextFlash } = useChannels(ids);
  const [turn, setTurn] = useState({ channel: 0, count: 0 });
  // Where each event had got to, so the next visit carries on from there.
  const place = useRef<Record<string, number>>({});
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [sting, setSting] = useState<{ n: number; label: string; event?: string } | null>(null);
  const [clock, setClock] = useState(() => new Date());
  const stings = useRef(0);
  const last = useRef<{ scene: Scene; v: TvView; at: number } | null>(null);

  useEffect(() => {
    const c = window.setInterval(() => setClock(new Date()), 15_000);
    return () => window.clearInterval(c);
  }, []);

  const current = ids[turn.channel % Math.max(ids.length, 1)] ?? '';
  const curV = views[current] ?? null;
  const only = (params.get('courts') ?? '').split(',').filter(Boolean);
  const courtsOf = (x: TvView) => x.courts.filter((c) => many || only.length === 0 || only.includes(c.id));
  const scenes = curV ? scenesOf(curV, courtsOf(curV)) : [];
  const pinned = held ? scenes.find((s) => s.kind === held) : undefined;
  const fresh = flash[0];
  const freshV = fresh ? views[fresh.channel] : undefined;

  let wanted: Scene | undefined;
  let wantedV: TvView | null = curV;
  if (fresh && freshV) {
    wantedV = freshV;
    wanted = { key: `ft-${fresh.channel}-${fresh.m.id}`, kind: 'ft', title: 'Full time', seconds: 11, body: <Winner v={freshV} title={[fresh.m.roundLabel, 'Full time'].filter(Boolean).join(' · ')} name={winnerName(fresh.m)!} line={resultLine(fresh.m)} /> };
  } else {
    const scene = pinned ?? scenes[(place.current[current] ?? 0) % Math.max(scenes.length, 1)];
    wanted = scene ? { ...scene, key: `${current}:${scene.key}` } : undefined;
  }
  const wantedKey = wanted?.key ?? null;
  const wantedTitle = wanted?.title ?? '';
  const wantedEvent = wantedV?.competitionId ?? null;

  // Change scene behind the sting. Moving to another event, the sting names it.
  useEffect(() => {
    if (phone || !wantedKey || wantedKey === shownKey) return;
    if (calm) {
      setShownKey(wantedKey);
      return;
    }
    const moving = many && wantedEvent !== last.current?.v.competitionId;
    setSting({ n: ++stings.current, label: wantedTitle, event: moving ? wantedV?.name : undefined });
    const cutAt = window.setTimeout(() => setShownKey(wantedKey), CUT_MS);
    return () => window.clearTimeout(cutAt);
  }, [wantedKey, wantedTitle, shownKey, calm, phone]);
  useEffect(() => {
    if (!sting) return;
    const t = window.setTimeout(() => setSting(null), STING_MS);
    return () => window.clearTimeout(t);
  }, [sting]);

  // What is on the screen stays there until the sting has covered it.
  if (wanted && wantedV && shownKey === wanted.key) last.current = { scene: wanted, v: wantedV, at: turn.channel % Math.max(ids.length, 1) };
  const screen = last.current ?? (wanted && wantedV ? { scene: wanted, v: wantedV, at: 0 } : null);

  const moveOn = () => {
    place.current[current] = (place.current[current] ?? 0) + 1;
    setTurn((t) => (many && t.count + 1 >= Math.min(PER_VISIT, scenes.length) ? { channel: t.channel + 1, count: 0 } : { ...t, count: t.count + 1 }));
  };
  // Each scene keeps the screen for its own length, then the next one is due.
  const seconds = screen?.scene.seconds ?? 12;
  useEffect(() => {
    if (!shownKey || pinned) return;
    const t = window.setTimeout(() => {
      if (shownKey.startsWith('ft-')) nextFlash();
      else moveOn();
    }, seconds * 1000);
    return () => window.clearTimeout(t);
  }, [shownKey, seconds, !!pinned]);
  // An event that cannot be loaded does not hold up the others.
  useEffect(() => {
    if (many && !curV && errors[current]) setTurn((t) => ({ channel: t.channel + 1, count: 0 }));
  }, [many, current, !!curV, errors[current]]);

  if (phone && many) return <PhoneTurns ids={ids} views={views} errors={errors} bib={bib} />;
  if (phone) {
    const only1 = ids[0] ?? '';
    const pv = views[only1];
    return pv ? (
      <Phone key={only1} v={pv} bib={bib} />
    ) : (
      <div className="tvx tvx-loading">
        <LiveMark size={160} loop />
        <p>{errors[only1] ?? 'Loading…'}</p>
      </div>
    );
  }
  if (!screen) {
    return (
      <div className="tvx tvx-loading">
        <LiveMark size={160} loop />
        <p>{errors[current] ?? (ids.length ? 'Loading…' : 'Pick some events in the channel guide.')}</p>
      </div>
    );
  }
  const v = screen.v;
  const shown = screen.scene;
  const board = v.board;
  const sponsors = v.sponsors ?? [];
  const title = v.broadcast?.presentedBy ? sponsors.find((s) => s.tier === 'title') : undefined;
  const theme = sportTheme(v.sport);
  const lines = board ? boardTicker(v) : [
    ...v.results.map((m) => `Result: ${m.a} ${m.scoreA ?? ''}-${m.scoreB ?? ''} ${m.b}`),
    ...v.queue.slice(0, 5).map((m) => `Up next: ${m.a} v ${m.b}`),
  ];
  const ticker = v.broadcast?.message ? [v.broadcast.message, ...lines] : lines;
  return (
    <div className={`tvx${calm ? ' is-calm' : ''}`} style={{ ['--tv-surface' as string]: theme.surface }}>
      <header className="tvx-head">
        <LiveMark size={76} />
        <div>
          <h1>{v.name}</h1>
          <p>
            {sportLabel(v.sport)}
            {title ? <span className="tvx-presented">{` · Presented by ${title.name}`}</span> : null}
            {many ? ` · Channel ${screen.at + 1} of ${ids.length}` : ''}
            {board && 'provisional' in board && board.provisional ? <b className="tvx-provisional">Provisional</b> : null}
          </p>
        </div>
        <span className="tvx-title" key={shown.key}>
          {shown.title}
        </span>
        {v.broadcast?.sponsorBadge && sponsors.length ? <SponsorBadge sponsors={sponsors} /> : null}
        <Link to="/tv" className="tvx-channels">
          Channels
        </Link>
        <time>{clock.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</time>
      </header>
      <div className={`tvx-body${v.streamUrl ? ' has-stream' : ''}`}>
        <main className="tvx-stage" key={shown.key}>
          {board?.type === 'race' && bib ? <Follow race={board} bib={bib} /> : null}
          {shown.body}
        </main>
        {v.streamUrl ? (
          <aside className="tvx-stream">
            <StreamEmbed url={v.streamUrl} dark />
          </aside>
        ) : null}
      </div>
      <Ticker key={v.competitionId} items={ticker} />
      {sting ? <Sting key={sting.n} n={sting.n} label={sting.label} event={sting.event} /> : null}
    </div>
  );
}
