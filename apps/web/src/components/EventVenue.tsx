import { useCallback, useEffect, useState } from 'react';
import { API_BASE } from '../lib/api';
import { fetchSpaces } from '../lib/venueBooking';
import type { SpacesResult } from '../lib/venueBooking';
import { Badge, Button, Chip, ErrorNote, Section } from './ui';
import { fieldCls } from './CompetitionForms';
import { myZone } from '../lib/place';

// Organiser: book the venue's pitches or courts for every day of the event in one go. Each booking follows the venue's
// own rules (hours, closures, its approval, and WaitApp payment for a linked venue).

interface Booking { id: string; spaceId: string; startsAt: string; endsAt: string; status: string; checkoutUrl: string | null }
interface Result { spaceId: string; date: string; state: 'booked' | 'taken' | 'failed'; status?: string; checkoutUrl?: string | null; reason?: string }

async function call<T>(path: string, token: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? 'That did not work.');
  return data;
}

function daysBetween(start: string, end: string | null): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T12:00:00Z`);
  const last = new Date(`${(end && end >= start ? end : start)}T12:00:00Z`);
  while (d <= last && out.length < 5) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: myZone() });

export default function EventVenue({ token, competitionId, venueId, venueName, startsOn, endsOn }: { token: string; competitionId: string; venueId: string | null; venueName: string | null; startsOn: string; endsOn: string | null }) {
  const [spaces, setSpaces] = useState<SpacesResult | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [days, setDays] = useState<string[]>(() => daysBetween(startsOn, endsOn));
  const [startTime, setStartTime] = useState('08:00');
  const [hours, setHours] = useState('8');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [results, setResults] = useState<Result[] | null>(null);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadBookings = useCallback(async () => {
    try {
      setBookings((await call<{ bookings: Booking[] }>(`/api/competitions/${competitionId}/venue-bookings`, token)).bookings);
    } catch {
      setBookings([]);
    }
  }, [competitionId, token]);

  useEffect(() => {
    void loadBookings();
    if (venueId) fetchSpaces(token, venueId).then(setSpaces).catch((e: Error) => setError(e.message));
  }, [venueId, token, loadBookings]);

  if (!venueId) {
    return <p className="text-[14px] text-muted">Choose the venue first: Manage, then Edit details. Then book its pitches or courts here.</p>;
  }
  const spaceName = new Map((spaces?.spaces ?? []).map((s) => [s.id, s.name]));

  const book = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ results: Result[] }>('/api/competitions/venue/book', token, {
        competitionId,
        venueId,
        spaceIds: picked,
        dates: days,
        startTime,
        hours: Number(hours) || 1,
        ...(spaces?.linked ? { name: name.trim(), phone: phone.trim() } : {}),
      });
      setResults(r.results);
      await loadBookings();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not book.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      <Section title={venueName ?? 'Venue'}>
        <p className="mb-2 text-[14px] text-muted">Pick the spaces and the days. Each goes to the venue as a request{spaces?.linked ? ', paid on WaitApp once accepted' : ''}.</p>
        <div className="mb-3 flex flex-wrap gap-2">
          {(spaces?.spaces ?? []).map((s) => (
            <Chip key={s.id} on={picked.includes(s.id)} onClick={() => setPicked((l) => (l.includes(s.id) ? l.filter((x) => x !== s.id) : [...l, s.id].slice(0, 6)))}>{s.name}</Chip>
          ))}
        </div>
        <p className="mb-1 text-[13px] font-semibold">Days</p>
        <div className="mb-3 flex flex-wrap gap-2">
          {daysBetween(startsOn, endsOn).map((d) => (
            <Chip key={d} on={days.includes(d)} onClick={() => setDays((l) => (l.includes(d) ? l.filter((x) => x !== d) : [...l, d]))}>
              {new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}
            </Chip>
          ))}
        </div>
        <div className="mb-3 flex gap-2">
          <label className="flex flex-col text-[13px] font-semibold">From<input type="time" className={fieldCls} value={startTime} onChange={(e) => setStartTime(e.target.value)} /></label>
          <label className="flex flex-col text-[13px] font-semibold">Hours<input className={`${fieldCls} w-24`} inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value)} /></label>
        </div>
        {spaces?.linked ? (
          <div className="mb-3 flex flex-col gap-2">
            <input className={fieldCls} placeholder="Contact name for the venue" value={name} onChange={(e) => setName(e.target.value)} />
            <input className={fieldCls} placeholder="Contact phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
        ) : null}
        <Button variant="primary" disabled={busy || !picked.length || !days.length || (spaces?.linked && (name.trim().length < 2 || phone.trim().length < 6))} onClick={() => void book()}>
          Send {picked.length * days.length || ''} {picked.length * days.length === 1 ? 'request' : 'requests'}
        </Button>
      </Section>

      {results ? (
        <Section title="What happened">
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[14px]">
            {results.map((r, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2">
                <span>{spaceName.get(r.spaceId) ?? 'Space'} · {r.date}</span>
                <Badge tone={r.state === 'booked' ? 'brand' : 'muted'}>{r.state === 'booked' ? (r.status === 'accepted' ? 'Accepted' : 'Requested') : r.state === 'taken' ? 'Not free' : 'Not sent'}</Badge>
                {r.reason ? <span className="text-[13px] text-muted">{r.reason}</span> : null}
                {r.checkoutUrl ? <a href={r.checkoutUrl} target="_blank" rel="noreferrer" className="underline">Pay</a> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {bookings.length ? (
        <Section title="Booked for this event">
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[14px]">
            {bookings.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-2">
                <span>{spaceName.get(b.spaceId) ?? 'Space'} · {when(b.startsAt)}</span>
                <Badge tone={b.status === 'paid' || b.status === 'confirmed' || b.status === 'accepted' ? 'brand' : 'muted'}>{b.status}</Badge>
                {b.checkoutUrl && b.status === 'accepted' ? <a href={b.checkoutUrl} target="_blank" rel="noreferrer" className="underline">Pay</a> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}
