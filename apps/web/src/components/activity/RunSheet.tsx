import { useState } from 'react';
import { Field, fieldCls } from '../CompetitionForms';
import type { RunSheetView } from '../../lib/school';
import { Button, Card, Chip, EmptyState, ErrorNote, Sheet, Skeleton } from '../ui';
import { useSchool } from '../org/useSchool';
import { eventDetail } from './Board';

// A sports day's order of events (when, where, who is in charge) and each school's entrants. Staff only.

type Event = RunSheetView['events'][number];

export default function RunSheet({ token, seasonId }: { token: string; seasonId: string }) {
  const { data, error, busy, save } = useSchool<RunSheetView>(token, `/api/activities/${seasonId}/run-sheet`);
  const [timing, setTiming] = useState<Event | null>(null);
  const [entering, setEntering] = useState<Event | null>(null);
  if (!data) return error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-40" />;
  if (!data.events.length) return <EmptyState title="No events yet" body="Add events on the Events tab, then give them times here." />;
  return (
    <div className="flex flex-col gap-2">
      <ErrorNote>{error}</ErrorNote>
      {data.events.map((e) => (
        <Card key={e.id} className="flex flex-col gap-1.5 p-3.5">
          <div className="flex items-baseline justify-between gap-3">
            <strong className="text-[15px]">{e.name}</strong>
            <span className="tnum text-[14px] font-bold">{e.startsAt ?? 'No time'}</span>
          </div>
          <span className="text-[13px] text-muted">{[eventDetail({ ...e, relay: false }), e.place, e.inCharge ? `In charge: ${e.inCharge}` : null].filter(Boolean).join(' · ')}</span>
          {e.entries.length ? <span className="text-[13px]">{e.entries.map((x) => x.name).join(', ')}</span> : <span className="text-[13px] text-muted">Nobody entered yet.</span>}
          <span className="flex gap-2">
            {data.roster.length ? <Button size="sm" onClick={() => setEntering(e)}>Entries</Button> : null}
            {data.canManage ? <Button size="sm" variant="ghost" onClick={() => setTiming(e)}>Time and place</Button> : null}
          </span>
        </Card>
      ))}
      <Sheet open={!!timing} onClose={() => setTiming(null)} title={timing?.name ?? ''}>
        {timing ? <Timing key={timing.id} event={timing} busy={busy} onSave={(body) => void save('/api/activities/events/time', { seasonId, eventId: timing.id, ...body }).then((ok) => ok && setTiming(null))} /> : null}
      </Sheet>
      <Sheet open={!!entering} onClose={() => setEntering(null)} title={entering ? `Entries: ${entering.name}` : ''}>
        {entering ? <Entries key={entering.id} event={entering} data={data} busy={busy} error={error} onSave={(orgId, playerIds) => void save('/api/activities/entries', { seasonId, eventId: entering.id, orgId, playerIds }).then((ok) => ok && setEntering(null))} /> : null}
      </Sheet>
    </div>
  );
}

function Timing({ event, busy, onSave }: { event: Event; busy: boolean; onSave: (body: { startsAt: string | null; place: string | null; inCharge: string | null }) => void }) {
  const [startsAt, setStarts] = useState(event.startsAt ?? '');
  const [place, setPlace] = useState(event.place ?? '');
  const [inCharge, setInCharge] = useState(event.inCharge ?? '');
  return (
    <div className="flex flex-col gap-3">
      <Field label="Starts"><input className={fieldCls} type="time" value={startsAt} onChange={(e) => setStarts(e.target.value)} /></Field>
      <Field label="Where"><input className={fieldCls} value={place} maxLength={60} onChange={(e) => setPlace(e.target.value)} /></Field>
      <Field label="Who is in charge"><input className={fieldCls} value={inCharge} maxLength={60} onChange={(e) => setInCharge(e.target.value)} /></Field>
      <Button variant="primary" disabled={busy} onClick={() => onSave({ startsAt: startsAt || null, place: place || null, inCharge: inCharge || null })}>Save</Button>
    </div>
  );
}

function Entries({ event, data, busy, error, onSave }: { event: Event; data: RunSheetView; busy: boolean; error: string | null; onSave: (orgId: string, playerIds: string[]) => void }) {
  // Staff of two schools taking part is rare; the first one with pupils is the one entering.
  const orgId = data.roster[0]!.orgId;
  const [picked, setPicked] = useState<string[]>(event.entries.filter((x) => x.orgId === orgId).map((x) => x.playerId));
  const [search, setSearch] = useState('');
  const mine = data.roster.filter((r) => r.orgId === orgId && r.name.toLowerCase().includes(search.toLowerCase()));
  return (
    <div className="flex flex-col gap-3">
      <input className={fieldCls} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a name" aria-label="Find a name" />
      <div className="flex max-h-72 flex-wrap content-start gap-1.5 overflow-y-auto">
        {mine.map((r) => (
          <Chip key={r.playerId} on={picked.includes(r.playerId)} onClick={() => setPicked((c) => (c.includes(r.playerId) ? c.filter((x) => x !== r.playerId) : [...c, r.playerId]))}>{r.name}</Chip>
        ))}
      </div>
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy} onClick={() => onSave(orgId, picked)}>Save {picked.length} {picked.length === 1 ? 'entry' : 'entries'}</Button>
    </div>
  );
}
