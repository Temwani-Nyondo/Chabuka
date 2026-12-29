import { useDataChanged } from '../lib/dataChanged';
import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Building, Link2, Plus, Trash2 } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import GooglePlacePicker from '../components/GooglePlacePicker';
import type { GooglePlacePick } from '../components/GooglePlacePicker';
import { createVenueAction, runAction } from '../lib/api';
import { fetchMyVenues } from '../lib/venueBooking';
import { findVenues } from '../lib/venues';
import { fetchSports } from '../lib/matches';
import SportChips from '../components/ui/SportChips';
import { sportLabel } from '../components/GameCard';
import type { MyVenue } from '../lib/venueBooking';
import { Badge, Button, Card, Chip, EmptyState, ErrorNote, ListRow, PageHeader, Sheet, Skeleton } from '../components/ui';
import { Field, fieldCls } from '../components/CompetitionForms';
import { slotLength } from '../components/venue/SlotTypesEditor';

import { DAY_LABELS } from '@chabuka/shared';
import type { DayKey } from '@chabuka/shared';

const DAYS: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const SLOT_MINUTES = [30, 45, 60, 90, 120, 180, 240];

/** A pitch, court or hall as it is first described: its name, how long one booking lasts and what that costs. */
interface NewSpace {
  name: string;
  minutes: number;
  price: string;
}
const newSpace = (): NewSpace => ({ name: '', minutes: 60, price: '' });

// My venues: every venue you own or help run. Each opens its manage screen (calendar, requests, today, setup, numbers).
export default function VenueDashboardPage() {
  const { session } = useAuth();
  const token = session?.access_token;
  const [venues, setVenues] = useState<MyVenue[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [params] = useSearchParams();
  const [adding, setAdding] = useState(() => params.get('create') === '1');

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setVenues(await fetchMyVenues(token));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your venues.');
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);
  useDataChanged(load);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pb-24 pt-4">
      <PageHeader
        title="My venues"
        sub="Run bookings for your pitches, courts and halls."
        actions={<Button size="sm" variant="primary" icon={<Plus size={16} />} onClick={() => setAdding(true)}>List a venue</Button>}
      />
      {notice ? <p className="m-0 rounded-xl bg-brand-soft px-3 py-2 text-[14px] font-semibold text-brand-text">{notice}</p> : null}
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {!venues ? (
        <Skeleton className="h-32" />
      ) : venues.length === 0 ? (
        <EmptyState
          icon={<Building size={22} />}
          title="No venues yet"
          body="List your venue, add its pitches or courts and opening hours, and players can book it. An admin approves new venues first."
          action={<Button variant="primary" onClick={() => setAdding(true)}>List a venue</Button>}
        />
      ) : (
        <Card>
          {venues.map((v) => (
            <ListRow
              key={v.id}
              to={`/venues/${v.id}/manage${v.waiting > 0 ? '?tab=requests' : ''}`}
              leading={
                v.photo ? (
                  <img src={v.photo} alt="" className="h-12 w-12 shrink-0 rounded-xl object-cover" />
                ) : (
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-muted"><Building size={20} /></span>
                )
              }
              title={v.name}
              sub={
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  {v.area ?? ''}
                  {v.role === 'manager' ? <Badge tone="muted">Manager</Badge> : null}
                  {v.linked ? <Badge tone="brand"><Link2 size={12} />WaitApp</Badge> : null}
                  {v.status !== 'approved' ? <Badge tone="hl">{v.status === 'pending' ? 'Waiting for approval' : 'Not approved'}</Badge> : null}
                </span>
              }
              trailing={v.waiting > 0 ? <Badge tone="live">{v.waiting} waiting</Badge> : null}
            />
          ))}
        </Card>
      )}
      {token ? (
        <AddVenueSheet
          open={adding}
          token={token}
          onClose={() => setAdding(false)}
          onDone={(msg) => {
            setAdding(false);
            setNotice(msg);
            void load();
          }}
          onError={setError}
        />
      ) : null}
    </div>
  );
}

function AddVenueSheet({ open, token, onClose, onDone, onError }: { open: boolean; token: string; onClose: () => void; onDone: (msg: string) => void; onError: (msg: string) => void }) {
  const [name, setName] = useState('');
  const [area, setArea] = useState('');
  const [lat, setLat] = useState<number | null>(null);
  const [lng, setLng] = useState<number | null>(null);
  const [placeId, setPlaceId] = useState<string | null>(null);
  const [sports, setSports] = useState<string[]>([]);
  const [sportList, setSportList] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    fetchSports().then(setSportList).catch(() => setSportList([]));
  }, []);
  const [facilities, setFacilities] = useState('');
  const [contact, setContact] = useState('');
  // Asked up front, with nothing filled in: a venue without hours would be offered at any time of day.
  const [opens, setOpens] = useState('');
  const [closes, setCloses] = useState('');
  const [days, setDays] = useState<DayKey[]>([...DAYS]);
  const [busy, setBusy] = useState(false);
  const [spaces, setSpaces] = useState<NewSpace[]>(() => [newSpace()]);
  const setSpace = (at: number, patch: Partial<NewSpace>) => setSpaces((cur) => cur.map((s, i) => (i === at ? { ...s, ...patch } : s)));
  // Every space named needs a price; 0 says it is free. An empty box would show players "Free".
  const badPrice = spaces.some((s) => !!s.name.trim() && !(s.price.trim() !== '' && Number(s.price) >= 0));

  // Already listed? Claim it, or get a manager link from whoever runs it, instead of making a second page.
  const me = useAuth().session?.user.id ?? '';
  const [found, setFound] = useState<Awaited<ReturnType<typeof findVenues>>>([]);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => void findVenues(name, me).then(setFound).catch(() => setFound([])), 300);
    return () => clearTimeout(t);
  }, [open, name, me]);

  // Midnight as a closing time means the end of the day.
  const badHours = !!opens && !!closes && closes !== '00:00' && closes <= opens;

  const onPlacePick = (pick: GooglePlacePick) => {
    if (pick.areaText) setArea(pick.areaText);
    setLat(typeof pick.lat === 'number' ? pick.lat : null);
    setLng(typeof pick.lng === 'number' ? pick.lng : null);
    setPlaceId(pick.placeId ?? null);
    if (pick.venueName && !name.trim()) setName(pick.venueName.slice(0, 80));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const made = (await createVenueAction(
        {
          name: name.trim(),
          area: area.trim(),
          lat: lat ?? undefined,
          lng: lng ?? undefined,
          googlePlaceId: placeId ?? undefined,
          sports: sports.map((id) => sportLabel(sportList.find((s) => s.id === id)?.name)).filter(Boolean),
          facilityTypes: facilities.split(',').map((s) => s.trim()).filter(Boolean),
          contact: contact.trim() || undefined,
        },
        token,
      )) as { venue?: { id?: string } };
      const hours = Object.fromEntries(DAYS.map((d) => [d, { open: opens, close: closes, closed: !days.includes(d) }]));
      let hoursSaved = false;
      if (made.venue?.id) {
        hoursSaved = await runAction('set_hours', { venueId: made.venue.id, hours }, token).then(() => true, () => false);
      }
      const unsaved: string[] = [];
      for (const s of spaces.filter((x) => x.name.trim())) {
        if (!made.venue?.id) break;
        const price = Number(s.price);
        // By the hour needs nothing extra. Any other length is a slot type, which Setup can change later.
        const slot = s.minutes === 60 ? null : { id: crypto.randomUUID().slice(0, 8), name: slotLength(s.minutes), minutes: s.minutes, price, days, from: opens, to: '24:00', everyMin: 0 };
        await runAction(
          'upsert_space',
          { venueId: made.venue.id, name: s.name.trim(), ...(slot ? { sessions: [slot] } : { hourlyPrice: price }) },
          token,
        ).catch(() => unsaved.push(s.name.trim()));
      }
      setName('');
      setArea('');
      setFacilities('');
      setContact('');
      const added = spaces.some((s) => s.name.trim());
      setSpaces([newSpace()]);
      onDone(
        !hoursSaved
          ? 'Venue sent for approval, but the opening hours did not save. Open it and set them first.'
          : unsaved.length
            ? `Venue sent for approval, but ${unsaved.join(', ')} did not save. Open it and add under Setup.`
            : added
              ? 'Venue sent for approval. While you wait, open its Calendar to put in the bookings you already have.'
              : 'Venue sent for approval. Open it to add your spaces while you wait.',
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not list the venue.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="List a venue">
      <form className="flex flex-col gap-3.5" onSubmit={(e) => void submit(e)}>
        <Field label="Name">
          <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </Field>
        {found.length ? (
          <div className="flex flex-col gap-2 rounded-2xl border border-line bg-surface-2 p-3">
            <strong className="text-[13px]">Already on Chabuka? Use it instead of listing it again.</strong>
            {found.map((v) => (
              <span key={v.id} className="flex flex-wrap items-center gap-x-2 text-[14px]">
                <span className="min-w-0 flex-1">{v.name}{v.area ? `, ${v.area}` : ''}</span>
                <Link to={`/venues/${v.id}`} className="inline-flex min-h-11 items-center font-semibold text-brand-text">
                  {v.claimed ? 'View' : 'Claim it'}
                </Link>
                {v.claimed ? <span className="w-full text-[13px] text-muted">Someone manages it. Ask them for a manager link.</span> : null}
              </span>
            ))}
          </div>
        ) : null}
        <div className="flex flex-col gap-1.5 text-[13px] font-semibold">
          Location: search or drop a pin
          <GooglePlacePicker onPick={onPlacePick} />
        </div>
        {/* Always there: a map that will not load must not stop a venue being listed. */}
        <Field label="Area">
          <input className={fieldCls} value={area} onChange={(e) => setArea(e.target.value)} maxLength={80} />
        </Field>
        <div className="flex flex-col gap-2 text-[13px] font-semibold">
          Opening hours
          <div className="flex items-center gap-2">
            <input type="time" step={3600} className={`${fieldCls} h-10`} value={opens} onChange={(e) => setOpens(e.target.value)} aria-label="Opens" />
            <span className="font-normal text-muted">to</span>
            <input type="time" step={3600} className={`${fieldCls} h-10`} value={closes} onChange={(e) => setCloses(e.target.value)} aria-label="Closes" />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {DAYS.map((d) => (
              <Chip key={d} on={days.includes(d)} onClick={() => setDays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d]))}>
                {DAY_LABELS[d].slice(0, 3)}
              </Chip>
            ))}
          </div>
          <span className="font-normal text-muted">
            {badHours ? 'Closing time must be after opening time.' : 'Different times on some days? Change them later in Setup.'}
          </span>
        </div>
        <SportChips sports={sportList} value={sports} onChange={setSports} />
        <div className="flex flex-col gap-2 text-[13px] font-semibold">
          What can be booked
          <span className="font-normal text-muted">Each pitch, court or hall, how long one booking lasts and the price for that long. Put 0 if it is free. You can leave the whole part and do it later.</span>
          {spaces.map((s, i) => (
            <div key={i} className="flex flex-col gap-2 rounded-xl border border-line p-3">
              <div className="flex items-center gap-2">
                <input className={`${fieldCls} flex-1`} value={s.name} onChange={(e) => setSpace(i, { name: e.target.value })} maxLength={60} placeholder="Pitch 1" aria-label={`Name of space ${i + 1}`} />
                {spaces.length > 1 ? (
                  <Button size="sm" aria-label={`Remove space ${i + 1}`} onClick={() => setSpaces((cur) => cur.filter((_, at) => at !== i))}><Trash2 size={15} /></Button>
                ) : null}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select className={fieldCls} value={s.minutes} onChange={(e) => setSpace(i, { minutes: Number(e.target.value) })} aria-label={`How long one booking of space ${i + 1} lasts`}>
                  {SLOT_MINUTES.map((m) => <option key={m} value={m}>{slotLength(m)}</option>)}
                </select>
                <input className={fieldCls} type="number" min={0} inputMode="decimal" value={s.price} onChange={(e) => setSpace(i, { price: e.target.value })} placeholder="Price" required={!!s.name.trim()} aria-label={`Price of one booking of space ${i + 1}`} />
              </div>
            </div>
          ))}
          {badPrice ? <span className="font-normal text-muted">Give each space a price before sending. Put 0 if it is free.</span> : null}
          {spaces.length < 8 ? <Button size="sm" icon={<Plus size={15} />} onClick={() => setSpaces((cur) => [...cur, newSpace()])}>Add another</Button> : null}
        </div>
        <Field label="Facilities" hint="e.g. floodlights, changing rooms, parking">
          <input className={fieldCls} value={facilities} onChange={(e) => setFacilities(e.target.value)} />
        </Field>
        <Field label="Contact (optional)">
          <input className={fieldCls} value={contact} onChange={(e) => setContact(e.target.value)} maxLength={120} />
        </Field>
        <p className="m-0 text-[13px] text-muted">Want players to pay online when they book? Once your venue is approved, you can turn it on in one step from its Setup.</p>
        <Button type="submit" variant="primary" block disabled={busy || !name.trim() || !area.trim() || !sports.length || !opens || !closes || badHours || badPrice || days.length === 0}>
          {busy ? 'Sending…' : 'Send for approval'}
        </Button>
      </form>
    </Sheet>
  );
}
