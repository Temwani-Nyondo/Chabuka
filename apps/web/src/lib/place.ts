// Where the signed-in person is: their country and clock, set from their profile (see AuthContext) and guessed from the
// device before that. Records that belong to a place (a game, a venue, a race) carry their own zone, which wins.
import { countryForZone, countryOf, dayIn, isTimeZone } from '@chabuka/shared';
import type { Country } from '@chabuka/shared';

const deviceZone = (): string | null => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return null;
  }
};

let chosen: { country?: string | null; zone?: string | null } = {};

export function setMyPlace(country?: string | null, zone?: string | null): void {
  chosen = { country, zone };
}

export const guessCountry = (): string => countryForZone(deviceZone());

export function myCountry(): Country {
  return countryOf(chosen.country || guessCountry());
}

export function myZone(): string {
  const zone = chosen.zone || (chosen.country ? myCountry().zones[0] : deviceZone());
  return zone && isTimeZone(zone) ? zone : (myCountry().zones[0] ?? 'Africa/Lusaka');
}

export const myCurrency = (): string => myCountry().currency;

/** Today's date where they are, as YYYY-MM-DD. */
export const myToday = (): string => dayIn(new Date(), myZone());
