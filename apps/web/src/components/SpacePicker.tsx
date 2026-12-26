import { useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { fetchPublicVenue } from '../lib/venuePublic';
import type { PublicVenueView } from '../lib/venuePublic';
import { EmptyState, ErrorNote, Skeleton } from './ui';
import VenueBooker from './venue/VenueBooker';
import type { BookingFixed } from './venue/BookingSheet';

// The venue page's calendar and slots, for booking from somewhere else (a fixture, a game).

export default function SpacePicker({ venueId, fixed, onBooked }: { venueId: string; fixed?: BookingFixed; onBooked?: () => void }) {
  const [view, setView] = useState<PublicVenueView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchPublicVenue(venueId)
      .then(setView)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load the spaces.'));
  }, [venueId]);

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!view) return <Skeleton className="h-40" />;
  if (view.spaces.length === 0) {
    return <EmptyState icon={<CalendarClock size={22} />} title="Online booking is not set up yet" body="This venue has not listed its pitches or courts on Chabuka. Contact them directly for now." />;
  }
  return <VenueBooker view={view} fixed={fixed} narrow onBooked={onBooked} />;
}
