import { useState } from 'react';
import ServiceFeeNote from './ServiceFeeNote';
import { Plus, Trash2 } from 'lucide-react';
import { instantIn, raceWords, venueTime, venueYmd } from '@chabuka/shared';
import { runAction } from '../lib/api';
import { myCurrency, myToday, myZone } from '../lib/place';
import type { RaceDistance, RaceView } from '../lib/races';
import { Button, Card, Section } from './ui';
import { Field, fieldCls } from './CompetitionForms';

// The organiser changes a race after creating it: name, date, closing date, waiver, distances, and calling it off.

type Act = (fn: () => Promise<unknown>, ok: string) => Promise<boolean>;

interface Draft {
  name: string;
  km: string;
  time: string;
  limit: string;
  minAge: string;
  price: string;
  bibFrom: string;
  bibTo: string;
}

export function RaceSetup({ view, token, act }: { view: RaceView; token: string; act: Act }) {
  const r = view.race;
  const zone = r.time_zone ?? myZone();
  const closing = r.registration_closes_at;
  const [name, setName] = useState(r.name);
  const [date, setDate] = useState(r.starts_on.slice(0, 10));
  const [closeDay, setCloseDay] = useState(closing ? venueYmd(closing, zone) : '');
  const [closeTime, setCloseTime] = useState(closing ? venueTime(closing, zone) : '23:59');
  const [waiver, setWaiver] = useState(view.settings.waiverText ?? '');
  const [adding, setAdding] = useState(false);
  const w = raceWords(view.discipline);
  if (r.status === 'cancelled') return <p className="m-0 text-[14px] text-muted">This race was cancelled, so it can no longer be changed.</p>;

  const save = () =>
    act(
      () =>
        runAction(
          'update_race',
          {
            competitionId: r.id,
            name: name.trim(),
            startsOn: date,
            registrationClosesAt: closeDay ? instantIn(closeDay, closeTime || '23:59', zone).toISOString() : null,
          },
          token,
        ),
      'Saved.',
    );
  const cancel = () => {
    const paid = view.distances.some((d) => d.price > 0);
    if (!window.confirm(`Cancel ${r.name}? Entrants are told and it cannot be undone.${paid ? ' Paid entries are not refunded automatically: refund them on WaitApp.' : ''}`)) return;
    void act(() => runAction('cancel_competition', { competitionId: r.id }, token), 'The race is cancelled.');
  };

  return (
    <div className="flex flex-col gap-5">
      {r.status !== 'finished' ? (
        <Section title="Name and dates">
          <Card className="flex flex-col gap-3 p-4">
            <Field label="Name"><input className={fieldCls} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Race date" hint={`${w.Participants} are told if it changes.`}>
              <input type="date" className={fieldCls} value={date} min={myToday()} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Entries close" hint="Leave empty to keep entries open"><input type="date" className={fieldCls} value={closeDay} onChange={(e) => setCloseDay(e.target.value)} /></Field>
              <Field label="At"><input type="time" className={fieldCls} value={closeTime} onChange={(e) => setCloseTime(e.target.value)} /></Field>
            </div>
            <Button variant="primary" disabled={!name.trim() || !date} onClick={() => void save()}>Save</Button>
          </Card>
        </Section>
      ) : null}

      <Section title="Distances">
        <div className="flex flex-col gap-3">
          {view.distances.map((d) => (
            <DistanceForm key={d.id} view={view} distance={d} token={token} act={act} />
          ))}
          {adding ? (
            <DistanceForm view={view} distance={null} token={token} act={act} done={() => setAdding(false)} />
          ) : view.distances.length < 8 && r.status === 'registration' ? (
            <Button size="sm" className="self-start" icon={<Plus size={15} />} onClick={() => setAdding(true)}>Add a distance</Button>
          ) : null}
        </div>
      </Section>

      <Section title="Waiver">
        <Card className="flex flex-col gap-3 p-4">
          <textarea className={`${fieldCls} h-40 py-2`} value={waiver} maxLength={5000} onChange={(e) => setWaiver(e.target.value)} aria-label="Waiver text" />
          <Button onClick={() => void act(() => runAction('update_race_settings', { competitionId: r.id, settings: { ...view.settings, waiverText: waiver.trim() } }, token), 'Waiver saved.')}>Save waiver</Button>
        </Card>
      </Section>

      {r.status !== 'finished' ? (
        <Section title="Cancel the race">
          <Card className="flex flex-col gap-2 p-4">
            <p className="m-0 text-[14px] text-muted">Entries close and everyone entered is told in Chabuka. This cannot be undone.</p>
            <Button variant="danger" onClick={cancel}>Cancel the race</Button>
          </Card>
        </Section>
      ) : null}
    </div>
  );
}

function DistanceForm({ view, distance, token, act, done }: { view: RaceView; distance: RaceDistance | null; token: string; act: Act; done?: () => void }) {
  const r = view.race;
  const zone = r.time_zone ?? myZone();
  const lastBib = Math.max(0, ...view.distances.map((d) => d.bib_to));
  const [f, setF] = useState<Draft>({
    name: distance?.name ?? '',
    km: distance ? String(distance.distance_km) : '',
    time: distance ? venueTime(distance.starts_at, zone) : '06:00',
    limit: distance ? String(distance.field_limit) : '100',
    minAge: distance?.min_age != null ? String(distance.min_age) : '',
    price: distance ? String(distance.price) : '0',
    bibFrom: String(distance?.bib_from ?? lastBib + 1),
    bibTo: String(distance?.bib_to ?? lastBib + 100),
  });
  const input = (key: keyof Draft, label: string, type = 'text') => (
    <Field label={label}>
      <input className={fieldCls} type={type} inputMode={type === 'text' && key !== 'name' ? 'decimal' : undefined} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} />
    </Field>
  );
  const save = async () => {
    const day = distance ? venueYmd(distance.starts_at, zone) : r.starts_on.slice(0, 10);
    const ok = await act(
      () =>
        runAction(
          'upsert_distance',
          {
            competitionId: r.id,
            ...(distance ? { distanceId: distance.id } : {}),
            distance: {
              name: f.name.trim(),
              km: Number(f.km),
              laps: distance?.laps ?? 1,
              startsAt: instantIn(day, f.time || '06:00', zone).toISOString(),
              cutoffMinutes: distance?.cutoff_minutes ?? null,
              minAge: f.minAge ? Number(f.minAge) : null,
              fieldLimit: Number(f.limit) || 0,
              price: Number(f.price) || 0,
              currency: distance?.currency ?? view.distances[0]?.currency ?? myCurrency(),
              bibFrom: Number(f.bibFrom) || 0,
              bibTo: Number(f.bibTo) || 0,
            },
          },
          token,
        ),
      distance ? `${f.name} saved.` : `${f.name} added.`,
    );
    if (ok) done?.();
  };
  const remove = () => {
    if (!distance || !window.confirm(`Remove the ${distance.name}? Its course goes with it.`)) return;
    void act(() => runAction('remove_distance', { competitionId: r.id, distanceId: distance.id }, token), `${distance.name} removed.`);
  };
  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {input('name', 'Name')}
        {input('km', 'Km')}
        {input('time', 'Start', 'time')}
        {input('limit', 'Places')}
        {input('minAge', 'Minimum age')}
        {input('price', 'Price (0 = free)')}
        {input('bibFrom', 'First bib')}
        {input('bibTo', 'Last bib')}
      </div>
      <ServiceFeeNote />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" disabled={!f.name.trim() || !Number(f.km)} onClick={() => void save()}>{distance ? 'Save distance' : 'Add distance'}</Button>
        {distance && view.distances.length > 1 ? <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={remove}>Remove</Button> : null}
        {done ? <Button size="sm" variant="ghost" onClick={done}>Never mind</Button> : null}
      </div>
    </Card>
  );
}
