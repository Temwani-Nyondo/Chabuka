import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { guestBookingSchema, venueTime, venueYmd, zoneOr } from '@chabuka/shared';
import { ActionError } from './actions.js';
import { sendGuestMail, type SendGuestMail } from './guestEmail.js';
import { cancelSpaceBooking, listSpaces, loadVenueRow, myBookings, requestSpace } from './venueBooking.js';

// Booking without signing up. The request reaches the venue as soon as it is placed, as an ordinary booking under a
// passwordless account for the guest's email: the venue's approval, WaitApp's payment, tickets and cancelling work as
// they do for anyone. The emailed link leads back to it.

export interface GuestDeps {
  fetch?: typeof fetch;
  now?: Date;
  mail?: SendGuestMail;
  createUser?: (email: string) => Promise<string>;
}

const PER_EMAIL_PER_HOUR = 5;
const PER_ADDRESS_PER_HOUR = 20;

const site = () => (process.env['APP_URL'] ?? 'https://chabuka.waitapp.online').replace(/\/$/, '');
const secret = () => process.env['SUPABASE_SERVICE_ROLE_KEY'] ?? 'local';
const sign = (id: string) => crypto.createHmac('sha256', secret()).update(`guest:${id}`).digest('base64url').slice(0, 32);
export const guestToken = (id: string) => `${id}.${sign(id)}`;
export const guestLink = (id: string) => `${site()}/booking/${guestToken(id)}`;

function idFrom(token: string): string {
  const [id = '', mac = ''] = token.split('.');
  const want = Buffer.from(sign(id));
  const got = Buffer.from(mac);
  if (!/^[0-9a-f-]{36}$/i.test(id) || got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw new ActionError(404, 'That booking link is not valid.');
  return id;
}

interface Row {
  id: string;
  email: string;
  name: string;
  phone: string;
  venue_id: string;
  input: Record<string, unknown> & { spaceId: string; date: string; startTime: string };
  status: 'sending' | 'sent';
  user_id: string | null;
  result: { groupId: string | null; ids: string[]; failed: string[] } | null;
}

const longDay = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

async function load(svc: SupabaseClient, token: string): Promise<Row> {
  const { data } = await svc.from('guest_bookings').select('*').eq('id', idFrom(token)).maybeSingle();
  if (!data) throw new ActionError(404, 'That booking link is not valid.');
  return data as Row;
}

/** The venue gets it straight away. The email is the guest's way back to it: the answer, paying, cancelling. */
export async function startGuestBooking(svc: SupabaseClient, raw: unknown, address: string | null, deps: GuestDeps = {}) {
  const { email, name, phone, ageConfirmed: _age, ...input } = guestBookingSchema.parse(raw);
  const now = deps.now ?? new Date();
  const venue = await loadVenueRow(svc, input.venueId);
  if (venue.status !== 'approved') throw new ActionError(409, 'This venue is not open for bookings yet.');

  const since = new Date(now.getTime() - 3_600_000).toISOString();
  const ipHash = address ? crypto.createHmac('sha256', secret()).update(address).digest('hex') : null;
  const recent = async (column: 'email' | 'ip_hash', value: string) =>
    ((await svc.from('guest_bookings').select('id').eq(column, value).gt('created_at', since)).data ?? []).length;
  if ((await recent('email', email)) >= PER_EMAIL_PER_HOUR || (ipHash && (await recent('ip_hash', ipHash)) >= PER_ADDRESS_PER_HOUR)) {
    throw new ActionError(429, 'Too many booking requests. Try again in an hour.');
  }

  const id = crypto.randomUUID();
  const { error } = await svc.from('guest_bookings').insert({
    id,
    email,
    name,
    phone,
    venue_id: venue.id,
    input,
    status: 'sending',
    ip_hash: ipHash,
    created_at: now.toISOString(),
    expires_at: now.toISOString(),
  });
  if (error) throw new ActionError(500, 'Could not save your booking.');
  try {
    const userId = await accountFor(svc, email, name, deps);
    const sent = (await requestSpace(svc, userId, { ...input, purpose: 'private', name, phone, skipTaken: true }, deps)) as {
      groupId?: string | null;
      made?: { id: string }[];
      failed?: string[];
      taken?: string[];
    };
    const result = { groupId: sent.groupId ?? null, ids: (sent.made ?? []).map((m) => m.id), failed: [...(sent.taken ?? []), ...(sent.failed ?? [])].sort() };
    const save = () => svc.from('guest_bookings').update({ status: 'sent', user_id: userId, result }).eq('id', id);
    // The venue already has the booking: without this the guest's link could not show it.
    if ((await save()).error && (await save()).error) console.error('guest booking made but its link was not saved', id);
  } catch (err) {
    await svc.from('guest_bookings').delete().eq('id', id);
    throw err;
  }

  // The booking is made whether or not the email gets through: they are taken to it either way.
  const view = await guestView(svc, guestToken(id), deps);
  const pay = view.bookings.find((b) => b.checkoutUrl);
  const booked = view.bookings.length > 0 && view.bookings.every((b) => b.status === 'confirmed');
  await (deps.mail ?? sendGuestMail)({
    to: email,
    subject: `Your booking ${booked ? '' : 'request '}at ${view.venueName}`,
    heading: pay ? 'Held for you. Pay to keep it' : booked ? 'Booked' : 'Sent to the venue',
    paragraphs: [
      pay ? 'Pay on WaitApp to keep your time.' : booked ? 'It is yours.' : `${view.venueName} will answer. We will email you when they do.`,
      ...(view.failed.length ? [`Not free, so not booked: ${view.failed.map(longDay).join(', ')}.`] : []),
    ],
    details: [
      ['Venue', view.venueName],
      ['Space', view.spaceName],
      ['When', `${longDay(view.date)}, ${view.startTime}`],
      ...(input.weeks > 1 ? ([['Every week', view.failed.length ? `${input.weeks - view.failed.length} of ${input.weeks} weeks` : `${input.weeks} weeks`]] as [string, string][]) : []),
    ],
    button: pay ? { label: 'Pay now', url: pay.checkoutUrl! } : { label: 'View my booking', url: guestLink(id) },
    codes: view.bookings.filter((b) => b.status === 'confirmed' && !b.checkoutUrl && b.code).map((b) => b.code!),
    note: `Your booking page: ${guestLink(id)}. If you did not make this booking, you can cancel it there.`,
  }).catch(() => false);
  // An instant booking with a price goes straight on to payment, unless some weeks were refused and they need telling.
  return { state: 'sent' as const, token: guestToken(id), payUrl: view.failed.length ? null : (pay?.checkoutUrl ?? null) };
}

async function accountFor(svc: SupabaseClient, email: string, name: string, deps: GuestDeps): Promise<string> {
  const found = await svc.rpc('user_id_by_email', { p_email: email });
  if (found.error) throw new ActionError(500, 'Could not save your booking.');
  let userId = (found.data as string | null) ?? null;
  if (!userId) {
    const make =
      deps.createUser ??
      (async (address: string) => {
        const { data, error } = await svc.auth.admin.createUser({ email: address, email_confirm: true });
        if (!error && data.user) return data.user.id;
        // The same request sent twice at once: the other one has just made the account.
        const again = (await svc.rpc('user_id_by_email', { p_email: address })).data as string | null;
        if (!again) throw new ActionError(500, 'Could not save your booking.');
        return again;
      });
    userId = await make(email);
  }
  const { data: profile } = await svc.from('profiles').select('id').eq('id', userId).maybeSingle();
  // An existing person keeps their own name.
  if (!profile) {
    const { error } = await svc.from('profiles').insert({ id: userId, name });
    // 23505: the other of two identical requests got there first.
    if (error && (error as { code?: string }).code !== '23505') throw new ActionError(500, 'Could not save your booking.');
  }
  return userId;
}

export async function guestView(svc: SupabaseClient, token: string, deps: GuestDeps = {}) {
  const row = await load(svc, token);
  const venue = await loadVenueRow(svc, row.venue_id);
  const space = (await listSpaces(svc, venue.id, deps).catch(() => null))?.spaces.find((s) => s.id === row.input.spaceId);
  const ids = new Set(row.result?.ids ?? []);
  const bookings = row.user_id ? (await myBookings(svc, row.user_id)).filter((b) => ids.has(b.id)).sort((a, b) => a.startsAt.localeCompare(b.startsAt)) : [];
  return {
    status: row.status,
    venueId: venue.id,
    venueName: venue.name,
    timeZone: zoneOr(venue.time_zone),
    spaceName: space?.name ?? bookings[0]?.spaceName ?? 'Space',
    date: row.input.date,
    startTime: row.input.startTime,
    name: row.name,
    failed: row.result?.failed ?? [],
    bookings: bookings.map(({ id, startsAt, endsAt, status: s, code, payLine, checkoutUrl }) => ({ id, startsAt, endsAt, status: s, code, payLine, checkoutUrl })),
  };
}

export async function cancelGuestBooking(svc: SupabaseClient, token: string, deps: GuestDeps = {}) {
  const row = await load(svc, token);
  if (!row.user_id || !row.result) throw new ActionError(409, 'There is nothing to cancel.');
  const view = await guestView(svc, token, deps);
  const live = view.bookings.filter((b) => new Date(b.startsAt) > (deps.now ?? new Date()) && (b.status === 'requested' || b.status === 'confirmed'));
  if (!live.length) throw new ActionError(409, 'There is nothing left to cancel.');
  if (row.result.groupId) await cancelSpaceBooking(svc, row.user_id, { groupId: row.result.groupId }, deps);
  else await cancelSpaceBooking(svc, row.user_id, { bookingId: live[0]!.id }, deps);
  return guestView(svc, token, deps);
}

/** What the venue does next reaches the person who booked by email, signed in or not. A guest has nothing else. */
const EMAILED = new Set(['booking_answered', 'space_booking_accepted', 'space_booking_paid', 'space_booking_declined', 'space_booking_cancelled', 'booking_cancelled_by_venue', 'booking_moved']);

async function accountEmail(svc: SupabaseClient, userId: string): Promise<string | null> {
  const { data } = await svc.auth.admin.getUserById(userId);
  return data.user?.email ?? null;
}

export async function emailBookers(
  svc: SupabaseClient,
  rows: { user_id: string; type: string; payload: Record<string, unknown> }[],
  text: (type: string, payload: Record<string, unknown>) => { title: string; body: string },
  deps: GuestDeps = {},
): Promise<void> {
  for (const n of rows) {
    const venueId = String(n.payload['venueId'] ?? '');
    // A guardian's copy of a child's notice is not emailed.
    if (!EMAILED.has(n.type) || !venueId || n.payload['childId']) continue;
    // The booking this is about: not merely their latest one at the venue.
    const mine = (await myBookings(svc, n.user_id)).filter((b) => b.venueId === venueId);
    const at = Date.parse(String(n.payload['startsAt'] ?? ''));
    const booking = mine.find((b) => b.id === n.payload['bookingId']) ?? mine.find((b) => Date.parse(b.startsAt) === at);
    if (!booking) continue;
    const related = booking.groupId ? mine.filter((b) => b.groupId === booking.groupId).sort((a, b) => a.startsAt.localeCompare(b.startsAt)) : [booking];
    const { data } = await svc.from('guest_bookings').select('*').eq('user_id', n.user_id).eq('venue_id', venueId).eq('status', 'sent');
    const guest = ((data ?? []) as Row[]).find((r) => r.result?.ids.includes(booking.id));
    const to = guest?.email ?? (await accountEmail(svc, n.user_id));
    if (!to) continue;
    const zone = zoneOr((await loadVenueRow(svc, venueId)).time_zone);
    const link = guest ? guestLink(guest.id) : `${site()}/you`;
    const said = text(n.type, n.payload);
    const pay = related.find((b) => b.checkoutUrl);
    await (deps.mail ?? sendGuestMail)({
      to,
      subject: `${said.title}: ${booking.venueName}`,
      heading: said.title,
      paragraphs: said.body ? [said.body] : [],
      details: [
        ['Venue', booking.venueName],
        ['Space', booking.spaceName],
        ['When', `${longDay(venueYmd(booking.startsAt, zone))}, ${venueTime(booking.startsAt, zone)}`],
      ],
      button: pay ? { label: 'Pay now', url: pay.checkoutUrl! } : { label: 'View my booking', url: link },
      codes: related.filter((b) => b.status === 'confirmed' && !b.checkoutUrl && b.code).map((b) => b.code!),
      note: guest ? `Your booking page: ${link}` : `Your bookings are under You: ${link}`,
    });
  }
}
