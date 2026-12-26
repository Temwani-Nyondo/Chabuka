import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { guestBookingSchema, venueInstant, venueTime, venueYmd, zoneOr } from '@chabuka/shared';
import { ActionError } from './actions.js';
import { sendGuestMail, type SendGuestMail } from './guestEmail.js';
import { cancelSpaceBooking, getAvailability, listSpaces, loadVenueRow, myBookings, requestSpace } from './venueBooking.js';

// Booking without signing up. The guest's email is the only proof of who they are, so nothing reaches the venue until
// they tap the link we send there. After that it is an ordinary booking under a passwordless account for that email:
// the venue's approval, WaitApp's payment, tickets and cancelling work as they do for anyone.

export interface GuestDeps {
  fetch?: typeof fetch;
  now?: Date;
  mail?: SendGuestMail;
  createUser?: (email: string) => Promise<string>;
}

const HOLD_MINUTES = 30;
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
  status: 'pending' | 'sending' | 'sent';
  user_id: string | null;
  result: { groupId: string | null; ids: string[]; failed: string[] } | null;
  expires_at: string;
}

const longDay = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

async function load(svc: SupabaseClient, token: string): Promise<Row> {
  const { data } = await svc.from('guest_bookings').select('*').eq('id', idFrom(token)).maybeSingle();
  if (!data) throw new ActionError(404, 'That booking link is not valid.');
  return data as Row;
}

/** Step one: hold the details and email the link. The venue hears nothing yet. */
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

  // Say now if the time cannot be had, not after they have gone to their email.
  const av = await getAvailability(svc, venue.id, input.spaceId, input.date, deps);
  if (input.weeks === 1 && !av.slots.some((s) => s.start === input.startTime && (!av.typed || s.sessionId === input.sessionId))) {
    throw new ActionError(409, 'That time is no longer free. Choose another.');
  }
  const space = (await listSpaces(svc, venue.id, deps)).spaces.find((s) => s.id === input.spaceId);

  const id = crypto.randomUUID();
  const { error } = await svc.from('guest_bookings').insert({
    id,
    email,
    name,
    phone,
    venue_id: venue.id,
    input,
    ip_hash: ipHash,
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + HOLD_MINUTES * 60_000).toISOString(),
  });
  if (error) throw new ActionError(500, 'Could not save your booking.');
  const sent = await (deps.mail ?? sendGuestMail)({
    to: email,
    subject: `Confirm your booking at ${venue.name}`,
    heading: 'One tap to send your booking',
    paragraphs: [`Hello ${name}. Tap the button below to send this to ${venue.name}. The venue has not seen it yet.`],
    details: [
      ['Venue', venue.name],
      ['Space', space?.name ?? 'Space'],
      ['When', `${longDay(input.date)}, ${input.startTime}`],
      ...(input.weeks > 1 ? ([['Every week', `${input.weeks} weeks`]] as [string, string][]) : []),
    ],
    button: { label: 'Send my booking', url: guestLink(id) },
    note: `The link works for ${HOLD_MINUTES} minutes. The time is not held until you tap it. If this was not you, ignore this email.`,
  });
  if (!sent) throw new ActionError(503, 'We could not email you just now. Try again, or sign in to book.');
  return { state: 'check_email', email };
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
        if (error || !data.user) throw new ActionError(500, 'Could not save your booking.');
        return data.user.id;
      });
    userId = await make(email);
  }
  const { data: profile } = await svc.from('profiles').select('id').eq('id', userId).maybeSingle();
  // An existing person keeps their own name.
  if (!profile) {
    const { error } = await svc.from('profiles').insert({ id: userId, name });
    if (error) throw new ActionError(500, 'Could not save your booking.');
  }
  return userId;
}

/** Step two, a button on the page the email opens (never the link itself: mail scanners follow links). */
export async function sendGuestBooking(svc: SupabaseClient, token: string, deps: GuestDeps = {}) {
  const row = await load(svc, token);
  const now = deps.now ?? new Date();
  if (row.status === 'sent') return guestView(svc, token, deps);
  if (new Date(row.expires_at) <= now) throw new ActionError(410, 'That link has run out. Choose your time again.');
  // Two taps send it once.
  const { data: claimed } = await svc.from('guest_bookings').update({ status: 'sending' }).eq('id', row.id).eq('status', 'pending').select('id');
  if (!(claimed ?? []).length) throw new ActionError(409, 'Your booking is already being sent. Refresh in a moment.');
  try {
    const userId = await accountFor(svc, row.email, row.name, deps);
    const sent = (await requestSpace(svc, userId, { ...row.input, purpose: 'private', name: row.name, phone: row.phone, skipTaken: true }, deps)) as {
      groupId?: string | null;
      made?: { id: string }[];
      failed?: string[];
    };
    const result = { groupId: sent.groupId ?? null, ids: (sent.made ?? []).map((m) => m.id), failed: sent.failed ?? [] };
    await svc.from('guest_bookings').update({ status: 'sent', user_id: userId, result }).eq('id', row.id);
  } catch (err) {
    await svc.from('guest_bookings').update({ status: 'pending' }).eq('id', row.id);
    throw err;
  }
  const view = await guestView(svc, token, deps);
  const pay = view.bookings.find((b) => b.checkoutUrl);
  // The link to keep: this email is how they find the booking again.
  await (deps.mail ?? sendGuestMail)({
    to: row.email,
    subject: `Your booking request at ${view.venueName}`,
    heading: pay ? 'Held for you. Pay to keep it' : 'Sent to the venue',
    paragraphs: [pay ? 'Pay on WaitApp to keep your time.' : `${view.venueName} will answer. We will email you when they do.`],
    details: [['Venue', view.venueName], ['Space', view.spaceName], ['When', `${longDay(view.date)}, ${view.startTime}`]],
    button: pay ? { label: 'Pay now', url: pay.checkoutUrl! } : { label: 'View my booking', url: guestLink(row.id) },
    note: `Your booking page: ${guestLink(row.id)}`,
  });
  return view;
}

export async function guestView(svc: SupabaseClient, token: string, deps: GuestDeps = {}) {
  const row = await load(svc, token);
  const venue = await loadVenueRow(svc, row.venue_id);
  const space = (await listSpaces(svc, venue.id, deps).catch(() => null))?.spaces.find((s) => s.id === row.input.spaceId);
  const ids = new Set(row.result?.ids ?? []);
  const bookings = row.user_id ? (await myBookings(svc, row.user_id)).filter((b) => ids.has(b.id)).sort((a, b) => a.startsAt.localeCompare(b.startsAt)) : [];
  const status = row.status === 'sent' ? ('sent' as const) : new Date(row.expires_at) <= (deps.now ?? new Date()) ? ('expired' as const) : ('pending' as const);
  return {
    status,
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

/** What the venue does next reaches a guest by email: they have no app to notify. */
const EMAILED = new Set(['booking_answered', 'space_booking_accepted', 'space_booking_paid', 'space_booking_declined', 'space_booking_cancelled', 'booking_cancelled_by_venue', 'booking_moved']);

export async function emailGuests(
  svc: SupabaseClient,
  rows: { user_id: string; type: string; payload: Record<string, unknown> }[],
  text: (type: string, payload: Record<string, unknown>) => { title: string; body: string },
  deps: GuestDeps = {},
): Promise<void> {
  for (const n of rows) {
    const venueId = String(n.payload['venueId'] ?? '');
    if (!EMAILED.has(n.type) || !venueId) continue;
    const { data } = await svc.from('guest_bookings').select('*').eq('user_id', n.user_id).eq('venue_id', venueId).eq('status', 'sent').order('created_at', { ascending: false }).limit(1);
    const row = ((data ?? []) as Row[])[0];
    if (!row) continue;
    const view = await guestView(svc, guestToken(row.id), deps);
    const said = text(n.type, n.payload);
    const pay = view.bookings.find((b) => b.checkoutUrl);
    const startsAt = String(n.payload['startsAt'] ?? '') || view.bookings[0]?.startsAt;
    await (deps.mail ?? sendGuestMail)({
      to: row.email,
      subject: `${said.title}: ${view.venueName}`,
      heading: said.title,
      paragraphs: said.body ? [said.body] : [],
      details: [
        ['Venue', view.venueName],
        ['Space', view.spaceName],
        ...(startsAt ? ([['When', `${longDay(venueYmd(startsAt, view.timeZone))}, ${venueTime(startsAt, view.timeZone)}`]] as [string, string][]) : [['When', `${longDay(view.date)}, ${venueTime(venueInstant(view.date, view.startTime, view.timeZone), view.timeZone)}`] as [string, string]]),
      ],
      button: pay ? { label: 'Pay now', url: pay.checkoutUrl! } : { label: 'View my booking', url: guestLink(row.id) },
      codes: view.bookings.filter((b) => b.status === 'confirmed' && !b.checkoutUrl && b.code).map((b) => b.code!),
      note: `Your booking page: ${guestLink(row.id)}`,
    });
  }
}
