// Small display helpers shared by the web lists: one row per weekly series, and grouped notifications.

/** Lusaka calendar day (UTC+2, no daylight saving) of an ISO time, as YYYY-MM-DD. */
export function lusakaDay(iso: string): string {
  return new Date(new Date(iso).getTime() + 2 * 3600 * 1000).toISOString().slice(0, 10);
}

export interface SeriesCollapsed<T> {
  item: T;
  /** Start times of the same series' later games in the list, soonest first. */
  laterDates: string[];
}

/**
 * A weekly series shows once: its soonest game stays where that game sat in the list, carrying the later dates.
 * Games outside a series pass through unchanged.
 */
export function collapseSeries<T>(items: T[], info: (item: T) => { seriesId: string | null | undefined; startsAt: string }): SeriesCollapsed<T>[] {
  const soonest = new Map<string, T>();
  for (const it of items) {
    const { seriesId, startsAt } = info(it);
    if (!seriesId) continue;
    const cur = soonest.get(seriesId);
    if (!cur || new Date(startsAt).getTime() < new Date(info(cur).startsAt).getTime()) soonest.set(seriesId, it);
  }
  const out: SeriesCollapsed<T>[] = [];
  for (const it of items) {
    const { seriesId } = info(it);
    if (!seriesId) {
      out.push({ item: it, laterDates: [] });
      continue;
    }
    if (soonest.get(seriesId) !== it) continue;
    const later = items
      .filter((o) => o !== it && info(o).seriesId === seriesId)
      .map((o) => info(o).startsAt)
      .sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
    out.push({ item: it, laterDates: later });
  }
  return out;
}

export interface GroupableNote {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  created_at: string;
  read_at: string | null;
}

export interface NoteGroup<N extends GroupableNote> {
  key: string;
  /** Newest first, as given. The first one is the row's face. */
  notes: N[];
}

function stable(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? '';
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${k}:${stable(o[k])}`)
    .join(',')}}`;
}

/**
 * Notes of the same kind about the same thing on the same Lusaka day become one row. "Same thing" is the game for
 * joins (each join names a different player), otherwise an identical payload (repeat booking requests).
 */
export function groupNotes<N extends GroupableNote>(notes: N[]): NoteGroup<N>[] {
  const groups = new Map<string, NoteGroup<N>>();
  for (const n of notes) {
    const matchId = typeof n.payload['matchId'] === 'string' ? n.payload['matchId'] : null;
    const target = n.type === 'player_joined' && matchId ? `match:${matchId}` : stable(n.payload);
    const key = `${n.type}|${target}|${lusakaDay(n.created_at)}`;
    const g = groups.get(key);
    if (g) g.notes.push(n);
    else groups.set(key, { key, notes: [n] });
  }
  return [...groups.values()];
}

/** "Mutale", "Mutale and Bwalya", "Mutale and 3 others", or "4 players" when nobody is named. */
export function peopleLabel(names: (string | null | undefined)[], total: number, noun = 'player'): string {
  const named = [...new Set(names.map((n) => (n ?? '').trim()).filter(Boolean))];
  if (named.length === 0) return total === 1 ? `A ${noun}` : `${total} ${noun}s`;
  const first = named[0]!;
  const rest = total - 1;
  if (rest <= 0) return first;
  if (rest === 1 && named[1]) return `${first} and ${named[1]}`;
  return `${first} and ${rest} other${rest === 1 ? '' : 's'}`;
}
