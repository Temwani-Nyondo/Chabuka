// The sports list, fetched once per page load and shared, so lists can turn a sport_id into a name (for icons and
// labels) without each asking the database again.
import { useEffect, useState } from 'react';
import type { Sport } from '@chabuka/shared';
import { fetchSports } from './matches';

let cache: Sport[] | null = null;
let inflight: Promise<Sport[]> | null = null;

function load(): Promise<Sport[]> {
  if (cache) return Promise.resolve(cache);
  inflight ??= fetchSports()
    .then((rows) => {
      cache = rows;
      return rows;
    })
    .catch(() => {
      inflight = null;
      return [] as Sport[];
    });
  return inflight;
}

/** Sport name by id ('' while loading or unknown). */
export function useSportNames(): (id: string | null | undefined) => string {
  const [sports, setSports] = useState<Sport[]>(cache ?? []);
  useEffect(() => {
    if (cache) return;
    let live = true;
    void load().then((rows) => {
      if (live) setSports(rows);
    });
    return () => {
      live = false;
    };
  }, []);
  return (id) => (id ? (sports.find((s) => s.id === id)?.name ?? '') : '');
}
