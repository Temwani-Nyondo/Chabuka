import { useEffect, useMemo, useState } from 'react';
import { gameLinesFromRows, instantIn, parseSeason, parseSquads, teamReader } from '@chabuka/shared';
import type { SeasonGame, SeasonRead } from '@chabuka/shared';
import * as api from '../../lib/leagues';
import type { CuescoreLeague, TeamMatch } from '../../lib/leagues';
import FileUpload, { appendLines } from '../FileUpload';
import { Button, ErrorNote, Segmented } from '../ui';
import { Check, Field, fieldCls } from '../tie/parts';

// A season that began somewhere else. Paste it (or give its CueScore link), look at every row, then save. Pressing save
// again adds only what is missing.

interface Props {
  token: string;
  competitionId: string;
  sportId: string;
  sport: string | null;
  zone: string;
  here: { id: string; name: string }[];
  onSaved: () => void;
}
type Saved = { teams: number; games: { added: number; updated: number; skipped: number }; players: number; notes: string[] };
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function BringSeason({ token, competitionId, sportId, sport, zone, here, onSaved }: Props) {
  const cue = /pool|snooker|billiard/i.test(sport ?? '');
  const [from, setFrom] = useState<'paste' | 'cuescore'>('paste');
  const [text, setText] = useState('');
  const [players, setPlayers] = useState('');
  const [link, setLink] = useState('');
  const [league, setLeague] = useState<CuescoreLeague | null>(null);
  const [mine, setMine] = useState(false);
  const [looking, setLooking] = useState(false);
  const [matches, setMatches] = useState<TeamMatch[]>([]);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [dropped, setDropped] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);

  const read = useMemo<SeasonRead>(() => {
    if (from === 'paste') return parseSeason(text, here);
    const teams = teamReader(here);
    const games = (league?.games ?? []).map((g, i): SeasonGame => ({ line: i + 1, typed: { home: g.home, away: g.away }, home: teams.read(g.home), away: teams.read(g.away), homeScore: g.homeScore, awayScore: g.awayScore, date: null, time: null, startsAt: g.startsAt, round: g.round }));
    return { games, fresh: teams.fresh(), problems: [] };
  }, [from, text, league, here]);
  const games = read.games.filter((g) => !dropped.has(g.line));
  // A team only found on rows that were left out is not added.
  const fresh = read.fresh.filter((n) => games.some((g) => g.home === n || g.away === n));
  const squads = useMemo(() => parseSquads(players, [...here.map((t) => t.name), ...read.fresh]), [players, here, read.fresh]);
  const lists = squads.squads.filter((s) => here.some((t) => t.name === s.team) || fresh.includes(s.team));

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };
  const look = () =>
    run(async () => {
      // Teams already on Chabuka keep their history: the organiser says which is which.
      const found = fresh.length ? (await api.matchTeams(token, sportId, fresh)).matches.filter((m) => m.teams.length) : [];
      setMatches(found);
      setPicked(Object.fromEntries(found.flatMap((m) => (m.teams.length === 1 && m.teams[0]!.fit === 'same' ? [[m.name, m.teams[0]!.id]] : []))));
      setLooking(true);
    });
  const save = () =>
    run(async () => {
      const at = (g: SeasonGame) => g.startsAt ?? (g.date ? instantIn(g.date, g.time ?? '15:00', zone).toISOString() : null);
      const out = await api.leagueAction<Saved>(token, 'bring-season', {
        competitionId,
        teams: fresh.map((name) => ({ name, ...(picked[name] ? { teamId: picked[name] } : {}) })),
        games: games.map((g) => ({ home: g.home, away: g.away, homeScore: g.homeScore, awayScore: g.awayScore, startsAt: at(g), round: g.round ?? null })),
        squads: lists,
        ...(from === 'cuescore' && league ? { cuescore: { id: league.id, mine } } : {}),
      });
      setSaved(out);
      onSaved();
    });
  useEffect(() => {
    setLooking(false);
    setDropped(new Set());
  }, [from, text, league]);

  if (saved) {
    return (
      <div className="flex flex-col gap-3" role="status">
        <p className="m-0 text-[15px] font-semibold">The season is in.</p>
        <p className="m-0 text-[14px]">
          {count(saved.teams, 'team')} added, {count(saved.games.added, 'game')} added, {count(saved.games.updated, 'game')} updated, {count(saved.players, 'player')} added.
          {saved.games.skipped ? ` ${count(saved.games.skipped, 'game')} already had a result here and ${saved.games.skipped === 1 ? 'was' : 'were'} left alone.` : ''}
        </p>
        {saved.notes.map((n) => <p key={n} className="m-0 text-[14px] text-danger">{n}</p>)}
        <p className="m-0 text-[14px] text-muted">Send each captain their link from Teams, so they can take over.</p>
      </div>
    );
  }

  if (looking) {
    return (
      <div className="flex flex-col gap-4">
        <p className="m-0 text-[14px]"><strong>{count(games.length, 'game')}, {count(fresh.length, 'new team')}{lists.length ? `, ${count(lists.reduce((n, s) => n + s.names.length, 0), 'player')}` : ''}.</strong> Nothing is saved yet. Untick a row to leave it out.</p>
        {matches.map((m) => (
          <Field key={m.name} label={m.name} hint="This name is close to a team already on Chabuka.">
            <select className={fieldCls} value={picked[m.name] ?? ''} onChange={(e) => setPicked((c) => ({ ...c, [m.name]: e.target.value }))}>
              <option value="">A different team: make a new one</option>
              {m.teams.map((t) => <option key={t.id} value={t.id}>{[t.name, t.area].filter(Boolean).join(', ')}</option>)}
            </select>
          </Field>
        ))}
        {fresh.length ? <p className="m-0 text-[14px]"><strong>New teams:</strong> {fresh.join(', ')}</p> : null}
        <div className="max-h-[50vh] overflow-auto rounded-xl border border-line">
          <table className="w-full border-collapse text-[14px]">
            <thead className="text-left text-[12px] text-muted"><tr><th className="w-10 p-2" aria-label="Save it" /><th className="p-2">Game</th><th className="p-2 text-right">Score</th><th className="p-2 text-right">Date</th></tr></thead>
            <tbody>
              {read.games.map((g) => {
                const on = !dropped.has(g.line);
                const day = g.startsAt ? new Date(g.startsAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: zone }) : g.date ? g.date.split('-').reverse().join('/') : '';
                const read = [g.home !== g.typed.home ? g.typed.home : null, g.away !== g.typed.away ? g.typed.away : null].filter(Boolean);
                return (
                  <tr key={g.line} className={`border-t border-line ${on ? '' : 'text-muted line-through'}`}>
                    <td className="p-2"><input type="checkbox" className="h-5 w-5" checked={on} aria-label={`Save ${g.home} v ${g.away}`} onChange={() => setDropped((d) => { const n = new Set(d); if (!n.delete(g.line)) n.add(g.line); return n; })} /></td>
                    <td className="p-2"><span className="font-semibold">{g.home} v {g.away}</span>{read.length ? <span className="block text-[12px] text-muted">Written as {read.join(' and ')}</span> : null}</td>
                    <td className="tnum p-2 text-right">{g.homeScore != null ? `${g.homeScore}-${g.awayScore}` : 'To play'}</td>
                    <td className="tnum whitespace-nowrap p-2 text-right">{day || 'No date'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {lists.map((s) => <p key={s.team} className="m-0 text-[14px]"><strong>{s.team}:</strong> {s.names.join(', ')}</p>)}
        {from === 'cuescore' && league ? <Check label={`I run this league on CueScore, or ${league.owner} has asked me to bring it over`} on={mine} onChange={setMine} /> : null}
        <ErrorNote>{error}</ErrorNote>
        <div className="flex gap-2">
          <Button disabled={busy} onClick={() => setLooking(false)}>Back</Button>
          <Button variant="primary" disabled={busy || (!games.length && !lists.length) || (from === 'cuescore' && !mine)} onClick={() => void save()}>{busy ? 'Saving…' : 'Save the season'}</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {cue ? <Segmented<'paste' | 'cuescore'> label="Where it comes from" value={from} onChange={setFrom} options={[{ value: 'paste', label: 'Paste or upload' }, { value: 'cuescore', label: 'CueScore link' }]} /> : null}
      {from === 'paste' ? (
        <>
          <Field label="Games, one per line" hint="Played or still to play. For example: 02/11/2026 Matero 14-11 Chongwe, or Matero vs Chongwe 14/12/2026 18:00. Teams that are not here yet are added.">
            <textarea className={`${fieldCls} h-48 py-2`} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          <FileUpload onRows={(rows) => setText((t) => appendLines(t, gameLinesFromRows(rows)))} />
          {read.problems.map((p) => <p key={p.line} className="m-0 text-[13px] text-danger">Line {p.line}, “{p.text}”: {p.reason}</p>)}
        </>
      ) : (
        <>
          <Field label="Link to the league on CueScore" hint="Team leagues only. It brings teams, dates and match scores, but not the single games inside each match.">
            <input className={fieldCls} inputMode="url" autoCapitalize="none" value={link} placeholder="cuescore.com/tournament/..." onChange={(e) => { setLink(e.target.value); setLeague(null); setMine(false); }} />
          </Field>
          {league ? <p className="m-0 text-[14px]"><strong>{league.name}</strong>, run by {league.owner}. {count(league.games.length, 'match', 'matches')}.</p> : <Button className="self-start" disabled={busy || !link.trim()} onClick={() => void run(async () => setLeague(await api.readCuescore(token, link)))}>{busy ? 'Reading…' : 'Read it'}</Button>}
        </>
      )}
      <Field label="Players (if you have them)" hint="A team’s name, then its players on the lines under it. Or Matero: Joseph Banda, Mary Phiri. Adults only.">
        <textarea className={`${fieldCls} h-32 py-2`} value={players} onChange={(e) => setPlayers(e.target.value)} />
      </Field>
      {players.trim() ? squads.problems.map((p) => <p key={p.line} className="m-0 text-[13px] text-danger">Players, line {p.line}: {p.reason}</p>) : null}
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy || (!read.games.length && !lists.length) || read.problems.length > 0 || squads.problems.length > 0} onClick={() => void look()}>Check every row</Button>
    </div>
  );
}
