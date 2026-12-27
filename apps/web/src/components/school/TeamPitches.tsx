import { useState } from 'react';
import type { TeamPitchesView } from '../../lib/school';
import { longDay } from '../../lib/venueBooking';
import { useSchool } from '../org/useSchool';
import { Button, Card, ErrorNote, ListRow } from '../ui';
import BookPitch from './BookPitch';

/** On a school team's page, for those who run it: the school's pitches, free to book. */
export default function TeamPitches({ token, teamId }: { token: string; teamId: string }) {
  const { data, error, busy, save } = useSchool<TeamPitchesView>(token, `/api/teams/${teamId}/pitches`);
  const [booking, setBooking] = useState(false);
  if (!data?.spaces.length) return null;
  return (
    <Card className="flex flex-col gap-1 p-1">
      {data.bookings.map((b) => (
        <ListRow
          key={b.id}
          title={`${b.space} · ${longDay(b.date)}`}
          sub={`${b.from} to ${b.to}`}
          trailing={<Button size="sm" variant="ghost" disabled={busy} onClick={() => window.confirm('Cancel this booking?') && void save('/api/spaces/cancel', { requestId: b.id })}>Cancel</Button>}
        />
      ))}
      <div className="p-3">
        <ErrorNote>{error}</ErrorNote>
        {booking ? (
          <BookPitch spaces={data.spaces} teamId={teamId} busy={busy} onCancel={() => setBooking(false)} onBook={(body) => void save('/api/spaces/book', body).then((ok) => ok && setBooking(false))} />
        ) : (
          <Button size="sm" onClick={() => setBooking(true)}>Book a school pitch</Button>
        )}
      </div>
    </Card>
  );
}
