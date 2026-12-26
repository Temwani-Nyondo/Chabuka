import { useCallback, useEffect, useState } from 'react';
import { runAction } from '../lib/api';
import { useDataChanged } from '../lib/dataChanged';
import { fetchMyBookingsAll } from '../lib/venueBooking';
import type { MyBooking } from '../lib/venueBooking';
import { Button, Card, ErrorNote } from './ui';

const LIVE = ['requested', 'confirmed', 'pending', 'accepted'];

/** A cancelled game whose space is still booked. Never cancelled by itself: money may already have been paid for it. */
export default function LeftoverBooking({ token, matchId }: { token: string; matchId: string }) {
  const [list, setList] = useState<MyBooking[]>([]);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      fetchMyBookingsAll(token)
        .then((all) => setList(all.filter((b) => b.matchId === matchId && LIVE.includes(b.status) && new Date(b.startsAt) > new Date())))
        .catch(() => undefined),
    [token, matchId],
  );
  useEffect(() => void load(), [load]);
  useDataChanged(load);

  const cancel = async (b: MyBooking) => {
    setBusy(true);
    setError(null);
    try {
      await runAction('cancel_space_booking', { bookingId: b.id, reason: 'The game was cancelled' }, token);
      setList((l) => l.filter((x) => x.id !== b.id));
      setAsking(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not cancel that booking.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {list.map((b) => (
        <Card key={b.id} className="flex flex-col gap-2.5 p-3.5 text-[14px]">
          <span>
            <strong className="block">
              You still have {b.spaceName} at {b.venueName}
            </strong>
            <span className="text-muted">
              {new Date(b.startsAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              {b.payLine?.endsWith('paid') ? '. Already paid: ask the venue about a refund.' : ''}
            </span>
          </span>
          <ErrorNote>{error}</ErrorNote>
          {asking === b.id ? (
            <span className="flex flex-wrap gap-2">
              <Button variant="danger" size="sm" disabled={busy} onClick={() => void cancel(b)}>
                Yes, cancel the booking
              </Button>
              <Button size="sm" disabled={busy} onClick={() => setAsking(null)}>
                Keep it
              </Button>
            </span>
          ) : (
            <Button size="sm" className="self-start" onClick={() => setAsking(b.id)}>
              Cancel the booking too
            </Button>
          )}
        </Card>
      ))}
    </>
  );
}
