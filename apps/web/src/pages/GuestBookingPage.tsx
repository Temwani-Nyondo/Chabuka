import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { venueTime, venueYmd } from '@chabuka/shared';
import { longDay } from '../lib/venueBooking';
import { cancelGuestBooking, fetchGuestBooking, sendGuestBooking } from '../lib/venuePublic';
import type { GuestBookingView } from '../lib/venuePublic';
import { Badge, Button, ButtonLink, Card, ErrorNote, LogoMark, Skeleton } from '../components/ui';

// A booking made without an account: the page its emails open. The first visit sends it to the venue (a button, not
// the link itself, so mail scanners that follow links send nothing). After that it shows where things stand, the
// ticket once confirmed, and a way to cancel.

const STATUS: Record<string, { label: string; tone: 'brand' | 'hl' | 'muted' }> = {
  requested: { label: 'Waiting for the venue', tone: 'hl' },
  confirmed: { label: 'Booked', tone: 'brand' },
  declined: { label: 'Declined', tone: 'muted' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
};

function Qr({ code }: { code: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    QRCode.toDataURL(code, { width: 440, margin: 1 }).then(setSrc).catch(() => setSrc(null));
  }, [code]);
  return (
    <div className="flex flex-col items-center gap-1">
      {src ? <img src={src} alt={`Ticket ${code}`} className="h-52 w-52 rounded-xl bg-white p-2" /> : null}
      <strong className="text-[18px] tracking-[0.15em]">{code}</strong>
    </div>
  );
}

export default function GuestBookingPage() {
  const { token = '' } = useParams();
  const [view, setView] = useState<GuestBookingView | null>(null);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (fn: () => Promise<GuestBookingView>) => {
    setBusy(true);
    setError(null);
    try {
      setView(await fn());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void run(() => fetchGuestBooking(token));
  }, [run, token]);

  const live = view?.bookings.filter((b) => new Date(b.startsAt) > new Date() && (b.status === 'requested' || b.status === 'confirmed')) ?? [];

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 px-4 pb-16 pt-4">
      <Link to="/" className="inline-flex items-center gap-2 text-[17px] font-extrabold text-ink no-underline">
        <LogoMark size={26} />
        Chabuka
      </Link>
      {!view ? (
        error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-48" />
      ) : (
        <>
          <Card className="flex flex-col gap-1 p-4">
            <p className="m-0 text-[20px] font-extrabold">{view.venueName}</p>
            <p className="m-0 text-[15px]">{view.spaceName}</p>
            <p className="m-0 text-[15px] font-semibold">{longDay(view.date)}, {view.startTime}</p>
            <p className="m-0 text-[13px] text-muted">{view.name}</p>
          </Card>

          {view.status === 'pending' ? (
            <>
              <p className="m-0 text-[14px]">The venue has not seen this yet. Send it when you are ready.</p>
              <Button variant="primary" size="lg" block disabled={busy} onClick={() => void run(() => sendGuestBooking(token))}>
                {busy ? 'Sending…' : 'Send my booking'}
              </Button>
            </>
          ) : view.status === 'expired' ? (
            <p className="m-0 text-[14px]">This link has run out and nothing was sent. Choose your time again.</p>
          ) : (
            view.bookings.map((b) => (
              <Card key={b.id} className="flex flex-col gap-3 p-4">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[14px] font-bold">{longDay(venueYmd(b.startsAt, view.timeZone))}, {venueTime(b.startsAt, view.timeZone)} to {venueTime(b.endsAt, view.timeZone)}</span>
                  <Badge tone={STATUS[b.status]?.tone ?? 'muted'}>{STATUS[b.status]?.label ?? b.status}</Badge>
                </div>
                {b.payLine ? <p className="m-0 text-[13px] text-muted">{b.payLine}</p> : null}
                {b.checkoutUrl ? <ButtonLink href={b.checkoutUrl} variant="primary">Pay now on WaitApp</ButtonLink> : null}
                {b.status === 'confirmed' && b.code && !b.checkoutUrl ? <Qr code={b.code} /> : null}
              </Card>
            ))
          )}

          {view.failed.length ? <ErrorNote>{`These weeks could not be booked: ${view.failed.map(longDay).join(', ')}.`}</ErrorNote> : null}
          {error ? <ErrorNote>{error}</ErrorNote> : null}

          {live.length ? (
            sure ? (
              <div className="flex gap-2">
                <Button variant="danger" block disabled={busy} onClick={() => { setSure(false); void run(() => cancelGuestBooking(token)); }}>
                  Yes, cancel{live.length > 1 ? ' all' : ''}
                </Button>
                <Button block onClick={() => setSure(false)}>Keep it</Button>
              </div>
            ) : (
              <Button variant="ghost" block disabled={busy} onClick={() => setSure(true)}>
                Cancel {live.length > 1 ? 'these bookings' : 'this booking'}
              </Button>
            )
          ) : null}
          <ButtonLink to={`/venues/${view.venueId}`} block>Back to the venue</ButtonLink>
        </>
      )}
    </div>
  );
}
