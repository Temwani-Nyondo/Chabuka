import type { ClosureLike, DayLoad, DaySlot, WeeklyHours } from '@chabuka/shared';
import { API_BASE } from './api';
import type { SpaceView } from './venueBooking';

// A venue as anyone may see it, signed in or not.

export interface PublicGame {
  id: string;
  title: string;
  sport: string | null;
  startsAt: string;
  capacity: number | null;
  placesLeft: number | null;
  level: string | null;
}

export interface PublicSlot extends DaySlot {
  mine?: boolean;
  game?: PublicGame;
  maxHours?: number;
}

export interface PublicDay {
  date: string;
  closed: boolean;
  load: DayLoad;
  slots: PublicSlot[];
}

export interface PublicVenueView {
  venue: {
    id: string;
    name: string;
    area: string | null;
    lat: number | null;
    lng: number | null;
    sports: string[];
    facilityTypes: string[];
    priceNote: string | null;
    contact: string | null;
    photos: string[];
    claimed: boolean;
    timeZone?: string;
    countryCode?: string;
  };
  linked: boolean;
  hours: WeeklyHours;
  closures: (ClosureLike & { id: string; reason: string | null })[];
  spaces: Omit<SpaceView, 'waitapp_type_id'>[];
  games: PublicGame[];
}

export type PublicSpace = PublicVenueView['spaces'][number];

async function get<T>(path: string, token: string | undefined, fallback: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, token ? { headers: { authorization: `Bearer ${token}` } } : undefined);
  } catch {
    throw new Error('Could not reach the Chabuka server.');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? fallback);
  return data;
}

export const fetchPublicVenue = (venueId: string) => get<PublicVenueView>(`/api/public/venues/${encodeURIComponent(venueId)}`, undefined, 'Could not load this venue.');

export const fetchPublicCalendar = (venueId: string, spaceId: string, from: string, days: number, token?: string) =>
  get<{ spaceId: string; today: string; days: PublicDay[] }>(
    `/api/public/venues/${encodeURIComponent(venueId)}/calendar?spaceId=${encodeURIComponent(spaceId)}&from=${from}&days=${days}`,
    token,
    'Could not load the times.',
  );

// --- Booking without an account ------------------------------------------------------

export interface GuestBookingView {
  status: 'pending' | 'sent' | 'expired';
  venueId: string;
  venueName: string;
  spaceName: string;
  timeZone?: string;
  date: string;
  startTime: string;
  name: string;
  failed: string[];
  bookings: { id: string; startsAt: string; endsAt: string; status: string; code: string | null; payLine: string | null; checkoutUrl: string | null }[];
}

async function post<T>(path: string, body: unknown, fallback: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  } catch {
    throw new Error('Could not reach the Chabuka server.');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? fallback);
  return data;
}

export const startGuestBooking = (body: unknown) => post<{ state: 'check_email'; email: string }>('/api/public/guest-bookings', body, 'Could not send your booking.');
export const fetchGuestBooking = (token: string) => get<GuestBookingView>(`/api/public/guest-bookings/${encodeURIComponent(token)}`, undefined, 'Could not load your booking.');
export const sendGuestBooking = (token: string) => post<GuestBookingView>(`/api/public/guest-bookings/${encodeURIComponent(token)}/send`, {}, 'Could not send your booking.');
export const cancelGuestBooking = (token: string) => post<GuestBookingView>(`/api/public/guest-bookings/${encodeURIComponent(token)}/cancel`, {}, 'Could not cancel the booking.');
