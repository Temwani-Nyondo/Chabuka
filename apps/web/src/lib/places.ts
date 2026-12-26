import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { fetchMyOrgs } from './orgs';
import { fetchMyLeagues } from './leagues';
import { fetchMyVenues } from './venueBooking';
import { useDataChanged } from './dataChanged';

export interface Place { path: string; base: string; name: string; type: 'org' | 'league' | 'venue'; director?: boolean }

/** What this account runs: schools and clubs, leagues, venues. */
export function usePlaces(): { places: Place[]; here: Place | null } {
  const { session } = useAuth();
  const token = session?.access_token;
  const { pathname } = useLocation();
  const [places, setPlaces] = useState<Place[]>([]);
  // Looked up again after moving around, so a place just set up appears.
  const section = pathname.split('/')[1] ?? '';
  // And after any save, so a new league or venue gets its own menu straight away.
  const [saves, setSaves] = useState(0);
  useDataChanged(() => setSaves((n) => n + 1));

  useEffect(() => {
    if (!token) return;
    let gone = false;
    void Promise.all([
      fetchMyOrgs(token).then((r) => r.orgs.map((o): Place => ({ path: `/orgs/${o.id}`, base: `/orgs/${o.id}`, name: o.name, type: 'org', director: o.role === 'director' }))).catch(() => []),
      fetchMyLeagues(token).then((r) => r.leagues.map((l): Place => ({ path: `/leagues/${l.id}`, base: `/leagues/${l.id}`, name: l.name, type: 'league' }))).catch(() => []),
      fetchMyVenues(token).then((r) => r.map((v): Place => ({ path: `/venues/${v.id}/manage`, base: `/venues/${v.id}`, name: v.name, type: 'venue' }))).catch(() => []),
    ]).then((all) => {
      if (!gone) setPlaces(all.flat());
    });
    return () => {
      gone = true;
    };
  }, [token, section, saves]);

  const here = places.find((p) => pathname === p.base || pathname.startsWith(`${p.base}/`)) ?? null;
  return { places, here };
}
