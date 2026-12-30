// The scenes the venue TV cuts between. Each is read from across a room: big names, big numbers, one idea.
import type { CSSProperties, ReactNode } from 'react';
import type { TvMatch, TvView } from '../../lib/tv';
import { startNote } from '../../lib/draw';
import { Bib, kitColour } from '../ui/index';
import { recordOf, roundsOf, winnerName } from './story';

const delay = (i: number, step = 0.09, from = 0.1): CSSProperties => ({ animationDelay: `${from + i * step}s` });
const nameOf = (n: string | null) => n ?? 'To be decided';
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
const meta = (m: TvMatch) => [m.roundLabel, m.matchNo != null ? `Match ${m.matchNo}` : null].filter(Boolean).join(' · ');

const colourOf = (v: TvView, name: string) => v.crests?.[name]?.kit_colour || kitColour(v.crests?.[name]?.id ?? name);

export function Crest({ v, name, size, fill }: { v: TvView; name: string; size: number; fill?: string }) {
  const team = v.crests?.[name];
  if (team?.logo_url) return <img src={team.logo_url} alt="" style={{ width: size, height: size, borderRadius: size * 0.24, objectFit: 'cover' }} />;
  return <Bib size={size} fill={fill ?? colourOf(v, name)} text={initials(name)} ink={fill === '#ffffff' ? '#141414' : '#ffffff'} />;
}

/** A score that jumps when it changes. */
const Score = ({ n }: { n: number | null }) => (
  <span key={n ?? 'none'} className="tvx-bump">
    {n ?? ''}
  </span>
);

export function NowScene({ v, courts }: { v: TvView; courts: TvView['courts'] }) {
  return (
    <div className="tvx-courts" style={{ gridTemplateColumns: `repeat(${Math.min(Math.max(courts.length, 1), 3)}, minmax(0, 1fr))` }}>
      {courts.length === 0 ? <p className="tvx-empty">No courts set up yet.</p> : null}
      {courts.map((c, i) => {
        const m = c.now;
        const scored = m && m.scoreA != null && m.scoreB != null;
        return (
          <section key={c.id} className={`tvx-court tvx-in${m?.live ? ' is-live' : ''}`} style={delay(i, 0.14)}>
            <header>
              <h2>{c.label}</h2>
              {m ? <span className={`tvx-flag${m.live ? ' is-live' : ''}`}>{m.live ? 'Live' : 'Called'}</span> : null}
            </header>
            {m ? (
              <>
                <p className="tvx-meta">{meta(m)}</p>
                {([['a', m.a, m.scoreA], ['b', m.b, m.scoreB]] as const).map(([side, name, score]) => (
                  <div key={side} className="tvx-row">
                    {name ? <Crest v={v} name={name} size={64} /> : null}
                    <strong>{nameOf(name)}</strong>
                    {scored ? <b><Score n={score} /></b> : null}
                  </div>
                ))}
                {m.raceTo ? <p className="tvx-meta">First to {m.raceTo}{startNote(m) ? ` · ${startNote(m)}` : ''}</p> : null}
              </>
            ) : (
              <p className="tvx-free">Free</p>
            )}
          </section>
        );
      })}
    </div>
  );
}

export function HeadToHead({ v, m }: { v: TvView; m: TvMatch }) {
  const a = nameOf(m.a);
  const b = nameOf(m.b);
  const ra = recordOf(v, a);
  const rb = recordOf(v, b);
  const met = ra.path.filter((p) => p.opponent === b);
  const scored = m.scoreA != null && m.scoreB != null;
  const tape: [string, number, number][] = [
    ['Played', ra.played, rb.played],
    ['Won', ra.won, rb.won],
    [v.kind === 'pool' ? 'Frames won' : 'Scored', ra.scored, rb.scored],
    [v.kind === 'pool' ? 'Frames lost' : 'Conceded', ra.conceded, rb.conceded],
  ];
  const court = v.courts.find((c) => c.id === m.courtId);
  const side = (name: string, r: typeof ra, from: 'left' | 'right') => (
    <div className={`tvx-fighter tvx-from-${from}`}>
      {/* Two bibs of one colour would read as one side, so the second turns white. */}
      <Crest v={v} name={name} size={168} fill={from === 'right' && colourOf(v, a) === colourOf(v, b) ? '#ffffff' : undefined} />
      <h2>{name}</h2>
      <p className="tvx-kicker">{r.played ? 'Road here' : 'First match of the event'}</p>
      {r.path.slice(-3).map((p, i) => (
        <p key={p.id} className="tvx-road tvx-in" style={delay(i, 0.12, 0.9)}>
          <i className={`is-${p.result}`}>{p.result}</i>
          <span>
            {p.mine}-{p.theirs} v {p.opponent}
          </span>
        </p>
      ))}
    </div>
  );
  return (
    <div className="tvx-h2h">
      {side(a, ra, 'left')}
      <div className="tvx-tape">
        <p className="tvx-meta">{[court?.label, meta(m)].filter(Boolean).join(' · ')}</p>
        <p className="tvx-vs">
          {scored ? (
            <>
              <Score n={m.scoreA} />-<Score n={m.scoreB} />
            </>
          ) : (
            'VS'
          )}
        </p>
        {ra.played || rb.played
          ? tape.map(([label, x, y], i) => {
              const most = Math.max(x, y, 1);
              return (
                <div key={label} className="tvx-stat">
                  <b>{x}</b>
                  <span className="tvx-bar is-left">
                    <i style={{ width: `${(x / most) * 100}%`, ...delay(i, 0.15, 0.6) }} />
                  </span>
                  <em>{label}</em>
                  <span className="tvx-bar">
                    <i style={{ width: `${(y / most) * 100}%`, ...delay(i, 0.15, 0.6) }} />
                  </span>
                  <b>{y}</b>
                </div>
              );
            })
          : null}
        <p className="tvx-meta">{met.length ? `Met ${met.length === 1 ? 'once' : `${met.length} times`} already at this event` : 'First meeting at this event'}</p>
      </div>
      {side(b, rb, 'right')}
    </div>
  );
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The draw as one drawing that scales to the screen. Winners' routes are painted in as yellow lines. */
export function Bracket({ matches }: { matches: TvMatch[] }) {
  let rounds = roundsOf(matches);
  while (rounds.length > 2 && rounds[0]!.matches.length > 8 && rounds[0]!.matches.every((m) => m.finished)) rounds = rounds.slice(1);
  const W = 1600;
  const H = 760;
  const TOP = 46;
  const colW = W / rounds.length;
  const boxW = Math.min(colW - 56, 420);
  const tallest = Math.max(...rounds.map((r) => r.matches.length), 1);
  const boxH = Math.min((H - TOP) / tallest - 12, 104);
  const at = new Map<number, { x: number; y: number; col: number }>();
  rounds.forEach((r, col) => {
    const wanted = r.matches.map((m, i) => {
      const from = [...at.entries()].filter(([no]) => matches.find((x) => x.matchNo === no)?.winnerTo === m.matchNo).map(([, p]) => p.y);
      return from.length ? from.reduce((s, y) => s + y, 0) / from.length : TOP + ((H - TOP) * (i + 0.5)) / r.matches.length;
    });
    // Byes can pull two matches onto one spot, so keep them a box apart.
    let low = TOP + boxH / 2;
    r.matches.forEach((m, i) => {
      const y = Math.max(wanted[i]!, low);
      low = y + boxH + 8;
      at.set(m.matchNo ?? -i, { x: col * colW + (colW - boxW) / 2, y, col });
    });
  });
  const size = Math.min(boxH * 0.3, 28);
  return (
    <svg className="tvx-bracket" viewBox={`0 0 ${W} ${H + 20}`} preserveAspectRatio="xMidYMid meet">
      {rounds.map((r, col) => (
        <text key={r.label} x={col * colW + colW / 2} y={24} textAnchor="middle" className="tvx-b-head">
          {r.label}
        </text>
      ))}
      {matches.map((m) => {
        const from = m.matchNo != null ? at.get(m.matchNo) : undefined;
        const to = m.winnerTo != null ? at.get(m.winnerTo) : undefined;
        if (!from || !to || to.col <= from.col) return null;
        const x1 = from.x + boxW;
        const mid = (x1 + to.x) / 2;
        return <path key={m.id} d={`M${x1} ${from.y}H${mid}V${to.y}H${to.x}`} pathLength={1} className={m.finished ? 'tvx-b-route' : 'tvx-b-line'} style={delay(from.col, 0.7, 0.5)} />;
      })}
      {rounds.flatMap((r, col) =>
        r.matches.map((m, i) => {
          const p = at.get(m.matchNo ?? -i)!;
          return (
            <g key={m.id} className="tvx-b-match" style={delay(col, 0.7, 0.2)}>
              <rect x={p.x} y={p.y - boxH / 2} width={boxW} height={boxH} rx={10} className={m.live ? 'tvx-b-box is-live' : 'tvx-b-box'} />
              {([['a', m.a, m.scoreA], ['b', m.b, m.scoreB]] as const).map(([side, name, score], n) => {
                const y = p.y - boxH / 4 + (n * boxH) / 2;
                const cls = m.winner === side ? 'is-won' : m.finished ? 'is-out' : name ? '' : 'is-blank';
                return (
                  <g key={side} className={cls}>
                    {m.winner === side ? <rect x={p.x + 4} y={y - boxH / 4 + 4} width={boxW - 8} height={boxH / 2 - 8} rx={6} className="tvx-b-win" /> : null}
                    <text x={p.x + 16} y={y} dominantBaseline="central" style={{ fontSize: size }}>
                      {cut(nameOf(name), Math.floor((boxW - 80) / (size * 0.55)))}
                    </text>
                    {score != null ? (
                      <text x={p.x + boxW - 16} y={y} textAnchor="end" dominantBaseline="central" style={{ fontSize: size * 1.15 }}>
                        {score}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </g>
          );
        }),
      )}
    </svg>
  );
}

export function Results({ v }: { v: TvView }) {
  return (
    <div className="tvx-list">
      {v.results.map((m, i) => (
        <div key={m.id} className="tvx-result tvx-in" style={delay(i, 0.12)}>
          <span className={m.winner === 'a' ? 'is-won' : ''}>
            {nameOf(m.a)}
            {m.a ? <Crest v={v} name={m.a} size={52} /> : null}
          </span>
          <b>
            {m.given === 'walkover' ? 'w/o' : `${m.scoreA ?? ''} - ${m.scoreB ?? ''}`}
          </b>
          <span className={m.winner === 'b' ? 'is-won' : ''}>
            {m.b ? <Crest v={v} name={m.b} size={52} /> : null}
            {nameOf(m.b)}
          </span>
        </div>
      ))}
    </div>
  );
}

export function Table({ v }: { v: TvView }) {
  const rows = v.standings.slice(0, 8);
  const top = Math.max(...rows.map((r) => r.points), 1);
  return (
    <div className="tvx-list">
      <div className="tvx-line is-head">
        <span />
        <span />
        <span>{v.kind === 'pool' ? 'Player' : 'Team'}</span>
        <span>P</span>
        <span>W</span>
        <span>D</span>
        <span>L</span>
        <span>+/-</span>
        <span>Pts</span>
      </div>
      {rows.map((r, i) => (
        <div key={r.name + i} className={`tvx-line tvx-in${i === 0 ? ' is-top' : ''}`} style={delay(i)}>
          <i className="tvx-fill" style={{ width: `${(Math.max(r.points, 0) / top) * 100}%`, ...delay(i, 0.09, 0.5) }} />
          <span>{i + 1}</span>
          <span>
            <Crest v={v} name={r.name} size={44} />
          </span>
          <span>{r.name}</span>
          <span>{r.played}</span>
          <span>{r.won}</span>
          <span>{r.drawn}</span>
          <span>{r.lost}</span>
          <span>{r.diff > 0 ? `+${r.diff}` : r.diff}</span>
          <span>{r.points}</span>
        </div>
      ))}
    </div>
  );
}

export function UpNext({ v }: { v: TvView }) {
  return (
    <div className="tvx-list">
      {v.queue.slice(0, 6).map((m, i) => (
        <div key={m.id} className="tvx-result tvx-in" style={delay(i, 0.12)}>
          <span>
            {nameOf(m.a)}
            {m.a ? <Crest v={v} name={m.a} size={52} /> : null}
          </span>
          <b className="is-small">{m.matchNo != null ? `#${m.matchNo}` : 'v'}</b>
          <span>
            {m.b ? <Crest v={v} name={m.b} size={52} /> : null}
            {nameOf(m.b)}
          </span>
        </div>
      ))}
    </div>
  );
}

const PAPER = ['#FFD60A', '#ffffff', '#4FD1C5', '#FF7A59', '#8BB8FF'];

/** Someone has just won: a match (full time) or the whole thing. */
export function Winner({ v, title, name, line, children }: { v: TvView; title: string; name: string; line: string; children?: ReactNode }) {
  return (
    <div className="tvx-winner">
      {Array.from({ length: 60 }, (_, i) => (
        <i key={i} className="tvx-paper" style={{ left: `${(i * 37) % 100}%`, background: PAPER[i % PAPER.length], animationDelay: `${(i % 13) * 0.23}s`, animationDuration: `${3 + (i % 5) * 0.5}s` }} />
      ))}
      <p className="tvx-kicker">{title}</p>
      <div className="tvx-pop">
        <Crest v={v} name={name} size={200} />
      </div>
      <h2 className="tvx-in" style={delay(0, 0, 0.35)}>
        {name}
      </h2>
      <p className="tvx-winline tvx-in" style={delay(0, 0, 0.55)}>
        {line}
      </p>
      {children}
    </div>
  );
}

export function resultLine(m: TvMatch): string {
  const w = winnerName(m);
  if (!w) return `${nameOf(m.a)} ${m.scoreA ?? ''} - ${m.scoreB ?? ''} ${nameOf(m.b)}`;
  const [mine, theirs, other] = m.winner === 'a' ? [m.scoreA, m.scoreB, m.b] : [m.scoreB, m.scoreA, m.a];
  if (m.given === 'walkover') return `walkover against ${nameOf(other)}`;
  return `beat ${nameOf(other)} ${mine ?? ''}-${theirs ?? ''}${mine === theirs ? ' on penalties' : ''}`;
}
