import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { DAY_KEYS, DAY_LABELS, addDaysYmd, daySlots, formatMoney, openWindowFor, slotTypeSchema, venueYmd, weekdayOf } from '@chabuka/shared';
import type { DayKey, SlotType, WeeklyHours } from '@chabuka/shared';
import { Button, Chip, cx } from '../ui';
import { Field, fieldCls } from '../CompetitionForms';

// The venue's slot types for one space: what is sold, how long it lasts, what it costs and when it runs. The preview
// uses the same rule that players' free times come from, so what the venue sees is what gets offered.

const WEEK: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const WEEKEND: DayKey[] = ['sat', 'sun'];
const newId = () => crypto.randomUUID().slice(0, 8);

const make = (over: Partial<SlotType>): SlotType => ({ id: newId(), name: '', minutes: 60, price: null, days: [...WEEK], from: '06:00', to: '22:00', everyMin: 60, ...over });

const STARTS: { label: string; types: () => SlotType[] }[] = [
  { label: 'By the hour', types: () => [make({ name: 'One hour' })] },
  { label: '90 minutes', types: () => [make({ name: '90 minutes', minutes: 90, everyMin: 0 })] },
  { label: 'Day and evening prices', types: () => [make({ name: 'Daytime', to: '17:00' }), make({ name: 'Evening', from: '17:00' })] },
  { label: 'Party', types: () => [make({ name: 'Party', minutes: 180, days: [...WEEKEND], from: '10:00', everyMin: 0 })] },
];

export const slotLength = (min: number) => (min < 60 ? `${min} min` : min % 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : min === 60 ? '1 hour' : `${min / 60} hours`);

/** The first problem with the slot types, in words, or null. */
export function slotTypesProblem(types: SlotType[]): string | null {
  for (const t of types) {
    const r = slotTypeSchema.safeParse(t);
    if (!r.success) return `${t.name.trim() || 'A slot type'}: ${r.error.issues[0]?.message ?? 'check the details'}`;
    if (t.price == null) return `${t.name.trim()}: give a price. Put 0 if it is free.`;
  }
  return null;
}

export default function SlotTypesEditor({ value, onChange, hours, currency }: { value: SlotType[]; onChange: (v: SlotType[]) => void; hours: WeeklyHours; currency: string }) {
  const set = (id: string, patch: Partial<SlotType>) => onChange(value.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className="m-0 text-[14px] font-semibold">Slot types</p>
        <p className="m-0 text-[13px] text-muted">
          {value.length ? 'Players book these. Each has its own length and price.' : 'Optional. Add them for fixed lengths, peak prices or parties. Without them the space is booked by the hour.'}
        </p>
      </div>
      {value.map((t) => (
        <div key={t.id} className="flex flex-col gap-3 rounded-xl border border-line p-3">
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Field label="Name">
                <input className={fieldCls} value={t.name} maxLength={40} onChange={(e) => set(t.id, { name: e.target.value })} placeholder="Evening 5-a-side" />
              </Field>
            </div>
            <Button variant="danger" aria-label={`Remove ${t.name || 'slot type'}`} icon={<Trash2 size={16} />} onClick={() => onChange(value.filter((x) => x.id !== t.id))} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Lasts">
              <select className={fieldCls} value={t.minutes} onChange={(e) => set(t.id, { minutes: Number(e.target.value) })}>
                {[15, 30, 45, 60, 75, 90, 105, 120, 150, 180, 240, 300, 360, 480, 720].map((m) => (
                  <option key={m} value={m}>
                    {slotLength(m)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={`Price (${currency})`}>
              <input
                className={fieldCls}
                inputMode="decimal"
                value={t.price ?? ''}
                placeholder="0 if free"
                onChange={(e) => {
                  const n = Number(e.target.value.replace(/[^\d.]/g, ''));
                  set(t.id, { price: e.target.value.trim() === '' || Number.isNaN(n) ? null : n });
                }}
              />
            </Field>
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
            {WEEK.map((d) => (
              <Chip key={d} on={t.days.includes(d)} onClick={() => set(t.id, { days: t.days.includes(d) ? t.days.filter((x) => x !== d) : WEEK.filter((x) => x === d || t.days.includes(x)) })}>
                {DAY_LABELS[d].slice(0, 3)}
              </Chip>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="From">
              <input className={fieldCls} type="time" step={900} value={t.from} onChange={(e) => set(t.id, { from: e.target.value })} />
            </Field>
            <Field label="Until">
              <input className={fieldCls} type="time" step={900} value={t.to === '24:00' ? '00:00' : t.to} onChange={(e) => set(t.id, { to: e.target.value === '00:00' ? '24:00' : e.target.value })} />
            </Field>
          </div>
          <Field label="A new one starts">
            <select className={fieldCls} value={t.everyMin} onChange={(e) => set(t.id, { everyMin: Number(e.target.value) as SlotType['everyMin'] })}>
              <option value={0}>Back to back</option>
              <option value={15}>Every 15 minutes</option>
              <option value={30}>Every 30 minutes</option>
              <option value={60}>Every hour</option>
            </select>
          </Field>
        </div>
      ))}
      {value.length === 0 ? (
        <div className="flex flex-wrap gap-2">
          {STARTS.map((s) => (
            <Chip key={s.label} onClick={() => onChange(s.types())}>
              {s.label}
            </Chip>
          ))}
        </div>
      ) : value.length < 20 ? (
        <Button icon={<Plus size={16} />} onClick={() => onChange([...value, make({})])}>
          Add another slot type
        </Button>
      ) : null}
      {value.length > 0 ? <DayPreview types={value} hours={hours} currency={currency} /> : null}
    </div>
  );
}

function DayPreview({ types, hours, currency }: { types: SlotType[]; hours: WeeklyHours; currency: string }) {
  const today = venueYmd(new Date());
  // The coming week, one date for each weekday.
  const dates = Array.from({ length: 7 }, (_, i) => addDaysYmd(today, i)).sort((a, b) => ((weekdayOf(a) + 6) % 7) - ((weekdayOf(b) + 6) % 7));
  const [date, setDate] = useState(today);
  const slots = daySlots({ date, window: openWindowFor(date, hours), types, unitIds: ['1'], bookings: [], now: new Date(0) });
  const day = DAY_KEYS[weekdayOf(date)]!;
  const never = types.filter((t) => t.days.includes(day) && !slots.some((s) => s.sessionId === t.id));
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-surface-2 p-3">
      <p className="m-0 text-[13px] font-semibold">What players will see</p>
      <div className="flex gap-1.5 overflow-x-auto" role="group" aria-label="Preview day">
        {dates.map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={d === date}
            onClick={() => setDate(d)}
            className={cx('h-8 shrink-0 cursor-pointer rounded-lg border px-2.5 text-[12px] font-semibold', d === date ? 'border-brand bg-brand text-on-brand' : 'border-line bg-surface text-ink')}
          >
            {DAY_LABELS[DAY_KEYS[weekdayOf(d)]!].slice(0, 3)}
          </button>
        ))}
      </div>
      {slots.length === 0 ? <p className="m-0 text-[13px] text-muted">Nothing on {DAY_LABELS[day]}.</p> : null}
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {slots.map((s) => (
          <div key={s.key} className="rounded-lg border border-line bg-surface px-2 py-1.5">
            <p className="m-0 text-[13px] font-bold">
              {s.start} to {s.end}
            </p>
            <p className="m-0 truncate text-[12px] text-muted">
              {s.name || 'Unnamed'}, {s.price ? formatMoney(s.price, currency) : 'Free'}
            </p>
          </div>
        ))}
      </div>
      {never.length > 0 ? (
        <p className="m-0 text-[13px] font-semibold text-danger">
          {never.map((t) => t.name || 'Unnamed').join(', ')} never runs on {DAY_LABELS[day]}: it falls outside your opening hours.
        </p>
      ) : null}
    </div>
  );
}
