import { useEffect, useRef, useState } from 'react';
import { fetchTv } from '../../lib/tv';
import type { TvMatch, TvView } from '../../lib/tv';
import { winnerName } from './story';

export interface Flash {
  channel: string;
  m: TvMatch;
}

/**
 * One or several events, kept fresh. `flash` lists matches that finished in any of them while we were watching, oldest
 * first.
 */
export function useChannels(ids: string[]) {
  const [views, setViews] = useState<Record<string, TvView>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [flash, setFlash] = useState<Flash[]>([]);
  const finished = useRef<Record<string, Set<string>>>({});
  const list = ids.join(',');
  useEffect(() => {
    let stop = false;
    finished.current = {};
    setViews({});
    setErrors({});
    setFlash([]);
    const load = (id: string) =>
      fetchTv(id)
        .then((r) => {
          if (stop) return;
          setViews((all) => ({ ...all, [id]: r }));
          // The first look is the starting point.
          const done = r.matches.filter((m) => m.finished);
          const before = finished.current[id];
          if (before) {
            const fresh = done.filter((m) => !before.has(m.id) && winnerName(m));
            if (fresh.length) setFlash((f) => [...f, ...fresh.map((m) => ({ channel: id, m }))]);
          }
          finished.current[id] = new Set(done.map((m) => m.id));
        })
        .catch((e: unknown) => !stop && setErrors((all) => ({ ...all, [id]: e instanceof Error ? e.message : 'Could not load this event.' })));
    const all = () => list.split(',').filter(Boolean).forEach((id) => void load(id));
    all();
    const t = window.setInterval(all, 8000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [list]);
  return { views, errors, flash, nextFlash: () => setFlash((f) => f.slice(1)) };
}

export function useTv(id: string) {
  const { views, errors } = useChannels([id]);
  return { v: views[id] ?? null, error: errors[id] ?? null };
}

export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const change = () => setOn(m.matches);
    m.addEventListener('change', change);
    change();
    return () => m.removeEventListener('change', change);
  }, [query]);
  return on;
}

/** Counts up every `ms`, for things that take turns. */
export function useTurn(ms: number): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setN((x) => x + 1), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return n;
}
