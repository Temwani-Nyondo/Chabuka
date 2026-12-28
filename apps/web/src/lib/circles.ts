import { circleSports } from './circleSports';
import { circleSchema, matchSchema } from '@chabuka/shared';
import type { Circle, Match } from '@chabuka/shared';
import { supabase } from './supabase';
import { fetchOpenMatches } from './matches';
import { API_BASE } from './api';

export interface CircleListing {
  circle: Circle;
  memberCount: number;
  isMember: boolean;
}

export async function fetchCircles(userId: string): Promise<CircleListing[]> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data, error } = await supabase.from('circles').select('*').order('created_at', { ascending: false }).limit(40);
  if (error) throw new Error(error.message);
  const circles = (data ?? [])
    .map((row) => {
      const parsed = circleSchema.safeParse(row);
      return parsed.success ? parsed.data : null;
    })
    .filter((c): c is Circle => c !== null);
  if (circles.length === 0) return [];
  const ids = circles.map((c) => c.id);
  // Who is in a private circle is its members' business; how many is not.
  const [{ data: memberRows }, { data: countRows }] = await Promise.all([
    supabase.from('circle_members').select('circle_id,user_id,removed_at').in('circle_id', ids),
    supabase.rpc('circle_member_counts', { p_circles: ids }),
  ]);
  const counts = new Map<string, number>();
  const mine = new Set<string>();
  for (const row of (memberRows ?? []) as { circle_id: string; user_id: string; removed_at?: string | null }[]) {
    // Removed members are not counted, and are not members.
    if (row.removed_at) continue;
    if (row.user_id === userId) mine.add(row.circle_id);
  }
  for (const row of (countRows ?? []) as { circle_id: string; members: number }[]) counts.set(row.circle_id, Number(row.members));
  return circles.map((circle) => ({
    circle,
    memberCount: counts.get(circle.id) ?? 0,
    isMember: mine.has(circle.id),
  }));
}

export async function fetchCircleEvents(circleId: string): Promise<Match[]> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data, error } = await supabase
    .from('matches')
    .select('*')
    .eq('circle_id', circleId)
    .gte('starts_at', new Date().toISOString())
    .order('starts_at')
    .limit(10);
  if (error) throw new Error(error.message);
  return (data ?? [])
    .map((row) => {
      const parsed = matchSchema.safeParse(row);
      return parsed.success ? parsed.data : null;
    })
    .filter((m): m is Match => m !== null);
}

// Subscriber feed: games tagged to the circle plus every open game in the
// circle's sport, soonest first. A marathon circle sees marathons whether
// or not anyone tagged them; a sport-less circle shows tagged games only.
export async function fetchCircleFeed(
  circle: Pick<Circle, 'id' | 'sport_id'>,
  userId: string,
): Promise<{ match: Match; tagged: boolean }[]> {
  const tagged = await fetchCircleEvents(circle.id);
  const seen = new Set(tagged.map((m) => m.id));
  const feed: { match: Match; tagged: boolean }[] = tagged.map((match) => ({ match, tagged: true }));
  if (circle.sport_id) {
    const open = await fetchOpenMatches(userId).catch(() => []);
    for (const listing of open) {
      if (seen.has(listing.match.id)) continue;
      if (!circleSports(circle).includes(listing.match.sport_id)) continue;
      seen.add(listing.match.id);
      feed.push({ match: listing.match, tagged: false });
    }
  }
  return feed.sort((a, b) => +new Date(a.match.starts_at) - +new Date(b.match.starts_at));
}

/** Says a Circles screen was opened, so it can be seen whether people find them. Failure does not matter. */
export function noteCircleOpen(token: string, what: 'hub' | 'circle'): void {
  void fetch(`${API_BASE}/api/circles/opened`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ what }),
  }).catch(() => undefined);
}
