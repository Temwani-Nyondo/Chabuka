import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Clock, DoorOpen, Image as ImageIcon, Package, Timer } from 'lucide-react';
import { POSTER_SCHEMES, defaultScheme, packLine, venueTime } from '@chabuka/shared';
import type { RaceSettings } from '@chabuka/shared';
import { runAction } from '../lib/api';
import type { RaceView } from '../lib/races';
import { Button, Card, ErrorNote, Section, cx } from './ui';
import { Field, ImageField, fieldCls } from './CompetitionForms';

// Race day at a glance (gates, each distance's start, the late-start rule, race-pack collection), and the organiser's
// editor for those details and the race's brand colours, which the posters use.

/** Poster colours when the organiser hasn't chosen any: Road for rides, Chabuka for runs. */
export function defaultBrand(view: Pick<RaceView, 'discipline'>): { primary: string; accent: string } {
  const sc = defaultScheme(view.discipline);
  return { primary: sc.primary, accent: sc.accent };
}

/** Ready-made colour pairs: one tap fills both colours (the pickers stay for custom colours). */
export function SchemeSwatches({ primary, accent, onPick }: { primary: string; accent: string; onPick: (primary: string, accent: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Colour schemes">
      {POSTER_SCHEMES.map((sc) => {
        const on = sc.primary.toLowerCase() === primary.toLowerCase() && sc.accent.toLowerCase() === accent.toLowerCase();
        return (
          <button
            key={sc.key}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onPick(sc.primary, sc.accent)}
            className={cx('flex cursor-pointer items-center gap-2 rounded-full border bg-surface py-1 pl-1 pr-3 text-[13px] font-semibold text-ink', on ? 'border-ink' : 'border-line hover:bg-surface-2')}
          >
            <span className="flex h-7 w-7 overflow-hidden rounded-full border border-line">
              <span className="h-full w-1/2" style={{ background: sc.primary }} />
              <span className="h-full w-1/2" style={{ background: sc.accent }} />
            </span>
            {sc.label}
          </button>
        );
      })}
    </div>
  );
}

export function RaceDayPanel({ view }: { view: RaceView }) {
  const s = view.settings as RaceSettings;
  const pack = packLine(s);
  const distances = [...view.distances].sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  if (!s.gatesOpenAt && !pack && !s.lateStartMinutes && distances.length < 2) return null;
  return (
    <Section title="Race day">
      <Card className="flex flex-col gap-3 p-4">
        {s.gatesOpenAt ? (
          <p className="m-0 flex items-center gap-2 text-[15px]"><DoorOpen size={18} className="text-muted" /> Gates open at <strong>{s.gatesOpenAt}</strong></p>
        ) : null}
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {distances.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 rounded-xl bg-surface-2 px-3 py-2 text-[15px]">
              <strong>{d.name}</strong>
              <span className="flex items-center gap-1.5 font-semibold"><Clock size={15} className="text-muted" /> {venueTime(d.starts_at, view.race.time_zone ?? undefined)}</span>
            </li>
          ))}
        </ul>
        {s.lateStartMinutes ? (
          <p className="m-0 flex items-center gap-2 text-[14px] text-muted"><Timer size={16} /> Be on time: no joining a race more than {s.lateStartMinutes} minutes after its start.</p>
        ) : null}
        {pack ? (
          <p className="m-0 flex items-start gap-2 text-[14px]"><Package size={16} className="mt-0.5 shrink-0 text-muted" /> <span><strong>Race-pack collection:</strong> {pack}</span></p>
        ) : null}
      </Card>
    </Section>
  );
}

export function RaceDayEditor({ view, token, onSaved }: { view: RaceView; token: string; onSaved: () => void }) {
  const s = view.settings as RaceSettings;
  const [gates, setGates] = useState(s.gatesOpenAt ?? '');
  const [late, setLate] = useState(s.lateStartMinutes ? String(s.lateStartMinutes) : '');
  const [ageGroups, setAgeGroups] = useState(!!s.ageGroups);
  const [packDate, setPackDate] = useState(s.pack?.date ?? '');
  const [packFrom, setPackFrom] = useState(s.pack?.from ?? '');
  const [packTo, setPackTo] = useState(s.pack?.to ?? '');
  const [packPlace, setPackPlace] = useState(s.pack?.place ?? '');
  const [packNote, setPackNote] = useState(s.pack?.note ?? '');
  const [primary, setPrimary] = useState(s.brand?.primary ?? defaultBrand(view).primary);
  const [accent, setAccent] = useState(s.brand?.accent ?? defaultBrand(view).accent);
  const [logo, setLogo] = useState<string | null>(s.brand?.logoUrl ?? view.race.host_logo_url ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = async () => {
    const anyPack = packDate || packFrom || packTo || packPlace;
    if (anyPack && !(packDate && packFrom && packTo && packPlace.trim())) {
      setError('For race-pack collection, give the day, the start and end times, and the place.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await runAction(
        'update_race_settings',
        {
          competitionId: view.race.id,
          settings: {
            ...s,
            gatesOpenAt: gates || null,
            lateStartMinutes: late ? Number(late) : null,
            ageGroups,
            pack: anyPack ? { date: packDate, from: packFrom, to: packTo, place: packPlace.trim(), ...(packNote.trim() ? { note: packNote.trim() } : {}) } : null,
            brand: { primary, accent, logoUrl: logo },
          },
        },
        token,
      );
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2000);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Race day and posters">
      <Card className="flex flex-col gap-3 p-4">
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Gates open">
            <input type="time" className={fieldCls} value={gates} onChange={(e) => setGates(e.target.value)} />
          </Field>
          <Field label="No joining after (minutes)" hint="Late starters turned away">
            <input className={fieldCls} inputMode="numeric" value={late} onChange={(e) => setLate(e.target.value.replace(/\D/g, ''))} placeholder="10" />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-[14px] font-semibold">
          <input type="checkbox" checked={ageGroups} onChange={(e) => setAgeGroups(e.target.checked)} className="h-5 w-5" />
          Results by age group (entrants pick their group; no date of birth asked)
        </label>
        <strong className="text-[14px]">Race-pack collection</strong>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Day"><input type="date" className={fieldCls} value={packDate} onChange={(e) => setPackDate(e.target.value)} /></Field>
          <Field label="From"><input type="time" className={fieldCls} value={packFrom} onChange={(e) => setPackFrom(e.target.value)} /></Field>
          <Field label="To"><input type="time" className={fieldCls} value={packTo} onChange={(e) => setPackTo(e.target.value)} /></Field>
        </div>
        <Field label="Place"><input className={fieldCls} value={packPlace} maxLength={120} onChange={(e) => setPackPlace(e.target.value)} placeholder="East Park Mall, main entrance" /></Field>
        <Field label="What to bring (optional)"><input className={fieldCls} value={packNote} maxLength={300} onChange={(e) => setPackNote(e.target.value)} placeholder="Your ID and entry confirmation" /></Field>
        <strong className="text-[14px]">Look of your posters</strong>
        <SchemeSwatches primary={primary} accent={accent} onPick={(p, a) => { setPrimary(p); setAccent(a); }} />
        <div className="flex flex-wrap items-end gap-4">
          <label className="flex flex-col gap-1 text-[13px] font-semibold">Main colour<input type="color" value={primary} onChange={(e) => setPrimary(e.target.value)} className="h-10 w-16 cursor-pointer rounded-lg border border-line" /></label>
          <label className="flex flex-col gap-1 text-[13px] font-semibold">Accent<input type="color" value={accent} onChange={(e) => setAccent(e.target.value)} className="h-10 w-16 cursor-pointer rounded-lg border border-line" /></label>
          <div className="w-32"><ImageField label="Logo" value={logo} folder="race-logos" onChange={setLogo} /></div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={busy} onClick={() => void save()}>{saved ? 'Saved' : 'Save'}</Button>
          <Link to={`/races/${view.race.id}/posters`} className="inline-flex h-11 items-center gap-2 rounded-xl border border-line px-4 text-[14px] font-semibold text-ink no-underline hover:bg-surface-2">
            <ImageIcon size={16} /> Make posters
          </Link>
        </div>
      </Card>
    </Section>
  );
}
