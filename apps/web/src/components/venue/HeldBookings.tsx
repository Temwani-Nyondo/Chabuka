import { useState } from 'react';
import type { ChangeEvent } from 'react';
import { Download, Plus, Trash2, Upload } from 'lucide-react';
import {
  DAY_KEYS,
  DAY_LABELS,
  HOLD_COLUMNS,
  HOLD_HELP,
  MAX_HOLD_LINES,
  addDaysYmd,
  holdDates,
  holdDaysLabel,
  holdSchema,
  holdsFromRows,
  sheetRows,
  weekdayOf,
  xlsxFile,
} from '@chabuka/shared';
import type { DayKey, Hold, HoldResult } from '@chabuka/shared';
import { runAction } from '../../lib/api';
import type { SpaceView } from '../../lib/venueBooking';
import { Button, Chip, ErrorNote, Segmented, Sheet } from '../ui';
import { Field, fieldCls } from '../CompetitionForms';

// What is already in the book at the desk, put on the calendar: typed line by line, or filled into the Excel template.
// Nothing is saved until the venue has seen which dates fit.

const WEEK: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const dayOf = (ymd: string) => DAY_KEYS[weekdayOf(ymd)]!;
const shortDate = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
/** The same date a few months on, less a day: 5 Jan for one month ends on 4 Feb. */
function monthsOn(ymd: string, months: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  const same = new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastDay))).toISOString().slice(0, 10);
  return addDaysYmd(same, -1);
}

interface Checked {
  made: number;
  results: HoldResult[];
}

export default function HeldBookings({ venueId, spaces, today, token, onClose, onSaved }: {
  venueId: string;
  spaces: SpaceView[];
  today: string;
  token: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [way, setWay] = useState<'type' | 'file'>('type');
  const [list, setList] = useState<Hold[]>([]);
  const [unread, setUnread] = useState<string[]>([]);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [spaceId, setSpaceId] = useState(spaces[0]?.id ?? '');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [from, setFrom] = useState(today);
  const [repeats, setRepeats] = useState(false);
  const [days, setDays] = useState<DayKey[]>([dayOf(today)]);
  const [until, setUntil] = useState(() => monthsOn(today, 1));

  const slotOf = (s: SpaceView) => (s.sessions.length ? Math.min(...s.sessions.map((t) => t.minutes)) : 60);
  const spaceName = (id: string) => spaces.find((s) => s.id === id)?.name ?? 'Space';

  const change = (next: Hold[]) => {
    setList(next);
    setChecked(null);
    setError(null);
  };

  // The end follows the start by one slot until the venue sets it themselves.
  const startAt = (value: string) => {
    setStart(value);
    const space = spaces.find((s) => s.id === spaceId);
    if (!value || !space) return;
    const min = Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5)) + slotOf(space);
    if (min <= 1440) setEnd(`${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`);
  };

  const add = () => {
    const parsed = holdSchema.safeParse({
      spaceId,
      name,
      phone: phone || undefined,
      days: repeats ? days : [],
      startTime: start,
      endTime: end,
      from,
      until: repeats ? until : from,
    });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Check the details.');
    if (repeats && days.length === 0) return setError('Choose the days it repeats on.');
    if (holdDates(parsed.data).length === 0) return setError('None of those days fall between the two dates.');
    if (list.length >= MAX_HOLD_LINES) return setError(`Save these ${MAX_HOLD_LINES} first, then add more.`);
    change([...list, parsed.data]);
    // The next line in the book is usually the same space and date.
    setName('');
    setPhone('');
    setStart('');
    setEnd('');
  };

  const template = () => {
    const file = xlsxFile([
      { name: 'Bookings', rows: [HOLD_COLUMNS], widths: [24, 16, 16, 18, 12, 12, 14, 14, 30] },
      { name: 'How to fill it in', rows: HOLD_HELP, widths: [14, 60, 34] },
      { name: 'Spaces', rows: [['Spaces at this venue'], ...spaces.map((s) => [s.name])], widths: [30] },
    ]);
    const url = URL.createObjectURL(new Blob([file as Uint8Array<ArrayBuffer>], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'chabuka-bookings.xlsx';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // So the same file can be chosen again after it is corrected.
    e.target.value = '';
    if (!file) return;
    setError(null);
    try {
      const rows = await sheetRows(file.name, new Uint8Array(await file.arrayBuffer()));
      const lines = holdsFromRows(rows, spaces.map((s) => ({ id: s.id, name: s.name, slotMinutes: slotOf(s) })), today);
      const good = lines.flatMap((l) => (l.hold ? [l.hold] : []));
      if (lines.length === 0) return setError('There are no bookings in that file yet.');
      if (good.length > MAX_HOLD_LINES) return setError(`That file has ${good.length} bookings. Upload up to ${MAX_HOLD_LINES} at a time.`);
      setUnread(lines.flatMap((l) => (l.problem ? [`Row ${l.row}: ${l.problem}`] : [])));
      change(good);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read that file.');
    }
  };

  const send = async (dryRun: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const out = (await runAction('hold_bookings', { venueId, holds: list, dryRun }, token)) as unknown as Checked;
      if (dryRun) setChecked(out);
      else onSaved(`${out.made} ${out.made === 1 ? 'booking' : 'bookings'} added to your calendar.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the bookings.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open onClose={onClose} title="Bookings you already have">
      <div className="flex flex-col gap-3">
        <p className="m-0 text-[14px] text-muted">Put in what is in your book. Players only see that the time is taken. The name is for you.</p>
        <Segmented<'type' | 'file'>
          label="How to add them"
          value={way}
          onChange={setWay}
          options={[
            { value: 'type', label: 'Type them in' },
            { value: 'file', label: 'From Excel' },
          ]}
        />

        {way === 'type' ? (
          <div className="flex flex-col gap-3">
            <Field label="Booked by">
              <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </Field>
            <Field label="Phone (optional)">
              <input type="tel" className={fieldCls} value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} />
            </Field>
            <Field label="Space">
              <select className={fieldCls} value={spaceId} onChange={(e) => setSpaceId(e.target.value)}>
                {spaces.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="From">
                <input type="time" step={900} className={fieldCls} value={start} onChange={(e) => startAt(e.target.value)} />
              </Field>
              <Field label="To">
                <input type="time" step={900} className={fieldCls} value={end} onChange={(e) => setEnd(e.target.value)} />
              </Field>
            </div>
            <Field label={repeats ? 'Starting' : 'Date'}>
              <input type="date" className={fieldCls} value={from} min={today} onChange={(e) => {
                const d = e.target.value;
                if (!d) return;
                setFrom(d);
                setDays([dayOf(d)]);
                setUntil(monthsOn(d, 1));
              }} />
            </Field>
            <div className="flex flex-wrap gap-1.5">
              <Chip on={!repeats} onClick={() => setRepeats(false)}>Just that day</Chip>
              <Chip on={repeats} onClick={() => setRepeats(true)}>It repeats</Chip>
            </div>
            {repeats ? (
              <>
                <div className="flex flex-col gap-2 text-[13px] font-semibold">
                  On
                  <div className="flex flex-wrap gap-1.5">
                    {WEEK.map((d) => (
                      <Chip key={d} on={days.includes(d)} onClick={() => setDays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d]))}>
                        {DAY_LABELS[d].slice(0, 3)}
                      </Chip>
                    ))}
                    <Chip on={days.length === 7} onClick={() => setDays(days.length === 7 ? [dayOf(from)] : [...WEEK])}>Every day</Chip>
                  </div>
                </div>
                <Field label="Last date">
                  <input type="date" className={fieldCls} value={until} min={from} max={monthsOn(from, 12)} onChange={(e) => e.target.value && setUntil(e.target.value)} />
                </Field>
                <div className="flex flex-wrap gap-1.5">
                  <Chip on={until === addDaysYmd(from, 6)} onClick={() => setUntil(addDaysYmd(from, 6))}>For a week</Chip>
                  {[1, 3, 6].map((n) => (
                    <Chip key={n} on={until === monthsOn(from, n)} onClick={() => setUntil(monthsOn(from, n))}>{n === 1 ? 'A month' : `${n} months`}</Chip>
                  ))}
                </div>
              </>
            ) : null}
            <Button icon={<Plus size={16} />} onClick={add}>Add to the list</Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <Button icon={<Download size={16} />} onClick={template}>Download the template</Button>
            <p className="m-0 text-[13px] text-muted">One booking on each row. Then upload it here; you can check it before anything is saved.</p>
            <label className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border border-line px-4 text-[14px] font-semibold focus-within:ring-2">
              <Upload size={16} />
              Upload the filled template
              <input type="file" accept=".xlsx,.csv" className="sr-only" onChange={(e) => void upload(e)} />
            </label>
          </div>
        )}

        {unread.length ? (
          <div className="flex flex-col gap-1 rounded-xl border border-line bg-surface-2 p-3 text-[13px]">
            <strong>{unread.length === 1 ? 'One row was not read' : `${unread.length} rows were not read`}</strong>
            {unread.map((u) => <span key={u}>{u}</span>)}
          </div>
        ) : null}

        {list.length ? (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {list.map((h, i) => {
              const r = checked?.results[i];
              const dates = holdDates(h);
              return (
                <li key={i} className="flex items-start gap-2 rounded-xl border border-line p-3">
                  <div className="flex min-w-0 flex-1 flex-col text-[13px]">
                    <strong className="text-[14px]">{h.name}</strong>
                    <span>{spaceName(h.spaceId)}, {h.startTime} to {h.endTime}</span>
                    <span className="text-muted">
                      {dates.length > 1 ? `${holdDaysLabel(h.days)}, ${shortDate(h.from)} to ${shortDate(h.until)}` : shortDate(dates[0] ?? h.from)}
                    </span>
                    {r ? (
                      <span className={r.problem || r.taken.length ? 'font-semibold' : 'text-muted'}>
                        {r.problem
                          ?? [
                            r.dates === 1 ? '1 date to book' : `${r.dates} dates to book`,
                            r.taken.length ? `already taken: ${r.taken.slice(0, 6).map(shortDate).join(', ')}${r.taken.length > 6 ? ` and ${r.taken.length - 6} more` : ''}` : '',
                            r.already ? `${r.already} already on your calendar` : '',
                            r.past ? `${r.past} in the past, left out` : '',
                          ].filter(Boolean).join(' · ')}
                      </span>
                    ) : null}
                  </div>
                  <Button size="sm" aria-label={`Remove ${h.name}`} onClick={() => change(list.filter((_, at) => at !== i))}><Trash2 size={15} /></Button>
                </li>
              );
            })}
          </ul>
        ) : null}

        {error ? <ErrorNote>{error}</ErrorNote> : null}
        {list.length ? (
          checked && checked.made > 0 ? (
            <Button variant="primary" block disabled={busy} onClick={() => void send(false)}>
              {busy ? 'Booking…' : `Book ${checked.made} ${checked.made === 1 ? 'date' : 'dates'}`}
            </Button>
          ) : (
            <Button variant="primary" block disabled={busy || !!checked} onClick={() => void send(true)}>
              {busy ? 'Checking…' : checked ? 'Nothing here can be booked' : 'Check the dates'}
            </Button>
          )
        ) : null}
      </div>
    </Sheet>
  );
}
