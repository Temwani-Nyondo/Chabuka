import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, Plus } from 'lucide-react';
import { LiveMark } from '../components/tv/brand';
import { sportLabel } from '../components/GameCard';
import { sportTheme } from '../components/ui/sport';
import { fetchChannels } from '../lib/tv';
import type { TvChannel } from '../lib/tv';

// The channel guide: pick one event to watch, or up to six to keep an eye on at once.
const MOST = 6;
const STATUS: Record<string, string> = { live: 'Live', registration: 'Coming up', finished: 'Finished' };

export default function TvGuidePage() {
  const go = useNavigate();
  const [list, setList] = useState<TvChannel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sport, setSport] = useState('');
  const [picked, setPicked] = useState<string[]>([]);

  useEffect(() => {
    let stop = false;
    const load = () =>
      fetchChannels()
        .then((r) => !stop && setList(r))
        .catch((e: unknown) => !stop && setError(e instanceof Error ? e.message : 'Could not load the channels.'));
    void load();
    const t = window.setInterval(() => void load(), 30_000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, []);

  const sports = [...new Set((list ?? []).map((c) => c.sport))].sort();
  const shown = (list ?? []).filter((c) => !sport || c.sport === sport);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < MOST ? [...p, id] : p));
  return (
    <div className="tvg">
      <header>
        <LiveMark size={48} />
        <h1>Chabuka TV</h1>
        <p>Tap an event to watch it. Add up to {MOST} to follow together.</p>
      </header>
      {sports.length > 1 ? (
        <div className="tvm-chips">
          {['', ...sports].map((s) => (
            <button key={s || 'all'} type="button" aria-pressed={s === sport} onClick={() => setSport(s)}>
              {s ? sportLabel(s) : 'All sports'}
            </button>
          ))}
        </div>
      ) : null}
      {!list ? <p className="tvm-empty">{error ?? 'Loading…'}</p> : shown.length === 0 ? <p className="tvm-empty">No events to watch yet.</p> : null}
      <ul>
        {shown.map((c) => {
          const on = picked.includes(c.competitionId);
          return (
            <li key={c.competitionId} className={on ? 'is-picked' : ''} style={{ ['--tv-surface' as string]: sportTheme(c.sport).surface }}>
              <Link to={`/tv/${c.competitionId}`}>
                <span className={`tvg-status is-${c.status}`}>{STATUS[c.status] ?? c.status}</span>
                <strong>{c.name}</strong>
                <span>
                  {sportLabel(c.sport)} · {c.note}
                </span>
              </Link>
              <button type="button" onClick={() => toggle(c.competitionId)} aria-pressed={on} aria-label={`${on ? 'Remove' : 'Add'} ${c.name}`} disabled={!on && picked.length >= MOST}>
                {on ? <Check size={20} aria-hidden="true" /> : <Plus size={20} aria-hidden="true" />}
              </button>
            </li>
          );
        })}
      </ul>
      {picked.length ? (
        <div className="tvg-go">
          {picked.length === 1 ? (
            <button type="button" onClick={() => go(`/tv/${picked[0]}`)}>
              Watch
            </button>
          ) : (
            <>
              <button type="button" onClick={() => go(`/tv/rotate?ids=${picked.join(',')}`)}>
                One screen, taking turns
              </button>
              <button type="button" className="is-second" onClick={() => go(`/tv/wall?ids=${picked.join(',')}`)}>
                Side by side
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
