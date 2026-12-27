import { useState } from 'react';
import { Field, fieldCls } from '../CompetitionForms';
import { Button } from '../ui';

// The school booking its own space for a class or a team: free, and agreed as soon as the time is clear.

export default function BookPitch({ spaces, teams, teamId, withClass, busy, onBook, onCancel }: {
  spaces: { id: string; name: string }[];
  teams?: { id: string; name: string }[];
  /** Booking from one team's page: nothing to choose. */
  teamId?: string;
  withClass?: boolean;
  busy: boolean;
  onBook: (body: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  const [spaceId, setSpace] = useState(spaces[0]?.id ?? '');
  const [who, setWho] = useState(teamId ?? teams?.[0]?.id ?? '');
  const [className, setClass] = useState('');
  const [date, setDate] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const forClass = !!withClass && who === '';
  return (
    <div className="flex flex-col gap-2.5">
      {spaces.length > 1 ? (
        <Field label="Space">
          <select className={fieldCls} value={spaceId} onChange={(e) => setSpace(e.target.value)}>
            {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
      ) : null}
      {!teamId ? (
        <Field label="For">
          <select className={fieldCls} value={who} onChange={(e) => setWho(e.target.value)}>
            {teams?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            {withClass ? <option value="">A class</option> : null}
          </select>
        </Field>
      ) : null}
      {forClass ? <Field label="Class"><input className={fieldCls} value={className} maxLength={40} onChange={(e) => setClass(e.target.value)} placeholder="Grade 5" /></Field> : null}
      <Field label="Date"><input className={fieldCls} type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="From"><input className={fieldCls} type="time" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input className={fieldCls} type="time" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      <div className="flex gap-2">
        <Button variant="primary" disabled={busy || !spaceId || !date || !from || !to || (forClass && !className.trim())} onClick={() => onBook({ spaceId, date, from, to, ...(forClass ? { className: className.trim() } : { teamId: who }) })}>Book it</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
