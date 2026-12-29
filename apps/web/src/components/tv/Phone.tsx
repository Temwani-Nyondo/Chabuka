// The same event on a phone. Nothing cuts or takes turns by itself: you hold it, so you choose what you look at.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import type { TvMatch, TvView } from '../../lib/tv';
import { sportLabel } from '../GameCard';
import { sportTheme } from '../ui/sport';
import StreamEmbed from '../StreamEmbed';
import { LiveMark } from './brand';
import { Crest } from './scenes';
import { BoardPhone } from './BoardPhone';
import { champion, losersDraw, mainDraw, recordOf, roundsOf, winnerName } from './story';

const nameOf = (n: string | null) => n ?? 'To be decided';

function Card({ v, m, court }: { v: TvView; m: TvMatch; court?: string }) {
  const [open, setOpen] = useState(false);
  const can = !!m.a && !!m.b;
  const ra = can ? recordOf(v, m.a!) : null;
  const rb = can ? recordOf(v, m.b!) : null;
  return (
    <article className={`tvm-card${m.live ? ' is-live' : ''}`}>
      <button type="button" onClick={() => setOpen((o) => !o)} disabled={!can} aria-expanded={open}>
        <span className="tvm-meta">
          <span>{[court, m.roundLabel, m.matchNo != null ? `#${m.matchNo}` : null].filter(Boolean).join(' · ')}</span>
          {m.live ? <b className="is-live">Live</b> : m.finished ? <b>Full time</b> : court ? <b>Called</b> : null}
        </span>
        {([['a', m.a, m.scoreA], ['b', m.b, m.scoreB]] as const).map(([side, name, score]) => (
          <span key={side} className={`tvm-row${m.winner === side ? ' is-won' : ''}${m.finished && m.winner && m.winner !== side ? ' is-out' : ''}`}>
            {name ? <Crest v={v} name={name} size={34} /> : <span className="tvm-blank" />}
            <span>{nameOf(name)}</span>
            <strong>{score ?? ''}</strong>
          </span>
        ))}
      </button>
      {open && ra && rb ? (
        <table className="tvm-h2h">
          <caption>At this event</caption>
          <tbody>
            {(
              [
                ['Played', ra.played, rb.played],
                ['Won', ra.won, rb.won],
                [v.kind === 'pool' ? 'Frames won' : 'Scored', ra.scored, rb.scored],
                [v.kind === 'pool' ? 'Frames lost' : 'Conceded', ra.conceded, rb.conceded],
              ] as const
            ).map(([label, x, y]) => (
              <tr key={label}>
                <td>{x}</td>
                <th scope="row">{label}</th>
                <td>{y}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </article>
  );
}

function Draw({ v }: { v: TvView }) {
  const rounds = [...roundsOf(mainDraw(v)), ...roundsOf(losersDraw(v)).map((r) => ({ ...r, label: `${r.label} (second chance)` }))];
  const current = Math.max(0, rounds.findIndex((r) => r.matches.some((m) => !m.finished)));
  const [picked, setPicked] = useState<number | null>(null);
  const at = picked ?? current;
  return (
    <>
      <div className="tvm-chips">
        {rounds.map((r, i) => (
          <button key={r.label} type="button" aria-pressed={i === at} onClick={() => setPicked(i)}>
            {r.label}
          </button>
        ))}
      </div>
      {rounds[at]?.matches.map((m) => <Card key={m.id} v={v} m={m} />)}
    </>
  );
}

function Standings({ v }: { v: TvView }) {
  return (
    <table className="tvm-table">
      <thead>
        <tr>
          <th>#</th>
          <th>{v.kind === 'pool' ? 'Player' : 'Team'}</th>
          <th>P</th>
          <th>+/-</th>
          <th>Pts</th>
        </tr>
      </thead>
      <tbody>
        {v.standings.map((r, i) => (
          <tr key={r.name + i}>
            <td>{i + 1}</td>
            <td>{r.name}</td>
            <td>{r.played}</td>
            <td>{r.diff > 0 ? `+${r.diff}` : r.diff}</td>
            <td>{r.points}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Phone({ v, bib }: { v: TvView; bib: number | null }) {
  return v.board ? <BoardPhone v={v} bib={bib} /> : <MatchPhone v={v} />;
}

function MatchPhone({ v }: { v: TvView }) {
  const playing = v.courts.filter((c) => c.now);
  const tabs = [
    ['now', 'Now', playing.length + v.queue.length > 0],
    ['draw', 'Draw', mainDraw(v).length > 0],
    ['table', 'Table', v.standings.length > 0],
    ['results', 'Results', v.results.length > 0],
  ].filter((t) => t[2]) as [string, string, boolean][];
  const [picked, setPicked] = useState<string | null>(null);
  const tab = picked ?? tabs[0]?.[0] ?? 'now';
  const champ = champion(v);
  return (
    <div className="tvm" style={{ ['--tv-surface' as string]: sportTheme(v.sport).surface }}>
      <header className="tvm-head">
        <div>
          <Link to="/tv" className="tvm-back">
            <ChevronLeft size={18} aria-hidden="true" /> Channels
          </Link>
          <LiveMark size={34} />
        </div>
        <h1>{v.name}</h1>
        <p>{sportLabel(v.sport)}</p>
        <nav>
          {tabs.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={key === tab} onClick={() => setPicked(key)}>
              {label}
            </button>
          ))}
        </nav>
      </header>
      <main>
        {champ ? (
          <div className="tvm-champ">
            <Crest v={v} name={champ.name} size={72} />
            <p>Champions</p>
            <h2>{champ.name}</h2>
          </div>
        ) : null}
        {v.streamUrl ? <StreamEmbed url={v.streamUrl} dark /> : null}
        {tab === 'now' ? (
          <>
            {playing.map((c) => <Card key={c.id} v={v} m={c.now!} court={c.label} />)}
            {v.queue.length ? <h3>Up next</h3> : null}
            {v.queue.map((m) => <Card key={m.id} v={v} m={m} />)}
            {playing.length + v.queue.length === 0 && !champ ? <p className="tvm-empty">Nothing is being played right now.</p> : null}
          </>
        ) : tab === 'draw' ? (
          <Draw v={v} />
        ) : tab === 'table' ? (
          <Standings v={v} />
        ) : (
          v.results.map((m) => <Card key={m.id} v={v} m={m} />)
        )}
        {v.results[0] && winnerName(v.results[0]) && tab === 'now' ? (
          <>
            <h3>Latest result</h3>
            <Card v={v} m={v.results[0]} />
          </>
        ) : null}
      </main>
    </div>
  );
}
