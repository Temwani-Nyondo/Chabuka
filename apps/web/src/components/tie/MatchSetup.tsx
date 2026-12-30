import { useState } from 'react';
import { POOL_GAMES, lineupSize, rotation, tieProblem, tieRulesOf } from '@chabuka/shared';
import type { TieGame, TieRules } from '@chabuka/shared';
import { Button, ErrorNote, Segmented } from '../ui';
import { Check, Field, fieldCls, Num } from './parts';
import { saveTieTemplate } from '../../lib/ties';

// How one match works in this competition: a single result, everyone playing everyone, or the organiser's own list of
// games; then how it is won, and how the line-ups work. Nothing here is on until the organiser turns it on.

type Kind = 'one' | 'rotation' | 'list';
const GAMES = ['8-ball', 'Blackball', '9-ball', '10-ball', 'Snooker'];

/** Is this list the "everyone plays everyone" one? Then it opens as that, with its numbers filled in. */
function asRotation(games: TieGame[]): { size: number; rounds: number; raceTo: number; game: string } | null {
  const size = lineupSize(games);
  if (!size || !games[0] || games.length % size) return null;
  const o = { size, rounds: games.length / size, raceTo: games[0].raceTo, game: games[0].game ?? '' };
  const same = (a: TieGame, b: TieGame) => a.label === b.label && a.players === b.players && a.raceTo === b.raceTo && (a.game ?? '') === (b.game ?? '') && a.home?.join() === b.home?.join() && a.away?.join() === b.away?.join();
  return rotation({ ...o, game: o.game || undefined }).every((g, i) => same(g, games[i]!)) ? o : null;
}

export default function MatchSetup({ token, competitionId, games: saved, rules: savedRules, divisions = 1, onSaved }: { token: string; competitionId: string; games: unknown; rules: unknown; divisions?: number; onSaved: () => void }) {
  const initial = Array.isArray(saved) ? (saved as TieGame[]) : [];
  const [rot, setRot] = useState(() => asRotation(initial) ?? { size: 5, rounds: 5, raceTo: 1, game: '' });
  const [kind, setKind] = useState<Kind>(() => (!initial.length ? 'one' : asRotation(initial) ? 'rotation' : 'list'));
  const [list, setList] = useState<TieGame[]>(initial);
  const [rules, setRules] = useState<TieRules>(() => tieRulesOf(savedRules));
  const [every, setEvery] = useState(divisions > 1);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const built = rotation({ size: rot.size, rounds: rot.rounds, raceTo: rot.raceTo, ...(rot.game ? { game: rot.game } : {}) });
  const games = kind === 'one' ? [] : kind === 'rotation' ? built : list;
  const placed = list.some((g) => g.home);
  const problem = kind === 'one' ? null : games.length > 60 ? 'That is more than 60 games.' : !games.length ? 'Add a game.' : games.some((g) => !g.label.trim()) ? 'Give every game a name.' : tieProblem(games, rules);
  const rule = (patch: Partial<TieRules>) => setRules((r) => ({ ...r, ...patch }));
  const set = (i: number, patch: Partial<TieGame>) => setList((g) => g.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  const choose = (k: Kind) => {
    // Moving from the rotation to a list starts from the same games, so one can be changed without typing the rest.
    if (k === 'list' && kind === 'rotation') setList(built);
    setKind(k);
  };
  const place = (on: boolean) => setList((gs) => gs.map(({ home: _h, away: _a, ...g }, i) => (on ? { ...g, home: g.players === 2 ? [1, 2] : [(i % 20) + 1], away: g.players === 2 ? [1, 2] : [(i % 20) + 1] } : g)));

  const save = async () => {
    setBusy(true);
    setNote(null);
    setError(null);
    try {
      await saveTieTemplate(token, { competitionId, games: games.length ? games.map((g) => ({ ...g, label: g.label.trim() })) : null, rules: games.length ? rules : { ...rules, target: null }, everyDivision: divisions > 1 && every });
      setNote('Saved.');
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <Segmented<Kind> label="What a match is" value={kind} onChange={choose} options={[{ value: 'one', label: 'One result' }, { value: 'rotation', label: 'Everyone plays everyone' }, { value: 'list', label: 'My own list' }]} />

      {kind === 'one' ? <p className="m-0 text-[14px] text-muted">Each match has one score.</p> : null}

      {kind === 'rotation' ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Num label="Players in each team" min={1} max={12} value={rot.size} onChange={(size) => setRot((r) => ({ ...r, size: size ?? 1, rounds: r.rounds === r.size ? (size ?? 1) : r.rounds }))} />
            <Num label="Rounds" min={1} max={20} value={rot.rounds} onChange={(rounds) => setRot((r) => ({ ...r, rounds: rounds ?? 1 }))} />
            <Num label="Each game is first to" min={1} max={25} value={rot.raceTo} onChange={(raceTo) => setRot((r) => ({ ...r, raceTo: raceTo ?? 1 }))} />
            <Field label="Game">
              <GameSelect value={rot.game} onChange={(game) => setRot((r) => ({ ...r, game }))} />
            </Field>
          </div>
          <p className="m-0 text-[14px] text-muted">
            {built.length} games. {rot.rounds >= rot.size ? 'Everyone meets everyone in the other team' : `Each player meets ${rot.rounds} of the other team`}
            {rot.rounds > rot.size ? ', some of them more than once' : ''}.
          </p>
        </>
      ) : null}

      {kind === 'list' ? (
        <div className="flex flex-col gap-3">
          {list.map((g, i) => (
            <div key={i} className="flex flex-col gap-2 rounded-xl border border-line p-3">
              <div className="flex items-center gap-2">
                <span className="tnum w-5 shrink-0 text-[13px] font-bold text-muted">{i + 1}</span>
                <input className={fieldCls} aria-label={`Name of game ${i + 1}`} value={g.label} placeholder="Singles 1" maxLength={40} onChange={(e) => set(i, { label: e.target.value })} />
                <Button size="sm" variant="ghost" aria-label={`Remove game ${i + 1}`} onClick={() => setList((x) => x.filter((_, j) => j !== i))}>Remove</Button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <select
                  className={fieldCls}
                  aria-label={`Game ${i + 1} is singles or doubles`}
                  value={g.players}
                  onChange={(e) => {
                    const two = Number(e.target.value) === 2;
                    set(i, { players: two ? 2 : 1, ...(g.home ? { home: two ? [1, 2] : [1], away: two ? [1, 2] : [1] } : {}) });
                  }}
                >
                  <option value={1}>Singles</option>
                  <option value={2}>Doubles</option>
                </select>
                <GameSelect label={`Game ${i + 1} is played as`} value={g.game ?? ''} onChange={(game) => setList((x) => x.map((y, j) => { if (j !== i) return y; const { game: _, ...rest } = y; return game ? { ...rest, game } : rest; }))} />
                <label className="flex items-center gap-1.5 text-[13px] text-muted">
                  First to
                  <input className={fieldCls} inputMode="numeric" aria-label={`Game ${i + 1} is first to`} value={g.raceTo} onChange={(e) => set(i, { raceTo: Math.max(1, Math.min(25, Number(e.target.value.replace(/\D/g, '')) || 1)) })} />
                </label>
              </div>
              {g.home ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted">
                  {(['home', 'away'] as const).map((side) => (
                    <span key={side} className="flex items-center gap-1.5">
                      {side === 'home' ? 'Home player' : 'Away player'}
                      {(g[side] ?? []).map((p, at) => (
                        <input
                          key={at}
                          className={`${fieldCls} w-14`}
                          inputMode="numeric"
                          aria-label={`Game ${i + 1}, ${side} place ${at + 1}`}
                          value={p}
                          onChange={(e) => set(i, { [side]: (g[side] ?? []).map((v, k) => (k === at ? Math.max(1, Math.min(20, Number(e.target.value.replace(/\D/g, '')) || 1)) : v)) })}
                        />
                      ))}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
          <Button
            className="self-start"
            disabled={list.length >= 60}
            onClick={() => setList((g) => [...g, { label: g.length ? `Game ${g.length + 1}` : 'Game 1', players: 1, raceTo: g.at(-1)?.raceTo ?? 5, ...(g.at(-1)?.game ? { game: g.at(-1)!.game } : {}), ...(placed ? { home: [1], away: [1] } : {}) }])}
          >
            Add a game
          </Button>
          {list.length ? <Check label="Captains hand in one numbered line-up" hint="Each game then says which numbers play it. Off: captains pick for each game." on={placed} onChange={place} /> : null}
        </div>
      ) : null}

      {kind !== 'one' ? (
        <>
          <div className="flex flex-col gap-3 border-t border-line pt-4">
            <strong className="text-[14px]">Winning the match</strong>
            {games.some((g) => g.raceTo > 1) ? (
              <Segmented<TieRules['count']> label="What the match score counts" value={rules.count} onChange={(count) => rule({ count })} options={[{ value: 'games', label: 'Count games won' }, { value: 'frames', label: 'Count every frame' }]} />
            ) : null}
            <Num label={`First to this many ${rules.count === 'frames' ? 'frames' : 'games'} wins`} hint="The match stops there. Leave it empty to play every game." min={1} max={500} value={rules.target} onChange={(target) => rule({ target })} />
            <Check label="A match can end level" hint="Off: a deciding game is played." on={rules.draws} onChange={(draws) => rule({ draws })} />
          </div>
          <div className="flex flex-col gap-3 border-t border-line pt-4">
            <strong className="text-[14px]">Line-ups</strong>
            <Check label="Keep line-ups secret until both are in" on={rules.hidden} onChange={(hidden) => rule({ hidden })} />
            <Num label="Close line-ups this many hours before" hint="Leave it empty to let captains change theirs until the first game." min={0} max={168} value={rules.lineupHours} onChange={(lineupHours) => rule({ lineupHours })} />
            <Check label="Captains can swap a player during the match" on={rules.subs} onChange={(subs) => rule({ subs })} />
          </div>
        </>
      ) : null}
      <div className="flex flex-col gap-3 border-t border-line pt-4">
        <Check label="Captains can agree a new date" hint="One asks, the other says yes, and you are told." on={rules.moves} onChange={(moves) => rule({ moves })} />
        {kind !== 'one' ? <Check label="Show every player's record" hint="Never shown for under-18 competitions." on={rules.showPlayers} onChange={(showPlayers) => rule({ showPlayers })} /> : null}
        {games.some((g) => g.players === 1 && (POOL_GAMES as readonly string[]).includes(g.game ?? '')) ? <Check label="Singles games count for players’ ratings" hint="From results that become final after you turn it on. Only players with an account, in games where you chose what is played." on={rules.rated} onChange={(rated) => rule({ rated })} /> : null}
        {divisions > 1 ? <Check label="Use this in every division" on={every} onChange={setEvery} /> : null}
      </div>
      <ErrorNote>{error}</ErrorNote>
      {problem ? <p className="m-0 text-[14px] text-danger" role="alert">{problem}</p> : null}
      <Button variant="primary" disabled={busy || !!problem} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</Button>
      {note ? <p className="m-0 text-[14px] text-muted" role="status">{note}</p> : null}
    </div>
  );
}

function GameSelect({ value, label, onChange }: { value: string; label?: string; onChange: (v: string) => void }) {
  return (
    <select className={fieldCls} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Any game</option>
      {value && !GAMES.includes(value) ? <option value={value}>{value}</option> : null}
      {GAMES.map((g) => <option key={g} value={g}>{g}</option>)}
    </select>
  );
}
