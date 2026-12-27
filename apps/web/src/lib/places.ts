import { createContext, useContext, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { fetchMyOrgs, ORG_KIND_LABEL, ROLE_LABEL, isEducation } from './orgs';
import { fetchMyLeagues } from './leagues';
import { fetchMyVenues } from './venueBooking';
import { fetchMyTeams, isCaptainRole } from './teams';
import { fetchFamily } from './family';
import { fetchSports } from './matches';
import { supabase } from './supabase';
import { useDataChanged } from './dataChanged';

export type PlaceType = 'team' | 'org' | 'league' | 'competition' | 'event' | 'venue' | 'child';

export interface Place {
  path: string;
  base: string;
  name: string;
  type: PlaceType;
  /** What it is and what you are there: "School · you are director". */
  sub: string;
  /** Teams: you are the owner or a captain. */
  leader?: boolean;
  /** Schools and clubs: your role, and what Chabuka's check of the place allows so far. */
  role?: 'director' | 'admin' | 'coach' | 'lead';
  approved?: boolean;
  canStart?: boolean;
  /** A school, college or university: its menu is the sport year. */
  education?: boolean;
  /** Leagues: you organise it (a scorer only records results). */
  organiser?: boolean;
}

/** These have their own menu. A race, golf day, pool event or child is one page under the usual menu. */
export function hasMenu(p: Place): boolean {
  return p.type !== 'event' && p.type !== 'child';
}

export interface Places {
  places: Place[];
  /** The place being looked at, when it has its own menu. */
  here: Place | null;
  /** False until the first answer is in, so nobody is told they have nothing while it loads. */
  loaded: boolean;
}

export const PlacesContext = createContext<Places>({ places: [], here: null, loaded: false });

/** Everything this account plays for or runs. Read it anywhere inside the app frame. */
export function usePlaces(): Places {
  return useContext(PlacesContext);
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

async function teams(userId: string): Promise<Place[]> {
  const mine = await fetchMyTeams(userId);
  return mine.map(({ team, role }) => ({
    path: `/teams/${team.id}`,
    base: `/teams/${team.id}`,
    name: team.name,
    type: 'team',
    sub: role === 'owner' ? 'You run it' : role === 'captain' ? 'You are captain' : 'You play',
    leader: isCaptainRole(role),
  }));
}

async function orgs(token: string): Promise<Place[]> {
  const { orgs: mine } = await fetchMyOrgs(token);
  return mine.map((o) => ({
    path: `/orgs/${o.id}`,
    base: `/orgs/${o.id}`,
    name: o.name,
    type: 'org',
    sub: `${ORG_KIND_LABEL[o.kind]} · you are ${ROLE_LABEL[o.role].toLowerCase()}`,
    role: o.role,
    approved: o.review_status === 'approved',
    // Clubs and academies start with adults while Chabuka checks them; schools wait.
    canStart: o.review_status === 'approved' || ((o.kind === 'club' || o.kind === 'academy') && o.review_status === 'pending'),
    education: isEducation(o.kind),
  }));
}

async function leagues(token: string): Promise<Place[]> {
  const { leagues: mine } = await fetchMyLeagues(token);
  return mine.map((l) => ({
    path: `/leagues/${l.id}`,
    base: `/leagues/${l.id}`,
    name: l.name,
    type: 'league',
    sub: l.role === 'scorer' ? 'League · you record results' : 'League · you organise it',
    organiser: l.role !== 'scorer',
  }));
}

/** Tournaments, cups, races, golf days and pool events this account organises. A league's divisions are the league's. */
async function competitions(userId: string): Promise<Place[]> {
  if (!supabase) return [];
  const [{ data, error }, sports] = await Promise.all([
    supabase.from('competitions').select('id,name,kind,sport_id,league_id').eq('organiser_id', userId).order('created_at', { ascending: false }).limit(60),
    fetchSports().catch(() => []),
  ]);
  if (error) throw new Error(error.message);
  const sportName = new Map(sports.map((s) => [s.id, s.name]));
  const rows = (data ?? []) as { id: string; name: string; kind: string; sport_id: string; league_id: string | null }[];
  return rows
    .filter((c) => !c.league_id)
    .map((c) => {
      const sport = sportName.get(c.sport_id) ?? '';
      const pool = /pool|billiard|snooker/i.test(sport);
      const one = c.kind === 'race' ? 'races' : c.kind === 'golf_day' ? 'golf' : pool ? 'pool' : null;
      const path = one ? `/${one}/${c.id}` : `/competitions/${c.id}`;
      const what = c.kind === 'race' ? 'Race or ride' : c.kind === 'golf_day' ? 'Golf day' : pool ? 'Pool tournament' : sport ? `${capital(sport)} competition` : 'Competition';
      return { path, base: path, name: c.name, type: one ? 'event' : 'competition', sub: `${what} · you organise it` } as Place;
    });
}

async function venues(token: string): Promise<Place[]> {
  const mine = await fetchMyVenues(token);
  return mine.map((v) => ({ path: `/venues/${v.id}/manage`, base: `/venues/${v.id}`, name: v.name, type: 'venue', sub: 'Venue' }));
}

async function children(token: string): Promise<Place[]> {
  const family = await fetchFamily(token);
  return family.children.map((c) => ({
    path: '/family',
    base: '/family',
    name: c.name,
    type: 'child',
    sub: c.teams.length ? c.teams.map((t) => t.name).join(', ') : 'Your child',
  }));
}

/** The app frame loads them once and shares them through PlacesContext. */
export function useLoadPlaces(): Places {
  const { session } = useAuth();
  const token = session?.access_token;
  const userId = session?.user.id;
  const { pathname } = useLocation();
  const [found, setFound] = useState<{ userId: string; places: Place[] } | null>(null);
  // Looked up again after moving around, so a place just set up appears.
  const section = pathname.split('/')[1] ?? '';
  // And after any save, so a new team or venue gets its own menu straight away.
  const [saves, setSaves] = useState(0);
  useDataChanged(() => setSaves((n) => n + 1));

  useEffect(() => {
    if (!token || !userId) return;
    let gone = false;
    const lists = [teams(userId), orgs(token), leagues(token), competitions(userId), venues(token), children(token)];
    void Promise.all(lists.map((list) => list.catch(() => null))).then((all) => {
      if (gone) return;
      setFound((before) => {
        // A list that failed this time keeps what it had, so a dropped connection does not take menus away.
        const old = before?.userId === userId ? before.places : [];
        const kinds: PlaceType[][] = [['team'], ['org'], ['league'], ['competition', 'event'], ['venue'], ['child']];
        return { userId, places: all.flatMap((list, i) => list ?? old.filter((p) => kinds[i]!.includes(p.type))) };
      });
    });
    return () => {
      gone = true;
    };
  }, [token, userId, section, saves]);

  const places = found && found.userId === userId ? found.places : [];
  const here = places.find((p) => hasMenu(p) && (pathname === p.base || pathname.startsWith(`${p.base}/`))) ?? null;
  return { places, here, loaded: found !== null && found.userId === userId };
}
