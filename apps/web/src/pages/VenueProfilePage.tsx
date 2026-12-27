import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CalendarClock, Navigation, Phone, Settings2, Share2, Users } from 'lucide-react';
import { formatMoney, venueTime, venueYmd } from '@chabuka/shared';
import VenueHero from '../components/venue/VenueHero';
import OpenHours from '../components/venue/OpenHours';
import VenueBooker from '../components/venue/VenueBooker';
import { FollowButton } from '../components/Social';
import { useAuth } from '../auth/AuthContext';
import { claimVenueAction, requestBookingAction, runAction } from '../lib/api';
import { fetchSlotLoad, fetchVenueById, fetchVenueSlots } from '../lib/venues';
import type { VenueSlot } from '../lib/venues';
import { fetchMyBookingsAll, fetchMyVenues, groupMyBookings, longDay } from '../lib/venueBooking';
import type { BookingGroup, MyBooking } from '../lib/venueBooking';
import { fetchPublicVenue } from '../lib/venuePublic';
import type { PublicVenueView } from '../lib/venuePublic';
import { stashPendingNext } from '../lib/pendingInvite';
import { Badge, Button, ButtonLink, Card, EmptyState, ErrorNote, ListRow, LogoMark, Section, Sheet, Skeleton } from '../components/ui';
import { fieldCls } from '../components/CompetitionForms';

const when = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

const STATUS: Record<string, string> = { requested: 'Waiting for the venue', confirmed: 'Booked', declined: 'Declined', cancelled: 'Cancelled' };

// A venue: its picture, when it is open, its spaces, the calendar and every time slot. Anyone can open it (a venue can
// share the link); booking needs a name and email, not an account. It works the same whether the venue runs on Chabuka alone or is linked to
// WaitApp, which then takes payment.
export default function VenueProfilePage() {
  const { venueId = '' } = useParams();
  const { session, user } = useAuth();
  const token = session?.access_token;
  const [view, setView] = useState<PublicVenueView | null>(null);
  const [review, setReview] = useState<{ status: string; note: string | null; waitapp: boolean } | null>(null);
  const [legacy, setLegacy] = useState<VenueSlot[]>([]);
  const [load, setLoad] = useState<Map<string, number>>(new Map());
  const [mine, setMine] = useState<MyBooking[]>([]);
  const [manager, setManager] = useState(false);
  const [claimText, setClaimText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState<BookingGroup | null>(null);

  const reload = useCallback(async () => {
    if (!venueId) return;
    let failed: Error | null = null;
    const shown = await fetchPublicVenue(venueId).catch((e: Error) => {
      failed = e;
      return null;
    });
    if (!user || !token) {
      if (failed) throw failed;
      setView(shown);
      return;
    }
    const [v, slots, l, bookings, managed] = await Promise.all([
      fetchVenueById(venueId).catch(() => null),
      fetchVenueSlots(venueId).catch(() => [] as VenueSlot[]),
      fetchSlotLoad(venueId).catch(() => new Map<string, number>()),
      fetchMyBookingsAll(token).catch(() => [] as MyBooking[]),
      fetchMyVenues(token).catch(() => []),
    ]);
    if (shown) setView(shown);
    else if (v) {
      // Not approved yet: only its own people can see it, and nobody can book.
      setView({
        venue: { id: v.id, name: v.name, area: v.area ?? null, lat: v.lat ?? null, lng: v.lng ?? null, sports: v.sports, facilityTypes: v.facility_types, priceNote: v.price_note ?? null, contact: v.contact ?? null, photos: v.photos ?? [], claimed: !!v.owner_id },
        linked: !!v.waitapp_restaurant_id,
        hours: {},
        closures: [],
        spaces: [],
        games: [],
      });
    } else throw failed ?? new Error('Venue not found.');
    setReview(v ? { status: v.status ?? 'approved', note: v.review_note ?? null, waitapp: !!v.waitapp_restaurant_id } : null);
    // Slots published before spaces existed keep working until their date passes.
    setLegacy(slots.filter((s) => new Date(s.starts_at) > new Date()));
    setLoad(l);
    setMine(bookings.filter((b) => b.venueId === venueId));
    setManager(managed.some((m) => m.id === venueId));
  }, [venueId, user, token]);

  useEffect(() => {
    reload().catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load this venue.'));
  }, [reload]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await fn();
      setNotice(ok);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const share = async () => {
    const url = `${window.location.origin}/venues/${venueId}`;
    try {
      if (navigator.share) await navigator.share({ title: view?.venue.name, url });
      else {
        await navigator.clipboard.writeText(url);
        setNotice('Link copied.');
      }
    } catch {
      // Closed the share sheet.
    }
  };

  const cancel = (g: BookingGroup, cancelGame: boolean) => {
    const b = g.first;
    setCancelling(null);
    if (!token) return;
    void act(
      () => runAction('cancel_space_booking', { ...(b.groupId ? { groupId: b.groupId } : { bookingId: b.id }), ...(cancelGame ? { cancelGame: true } : {}) }, token),
      g.items.length > 1 ? 'Bookings cancelled.' : 'Booking cancelled.',
    );
  };

  const signInTo = `/venues/${venueId}`;
  const shell = (children: React.ReactNode) => (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 pb-24 pt-4">
      {!user ? (
        <div className="flex items-center justify-between">
          <Link to="/" className="inline-flex items-center gap-2 text-[17px] font-extrabold text-ink no-underline">
            <LogoMark size={26} />
            Chabuka
          </Link>
          <Link to="/login" state={{ from: signInTo }} onClick={() => stashPendingNext(signInTo)} className="rounded-full border border-line px-4 py-1.5 text-[14px] font-bold text-ink no-underline">
            Sign in
          </Link>
        </div>
      ) : null}
      {children}
    </div>
  );

  if (!view) return shell(error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-64" />);

  const venue = view.venue;
  const directions = venue.lat != null && venue.lng != null ? `https://www.google.com/maps/dir/?api=1&destination=${venue.lat},${venue.lng}` : null;
  const phone = venue.contact?.match(/\+?[\d][\d\s-]{6,}/)?.[0]?.replace(/[\s-]/g, '') ?? null;
  const upcoming = mine.filter((b) => new Date(b.endsAt) > new Date() && (b.status === 'requested' || b.status === 'confirmed'));
  const approved = !review || review.status === 'approved';
  const hasHours = Object.keys(view.hours).length > 0;
  const day = (iso: string) => new Intl.DateTimeFormat([], { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso));
  const chip = 'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 py-2 text-[13px] font-bold text-ink no-underline';

  return shell(
    <>
      {review?.status === 'pending' ? <Badge tone="hl">Waiting for approval: only you can see this venue</Badge> : null}
      {review?.status === 'rejected' ? <ErrorNote>Not approved. {review.note ?? ''}</ErrorNote> : null}
      <VenueHero name={venue.name} area={venue.area} sports={venue.sports} photos={venue.photos} />

      <div className="flex flex-wrap items-center gap-2">
        {directions ? (
          <a className={chip} href={directions} target="_blank" rel="noreferrer"><Navigation size={15} />Directions</a>
        ) : null}
        {phone ? (
          <a className={chip} href={`tel:${phone}`}><Phone size={15} />Call</a>
        ) : null}
        <button type="button" className={chip} onClick={() => void share()}><Share2 size={15} />Share</button>
        {manager ? (
          <ButtonLink to={`/venues/${venue.id}/manage`} size="sm" icon={<Settings2 size={16} />}>Manage</ButtonLink>
        ) : user ? (
          <FollowButton subjectType="venue" subjectId={venue.id} />
        ) : null}
      </div>

      {hasHours ? <OpenHours hours={view.hours} closures={view.closures} zone={view.venue.timeZone} /> : null}
      {notice ? <p className="m-0 rounded-xl bg-brand-soft px-3 py-2 text-[14px] font-semibold text-brand-text">{notice}</p> : null}
      {error ? <ErrorNote>{error}</ErrorNote> : null}

      {!approved ? null : view.spaces.length > 0 ? (
        <VenueBooker view={view} onBooked={() => void reload()} />
      ) : (
        <Card className="p-2">
          <EmptyState icon={<CalendarClock size={22} />} title="Not taking bookings on Chabuka yet" body="Contact the venue directly for now. Follow it to hear when that changes." />
        </Card>
      )}

      {upcoming.length > 0 ? (
        <Section title="Your bookings here" count={groupMyBookings(upcoming).length}>
          <Card>
            {groupMyBookings(upcoming).map((g) => {
              const b = g.first;
              const series = g.items.length > 1;
              return (
                <ListRow
                  key={g.key}
                  title={series ? `${g.items.length} weekly slots · ${b.spaceName}` : `${when.format(new Date(b.startsAt))} · ${b.spaceName}`}
                  sub={[
                    series ? `${day(b.startsAt)} to ${day(g.items[g.items.length - 1]!.startsAt)}` : null,
                    STATUS[b.status] ?? b.status,
                    g.due > 0 ? `${formatMoney(g.due, g.currency)} due now${series ? ` for ${g.payable.length}` : ''}` : series ? null : b.payLine,
                    !series && b.code ? `code ${b.code}` : null,
                  ].filter(Boolean).join(' · ')}
                  trailing={
                    g.payable.length > 0 ? (
                      <ButtonLink href={g.payable[0]!.checkoutUrl!} size="sm" variant="primary">{g.due > 0 ? `Pay ${formatMoney(g.due, g.currency)}` : 'Pay'}</ButtonLink>
                    ) : (
                      <Button size="sm" variant="ghost" disabled={busy || !token} onClick={() => setCancelling(g)}>
                        {series ? 'Cancel all' : 'Cancel'}
                      </Button>
                    )
                  }
                />
              );
            })}
          </Card>
        </Section>
      ) : null}

      {view.games.length > 0 ? (
        <Section title="Open to join here" count={view.games.length}>
          <Card>
            {view.games.slice(0, 8).map((g) => (
              <ListRow
                key={g.id}
                to={`/games/${g.id}`}
                leading={<Users size={18} />}
                title={g.title}
                sub={`${longDay(venueYmd(g.startsAt, venue.timeZone))}, ${venueTime(g.startsAt, venue.timeZone)}`}
                trailing={<Badge tone={g.placesLeft === 0 ? 'muted' : 'brand'}>{g.placesLeft == null ? 'Open' : g.placesLeft > 0 ? `${g.placesLeft} left` : 'Full'}</Badge>}
              />
            ))}
          </Card>
        </Section>
      ) : null}

      {legacy.length > 0 && !review?.waitapp ? (
        <Section title="Other listed times">
          <Card>
            {legacy.map((slot) => {
              const full = (load.get(slot.id) ?? 0) >= slot.capacity;
              const paid = slot.price != null && slot.price > 0;
              return (
                <ListRow
                  key={slot.id}
                  title={when.format(new Date(slot.starts_at))}
                  sub={paid ? `${formatMoney(slot.price, slot.currency)}, pay at the venue` : 'Free'}
                  trailing={
                    full ? (
                      <Badge tone="muted">Full</Badge>
                    ) : paid ? null : (
                      <Button size="sm" disabled={busy || !token} onClick={() => token && void act(() => requestBookingAction({ venueId: venue.id, slotId: slot.id }, token), 'Requested. The venue will confirm.')}>
                        Request
                      </Button>
                    )
                  }
                />
              );
            })}
          </Card>
        </Section>
      ) : null}

      {venue.priceNote || venue.contact || venue.facilityTypes.length > 0 ? (
        <Section title="About this venue">
          <Card className="flex flex-col gap-2 p-4 text-[14px]">
            {venue.priceNote ? <span>{venue.priceNote}</span> : null}
            {venue.contact ? <span className="inline-flex items-center gap-2"><Phone size={16} className="text-muted" />{venue.contact}</span> : null}
            {venue.facilityTypes.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {venue.facilityTypes.map((f) => (
                  <Badge key={f}>{f}</Badge>
                ))}
              </div>
            ) : null}
          </Card>
        </Section>
      ) : null}

      {user && !venue.claimed && approved ? (
        <Section title="Is this your venue?">
          <Card className="flex flex-col gap-2.5 p-4">
            <p className="m-0 text-[14px] text-muted">Nobody manages this listing yet. Tell us how you are connected to it and an admin will review your claim.</p>
            <input className={fieldCls} value={claimText} maxLength={500} onChange={(e) => setClaimText(e.target.value)} placeholder="I am the manager. You can reach me on 097..." aria-label="How you are connected" />
            <Button
              disabled={busy || !token || claimText.trim().length < 5}
              onClick={() => token && void act(() => claimVenueAction(venue.id, claimText.trim(), token), 'Claim sent. An admin will review it.').then(() => setClaimText(''))}
            >
              Claim this venue
            </Button>
          </Card>
        </Section>
      ) : null}

      {cancelling ? (
        <Sheet open onClose={() => setCancelling(null)} title={cancelling.items.length > 1 ? 'Cancel these bookings?' : 'Cancel this booking?'}>
          <div className="flex flex-col gap-2.5">
            <p className="m-0 text-[14px]">{cancelling.first.spaceName}, {when.format(new Date(cancelling.first.startsAt))}</p>
            {cancelling.items.some((i) => i.matchId) ? (
              <>
                <p className="m-0 text-[13px] text-muted">There is a game on this booking. You can call it off too, or keep it and find another venue.</p>
                <Button variant="primary" block onClick={() => cancel(cancelling, true)}>Cancel booking and game</Button>
                <Button block onClick={() => cancel(cancelling, false)}>Cancel booking, keep the game</Button>
              </>
            ) : (
              <Button variant="primary" block onClick={() => cancel(cancelling, false)}>Yes, cancel</Button>
            )}
            <Button variant="ghost" block onClick={() => setCancelling(null)}>Keep it</Button>
          </div>
        </Sheet>
      ) : null}
    </>,
  );
}
