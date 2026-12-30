import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Trophy } from 'lucide-react';
import { POOL_GAMES, POOL_GAME_LABELS } from '@chabuka/shared';
import { fetchRankings } from '../../lib/pool';
import type { Leaders as Board } from '../../lib/pool';
import { EmptyState, ErrorNote, Section } from '../ui';
import { fieldCls } from '../tie/parts';

const country = (code: string) => new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;

/** The best rated players in one game: everywhere, or in one country, town or club. */
export default function Leaders({ token, first }: { token: string; first: string }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [where, setWhere] = useState('');
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const game = picked ?? first;
  useEffect(() => {
    let stop = false;
    const at = where.indexOf(':');
    fetchRankings(token, { game, ...(where ? { [where.slice(0, at)]: where.slice(at + 1) } : {}) })
      .then((b) => {
        if (stop) return;
        setBoard(b);
        setError(null);
      })
      .catch((e: Error) => !stop && setError(e.message));
    return () => {
      stop = true;
    };
  }, [token, game, where]);
  return (
    <Section title="Best rated players">
      <div className="grid grid-cols-2 gap-2">
        <select className={fieldCls} aria-label="Game" value={game} onChange={(e) => { setPicked(e.target.value); setWhere(''); }}>
          {POOL_GAMES.filter((g) => g !== 'other').map((g) => <option key={g} value={g}>{POOL_GAME_LABELS[g]}</option>)}
        </select>
        <select className={fieldCls} aria-label="Where" value={where} onChange={(e) => setWhere(e.target.value)}>
          <option value="">Everywhere</option>
          {board?.countries.length ? <optgroup label="Country">{board.countries.map((c) => <option key={c} value={`country:${c}`}>{country(c)}</option>)}</optgroup> : null}
          {board?.towns.length ? <optgroup label="Town">{board.towns.map((t) => <option key={t} value={`town:${t}`}>{t}</option>)}</optgroup> : null}
          {board?.clubs.length ? <optgroup label="Your teams">{board.clubs.map((c) => <option key={c.id} value={`club:${c.id}`}>{c.name}</option>)}</optgroup> : null}
        </select>
      </div>
      <ErrorNote>{error}</ErrorNote>
      {board && !board.players.length ? (
        <EmptyState icon={<Trophy size={22} />} title="Nobody yet" body="Players appear here after three matches in this game." />
      ) : (
        <ol className="m-0 flex list-none flex-col divide-y divide-line p-0">
          {board?.players.map((r) => (
            <li key={r.userId} className="flex items-center gap-3 py-2 text-[14px]">
              <span className="tnum w-6 text-right font-semibold text-muted">{r.rank}</span>
              <Link to={`/players/${r.userId}`} className="min-w-0 flex-1 truncate font-semibold">{r.name}</Link>
              <span className="tnum text-muted">{r.won} of {r.played} won</span>
              <span className="tnum w-12 text-right font-bold">{r.rating}</span>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}
