import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ExternalLink, Plus, Printer, Trash2, Tv } from 'lucide-react';
import * as api from '../../lib/activities';
import type { ActivityView } from '../../lib/activities';
import { loadSports } from '../../lib/leagues';
import { Field, fieldCls } from '../CompetitionForms';
import { sportLabel } from '../GameCard';
import { Badge, Button, Card, Chip, ErrorNote, ListRow, Section, Segmented, Sheet } from '../ui';
import Board, { eventDetail, ordinal, Table } from './Board';
import RunSheet from './RunSheet';

// Running a school activity: record who came where, pair houses between schools, and set the points.

type Tab = 'table' | 'events' | 'run' | 'shared' | 'points';
type Act = (name: string, body: Record<string, unknown>) => Promise<boolean>;

export default function ActivityPanel({ token, seasonId, version }: { token: string; seasonId: string; version?: unknown }) {
  const [view, setView] = useState<ActivityView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>('table');

  const load = useCallback(() => {
    api.fetchActivity(token, seasonId).then(setView).catch((e: Error) => setError(e.message));
  }, [token, seasonId]);
  // `version` changes when the page around this does (a school registered, a competition added).
  useEffect(load, [load, version]);

  const act: Act = async (name, body) => {
    setBusy(true);
    setError(null);
    try {
      await api.activityAction(token, name, body);
      load();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!view) return null;
  return (
    <div className="flex flex-col gap-3">
      {view.status === 'draft' ? (
        <Card className="flex flex-wrap items-center gap-2 p-3">
          <span className="min-w-0 flex-1 text-[14px]">This is a draft. Set it up now; publish it once Chabuka has checked your school.</span>
          {view.canManage ? <Button size="sm" variant="primary" disabled={busy} onClick={() => void act('update', { seasonId, publish: true })}>Publish</Button> : null}
        </Card>
      ) : null}
      <Segmented<Tab>
        label="Activity sections"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'table', label: 'Table' },
          { value: 'events', label: 'Events' },
          { value: 'run', label: 'Run sheet' },
          ...(view.between === 'shared' ? [{ value: 'shared' as const, label: 'Shared houses' }] : []),
          ...(view.canManage ? [{ value: 'points' as const, label: 'Points' }] : []),
        ]}
      />
      <ErrorNote>{error}</ErrorNote>
      {tab === 'table' ? <Board view={view} /> : null}
      {tab === 'events' ? <Events view={view} busy={busy} act={act} error={error} /> : null}
      {tab === 'run' ? <RunSheet token={token} seasonId={seasonId} /> : null}
      {tab === 'shared' ? <Shared view={view} busy={busy} act={act} /> : null}
      {tab === 'points' ? <Points key={view.id} view={view} busy={busy} act={act} /> : null}
    </div>
  );
}

function Events({ view, busy, act, error }: { view: ActivityView; busy: boolean; act: Act; error: string | null }) {
  const [recording, setRecording] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const event = view.events.find((e) => e.id === recording) ?? null;
  return (
    <div className="flex flex-col gap-3">
      <Table view={view} />
      {view.events.length ? (
        <Card>
          {view.events.map((e) => (
            <ListRow
              key={e.id}
              onClick={view.canRecord ? () => setRecording(e.id) : undefined}
              title={e.name}
              sub={[eventDetail(e), e.places.length ? e.places.map((p) => `${ordinal(p.place)} ${p.name}`).join(', ') : 'No result yet'].filter(Boolean).join(' · ')}
              trailing={e.places.length ? <Check size={16} aria-label="Recorded" /> : null}
            />
          ))}
        </Card>
      ) : (
        <p className="m-0 text-[14px] text-muted">No events. Add races and field events here; matches go under Competitions below.</p>
      )}
      {view.canManage ? <Button className="self-start" icon={<Plus size={15} />} onClick={() => setAdding(true)}>Add an event</Button> : null}
      <Sheet open={event !== null} onClose={() => setRecording(null)} title={event?.name ?? ''}>
        {event ? (
          <Record
            key={event.id}
            view={view}
            event={event}
            busy={busy}
            error={error}
            onSave={(places) => void act('events/places', { eventId: event.id, places }).then((ok) => ok && setRecording(null))}
            onRemove={view.canManage ? () => window.confirm(`Delete ${event.name} and its result?`) && void act('events/remove', { eventId: event.id }).then((ok) => ok && setRecording(null)) : undefined}
          />
        ) : null}
      </Sheet>
      <Sheet open={adding} onClose={() => setAdding(false)} title="Add an event">
        {adding ? <AddEvent busy={busy} onAdd={(body) => void act('events', { seasonId: view.id, ...body }).then((ok) => ok && setAdding(false))} /> : null}
      </Sheet>
    </div>
  );
}

type Finish = { unitId: string; place: number; bib: string };

/** Tap the sides in the order they finished. Level finishers can be given the same place. */
function Record({ view, event, busy, error, onSave, onRemove }: {
  view: ActivityView;
  event: ActivityView['events'][number];
  busy: boolean;
  error: string | null;
  onSave: (places: { unitId: string; place: number; bib?: string }[]) => void;
  onRemove?: () => void;
}) {
  const [order, setOrder] = useState<Finish[]>(() => event.places.map((p) => ({ unitId: p.unitId, place: p.place, bib: p.bib ?? '' })));
  const name = (id: string) => view.units.find((u) => u.id === id)?.name ?? '';
  const set = (i: number, patch: Partial<Finish>) => setOrder((cur) => cur.map((f, at) => (at === i ? { ...f, ...patch } : f)));
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-[14px] text-muted">Tap in the order they finished. The same side can be tapped again if it took two places. Bib or lane numbers only, no names.</p>
      <div className="flex flex-wrap gap-2">
        {view.units.map((u) => (
          <Chip key={u.id} onClick={() => setOrder((cur) => [...cur, { unitId: u.id, place: cur.length + 1, bib: '' }])}>{u.name}</Chip>
        ))}
      </div>
      {order.map((f, i) => (
        <div key={i} className="flex items-center gap-2 text-[14px]">
          <input type="number" min={1} max={50} aria-label={`Place for ${name(f.unitId)}`} className={`${fieldCls} h-10 w-16 px-2`} value={f.place} onChange={(e) => set(i, { place: Number(e.target.value) || 1 })} />
          <strong className="min-w-0 flex-1 truncate">{name(f.unitId)}</strong>
          <input inputMode="numeric" aria-label={`Bib or lane for ${name(f.unitId)}`} placeholder="Bib" className={`${fieldCls} h-10 w-20 px-2`} value={f.bib} onChange={(e) => set(i, { bib: e.target.value.replace(/\D/g, '').slice(0, 6) })} />
          <Button size="sm" variant="ghost" aria-label={`Remove ${name(f.unitId)}`} icon={<Trash2 size={15} />} onClick={() => setOrder((cur) => cur.filter((_, at) => at !== i))} />
        </div>
      ))}
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy} onClick={() => onSave(order.map((f) => ({ unitId: f.unitId, place: f.place, ...(f.bib ? { bib: f.bib } : {}) })))}>Save result</Button>
      {onRemove ? <Button variant="ghost" disabled={busy} onClick={onRemove}>Delete this event</Button> : null}
    </div>
  );
}

function AddEvent({ busy, onAdd }: { busy: boolean; onAdd: (body: Record<string, unknown>) => void }) {
  const [name, setName] = useState('');
  const [born, setBorn] = useState('');
  const [sex, setSex] = useState<'any' | 'female' | 'male' | 'mixed'>('any');
  const [relay, setRelay] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <Field label="Event">
        <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="100 m" />
      </Field>
      <Field label="Born in (optional)" hint="Schools are matched by birth year, because grades differ.">
        <input type="number" min={1990} max={2100} className={fieldCls} value={born} onChange={(e) => setBorn(e.target.value)} placeholder="2016" />
      </Field>
      <Segmented<typeof sex> label="Who runs" value={sex} onChange={setSex} options={[{ value: 'any', label: 'Anyone' }, { value: 'female', label: 'Girls' }, { value: 'male', label: 'Boys' }, { value: 'mixed', label: 'Mixed' }]} />
      <label className="flex items-center gap-2 text-[14px]">
        <input type="checkbox" className="h-5 w-5" checked={relay} onChange={(e) => setRelay(e.target.checked)} /> Relay (worth more points)
      </label>
      <Button
        variant="primary"
        disabled={busy || !name.trim()}
        onClick={() => onAdd({ name: name.trim(), relay, bornFrom: born ? Number(born) : null, bornTo: born ? Number(born) : null, sex: sex === 'any' ? null : sex })}
      >
        Add
      </Button>
    </div>
  );
}

function Shared({ view, busy, act }: { view: ActivityView; busy: boolean; act: Act }) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [sports, setSports] = useState<{ id: string; name: string }[]>([]);
  const [sportId, setSportId] = useState('');
  useEffect(() => {
    void loadSports().then(setSports);
  }, []);
  const seasonId = view.id;
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-[14px] text-muted">A shared house joins houses from different schools for this activity. Each school confirms its own.</p>
      {view.canManage ? (
        <div className="flex flex-wrap gap-2">
          <Button variant={view.shared.length ? 'secondary' : 'primary'} disabled={busy} onClick={() => void act('shared/match', { seasonId })}>Pair houses with the same name</Button>
          {view.earlier.map((s) => (
            <Button key={s.id} disabled={busy} onClick={() => void act('shared/copy', { seasonId, fromSeasonId: s.id })}>Copy from {s.name}</Button>
          ))}
        </div>
      ) : null}
      {view.shared.map((s) => (
        <Card key={s.id}>
          <ListRow
            title={s.name}
            sub={s.members.length ? undefined : 'No houses in it yet'}
            trailing={view.canManage ? <Button size="sm" variant="ghost" aria-label={`Delete ${s.name}`} icon={<Trash2 size={15} />} disabled={busy} onClick={() => window.confirm(`Delete the shared house ${s.name}?`) && void act('shared/remove', { seasonId, sharedId: s.id })} /> : null}
          />
          {s.members.map((m) => (
            <ListRow
              key={m.groupId}
              title={`${m.groupName}, ${m.orgName}`}
              sub={m.confirmed ? 'Confirmed' : 'Waiting for the school to confirm'}
              trailing={
                <span className="flex gap-2">
                  {!m.confirmed && m.mine ? (
                    <>
                      <Button size="sm" variant="primary" disabled={busy} onClick={() => void act('shared/confirm', { seasonId, groupId: m.groupId, accept: true })}>Confirm</Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('shared/confirm', { seasonId, groupId: m.groupId, accept: false })}>Decline</Button>
                    </>
                  ) : view.canManage ? (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('shared/remove', { seasonId, sharedId: s.id, groupId: m.groupId })}>Remove</Button>
                  ) : null}
                </span>
              }
            />
          ))}
          {s.teamId ? (
            <ListRow to={`/teams/${s.teamId}`} title="Its mixed team" />
          ) : view.canManage && sportId ? (
            <div className="px-3.5 py-2">
              <Button size="sm" disabled={busy} onClick={() => void act('shared/team', { seasonId, sharedId: s.id, sportId })}>Make its mixed team</Button>
            </div>
          ) : null}
        </Card>
      ))}
      {view.canManage ? (
        <>
          <Field label="Sport for mixed teams (only if you want one)">
            <select className={fieldCls} value={sportId} onChange={(e) => setSportId(e.target.value)}>
              <option value="">None</option>
              {sports.map((s) => (
                <option key={s.id} value={s.id}>{sportLabel(s.name)}</option>
              ))}
            </select>
          </Field>
          <Section title="Pair them yourself">
            {view.free.length ? (
              <div className="flex flex-col gap-1">
                {view.free.map((g) => (
                  <label key={g.groupId} className="flex items-center gap-2 text-[14px]">
                    <input type="checkbox" className="h-5 w-5" checked={picked.includes(g.groupId)} onChange={(e) => setPicked((c) => (e.target.checked ? [...c, g.groupId] : c.filter((x) => x !== g.groupId)))} />
                    {g.name}, {g.orgName}
                  </label>
                ))}
              </div>
            ) : (
              <p className="m-0 text-[14px] text-muted">No houses left to pair. Schools appear here once they register and have added houses.</p>
            )}
            <Field label="Shared house name">
              <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
            </Field>
            <Button className="self-start" disabled={busy || !name.trim()} onClick={() => void act('shared', { seasonId, name: name.trim(), groupIds: picked }).then((ok) => { if (ok) { setName(''); setPicked([]); } })}>Make it</Button>
          </Section>
        </>
      ) : null}
    </div>
  );
}

function Points({ view, busy, act }: { view: ActivityView; busy: boolean; act: Act }) {
  const [win, setWin] = useState(String(view.rules.win));
  const [draw, setDraw] = useState(String(view.rules.draw));
  const [loss, setLoss] = useState(String(view.rules.loss));
  const [places, setPlaces] = useState(view.rules.places.join(', '));
  const [relay, setRelay] = useState(String(view.rules.relayMultiplier));
  const [bestN, setBestN] = useState(view.rules.bestN ? String(view.rules.bestN) : '');
  const [perHead, setPerHead] = useState(view.rules.perHead);
  const list = places.split(/[,\s]+/).filter(Boolean).map(Number);
  const number = (label: string, value: string, set: (v: string) => void) => (
    <Field label={label}>
      <input type="number" min={0} className={fieldCls} value={value} onChange={(e) => set(e.target.value)} />
    </Field>
  );
  const publicUrl = `${window.location.origin}/a/${view.id}`;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-3 gap-2">
        {number('Win', win, setWin)}
        {number('Draw', draw, setDraw)}
        {number('Loss', loss, setLoss)}
      </div>
      <Field label="Points for 1st, 2nd, 3rd and so on">
        <input className={fieldCls} value={places} onChange={(e) => setPlaces(e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        {number('Relays count this many times', relay, setRelay)}
        {number('Only the best (blank = all)', bestN, setBestN)}
      </div>
      <label className="flex items-center gap-2 text-[14px]">
        <input type="checkbox" className="h-5 w-5" checked={perHead} onChange={(e) => setPerHead(e.target.checked)} /> Rank by points for each pupil, so a small side can win
      </label>
      {view.between === 'houses' && view.sets.length > 1 ? (
        <Field label="Which houses compete">
          <select className={fieldCls} value={view.setId ?? ''} onChange={(e) => e.target.value && void act('update', { seasonId: view.id, setId: e.target.value })}>
            {view.sets.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </Field>
      ) : null}
      <Button
        variant="primary"
        disabled={busy || !list.length || list.some((n) => !Number.isFinite(n))}
        onClick={() => void act('update', { seasonId: view.id, rules: { win: Number(win) || 0, draw: Number(draw) || 0, loss: Number(loss) || 0, places: list, relayMultiplier: Number(relay) || 1, bestN: Number(bestN) || null, perHead } })}
      >
        Save points
      </Button>
      {view.canManage ? (
        <Section title="Chabuka TV">
          <p className="m-0 text-[13px] text-muted">A screen for families and supporters, with your sponsors, and links for the people keeping score.</p>
          <Link to={`/broadcast/${view.id}`} className="btn self-start"><Tv size={15} /> Set up the broadcast</Link>
        </Section>
      ) : null}
      <Section title="Public page">
        <label className="flex items-center gap-2 text-[14px]">
          <input type="checkbox" className="h-5 w-5" checked={view.isPublic} disabled={busy} onChange={(e) => void act('update', { seasonId: view.id, isPublic: e.target.checked })} /> Anyone with the link can see the table and results (never pupils' names)
        </label>
        {view.isPublic ? (
          <div className="flex flex-wrap gap-2">
            <Link to={`/a/${view.id}`} className="btn"><ExternalLink size={15} /> Open</Link>
            <Link to={`/a/${view.id}?view=tv`} className="btn"><Tv size={15} /> TV view</Link>
            <Link to={`/a/${view.id}?view=print`} className="btn"><Printer size={15} /> Print</Link>
            <Button onClick={() => void navigator.clipboard?.writeText(publicUrl)}>Copy link</Button>
          </div>
        ) : (
          <Badge tone="muted">Private: only staff of the schools taking part</Badge>
        )}
      </Section>
    </div>
  );
}
