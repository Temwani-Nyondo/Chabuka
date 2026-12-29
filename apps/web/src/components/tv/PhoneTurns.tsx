// Several events on one phone: each gets a while on screen, then the next, with the same sting as the TV.
import { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import type { TvView } from '../../lib/tv';
import { CUT_MS, LiveMark, STING_MS, Sting } from './brand';
import { Phone } from './Phone';

/** Long enough to read a screenful. Any touch starts the count again. */
const STAY_MS = 14_000;

export function PhoneTurns({ ids, views, errors, bib }: { ids: string[]; views: Record<string, TvView>; errors: Record<string, string>; bib: number | null }) {
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(false);
  const [sting, setSting] = useState<{ n: number; label: string; event?: string } | null>(null);
  const [touched, setTouched] = useState(0);
  const stings = useRef(0);
  const current = useRef<HTMLButtonElement | null>(null);
  const open = ids[at % ids.length]!;
  const v = views[open];
  const next = (at + 1) % ids.length;
  const nextName = views[ids[next]!]?.name;

  useEffect(() => {
    if (paused) return;
    let cut = 0;
    const due = window.setTimeout(
      () => {
        setSting({ n: ++stings.current, label: 'Coming up', event: nextName });
        cut = window.setTimeout(() => {
          setAt(next);
          window.scrollTo(0, 0);
        }, CUT_MS);
      },
      // An event that cannot be loaded does not hold up the others.
      !v && errors[open] ? 0 : STAY_MS,
    );
    return () => {
      window.clearTimeout(due);
      window.clearTimeout(cut);
    };
  }, [at, paused, touched, !!v]);
  useEffect(() => {
    if (!sting) return;
    const t = window.setTimeout(() => setSting(null), STING_MS);
    return () => window.clearTimeout(t);
  }, [sting]);
  useEffect(() => {
    current.current?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [at]);

  return (
    <div onPointerDown={() => setTouched((n) => n + 1)} onTouchMove={() => setTouched((n) => n + 1)}>
      <div className="tvm-switch">
        <button type="button" className="tvm-hold" aria-label={paused ? 'Start taking turns' : 'Stay on this one'} onClick={() => setPaused((p) => !p)}>
          {paused ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />}
        </button>
        {ids.map((x, i) => (
          <button
            key={x}
            ref={x === open ? current : undefined}
            type="button"
            aria-pressed={x === open}
            // Choosing one yourself holds it there.
            onClick={() => {
              setAt(i);
              setPaused(true);
              setSting(null);
            }}
          >
            {views[x]?.name ?? 'Loading…'}
          </button>
        ))}
      </div>
      {v ? (
        <Phone key={open} v={v} bib={bib} />
      ) : (
        <div className="tvx tvx-loading">
          <LiveMark size={160} loop />
          <p>{errors[open] ?? 'Loading…'}</p>
        </div>
      )}
      {sting ? (
        <div className="tvm-sting">
          <Sting key={sting.n} n={sting.n} label={sting.label} event={sting.event} />
        </div>
      ) : null}
    </div>
  );
}
