import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { Sport } from '@chabuka/shared';
import type { OrgView, GroupsView } from '../../lib/orgs';
import { WEEK, WEEKDAYS, type AwardsView, type CalendarView, type DutiesView, type TimetableView } from '../../lib/school';
import { fetchSports } from '../../lib/matches';
import { longDay } from '../../lib/venueBooking';
import { Field, fieldCls } from '../CompetitionForms';
import { sportLabel } from '../GameCard';
import { Button, Card, EmptyState, ErrorNote, ListRow, Section, Segmented, Skeleton } from '../ui';
import { useSchool } from './useSchool';

// A school's sport year, for its staff: the sports it runs, one calendar, the P.E. timetable, duties and awards.

const Loading = ({ error }: { error: string | null }) => (error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-40" />);
const Remove = ({ label, onClick, busy }: { label: string; onClick: () => void; busy: boolean }) => (
  <button type="button" aria-label={label} disabled={busy} className="flex h-9 w-9 items-center justify-center rounded-lg text-muted hover:bg-surface-2" onClick={() => window.confirm(`${label}?`) && onClick()}>
    <Trash2 size={16} />
  </button>
);

export function OurSports({ view, groups, sports, onTeams }: { view: OrgView; groups: GroupsView | null; sports: Sport[]; onTeams: () => void }) {
  const ids = [...new Set([...(groups?.sportIds ?? []), ...view.teams.map((t) => t.sportId)])];
  const manage = view.role === 'director' || view.role === 'admin';
  return (
    <div className="flex flex-col gap-3">
      {!ids.length ? <EmptyState title="No sports yet" body={manage ? 'Add the sports you offer in Set-up, or make a team.' : 'Your director adds them.'} /> : null}
      {ids.map((id) => {
        const sport = sports.find((s) => s.id === id);
        const teams = view.teams.filter((t) => t.sportId === id);
        const leads = view.staff.filter((s) => s.sportIds?.includes(id)).map((s) => s.name);
        const circle = view.circles?.find((c) => c.sportId === id);
        return (
          <Card key={id}>
            <ListRow title={sport ? sportLabel(sport.name) : 'Sport'} sub={leads.length ? `Lead: ${leads.join(', ')}` : 'No lead yet'} />
            {teams.map((t) => (
              <ListRow key={t.id} to={`/teams/${t.id}`} title={t.name} sub={`${t.squad.length} in squad`} chevron />
            ))}
            {circle ? <ListRow to={`/circles/${circle.id}`} title="Circle" sub={circle.name} chevron /> : null}
          </Card>
        );
      })}
      <Button className="self-start" onClick={onTeams}>All teams</Button>
    </div>
  );
}

export function SchoolCalendar({ token, orgId, onOpen }: { token: string; orgId: string; onOpen: (tab: 'timetable' | 'duties') => void }) {
  const { data, error } = useSchool<CalendarView>(token, `/api/orgs/${orgId}/calendar`);
  if (!data) return <Loading error={error} />;
  const days = [...new Set(data.items.map((i) => i.date))];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => onOpen('timetable')}>P.E. timetable</Button>
        <Button size="sm" onClick={() => onOpen('duties')}>Duty rota</Button>
      </div>
      {!days.length ? <EmptyState title="Nothing coming up" body="Games, sports days and duties show here as they are added." /> : null}
      {days.map((d) => (
        <Section key={d} title={d === data.today ? 'Today' : longDay(d)}>
          <Card>
            {data.items.filter((i) => i.date === d).map((i) => (
              <ListRow
                key={`${i.kind}-${i.id}`}
                to={i.kind === 'game' ? `/match/fixture/${i.id}` : i.kind === 'activity' ? `/seasons/${i.id}` : undefined}
                title={i.title}
                sub={[i.kind === 'duty' ? 'Duty' : i.kind === 'activity' ? 'Activity' : 'Game', i.detail].filter(Boolean).join(' · ')}
                trailing={i.time ? <span className="tnum text-[14px] text-muted">{i.time}</span> : null}
              />
            ))}
          </Card>
        </Section>
      ))}
    </div>
  );
}

export function Timetable({ token, orgId }: { token: string; orgId: string }) {
  const { data, error, busy, save } = useSchool<TimetableView>(token, `/api/orgs/${orgId}/timetable`);
  const [weekday, setWeekday] = useState(1);
  const [starts, setStarts] = useState('');
  const [ends, setEnds] = useState('');
  const [className, setClassName] = useState('');
  const [spaceId, setSpaceId] = useState('');
  const [teacher, setTeacher] = useState('');
  if (!data) return <Loading error={error} />;
  return (
    <div className="flex flex-col gap-3">
      {!data.lessons.length ? <EmptyState title="No P.E. lessons yet" body={data.canManage ? 'Add each class, its day and time, and where it is.' : 'Your director or admin adds them.'} /> : null}
      {WEEK.filter((d) => data.lessons.some((l) => l.weekday === d)).map((d) => (
        <Section key={d} title={WEEKDAYS[d]!}>
          <Card>
            {data.lessons.filter((l) => l.weekday === d).map((l) => (
              <ListRow
                key={l.id}
                title={`${l.starts} to ${l.ends}  ${l.className}`}
                sub={[l.space, l.teacher].filter(Boolean).join(' · ') || undefined}
                trailing={data.canManage ? <Remove label={`Remove ${l.className}`} busy={busy} onClick={() => void save('/api/orgs/timetable/remove', { orgId, lessonId: l.id })} /> : null}
              />
            ))}
          </Card>
        </Section>
      ))}
      <ErrorNote>{error}</ErrorNote>
      {data.canManage ? (
        <Card className="flex flex-col gap-2.5 p-4">
          <strong className="text-[15px]">Add a lesson</strong>
          <Field label="Day">
            <select className={fieldCls} value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
              {WEEK.map((d) => <option key={d} value={d}>{WEEKDAYS[d]}</option>)}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Starts"><input className={fieldCls} type="time" value={starts} onChange={(e) => setStarts(e.target.value)} /></Field>
            <Field label="Ends"><input className={fieldCls} type="time" value={ends} onChange={(e) => setEnds(e.target.value)} /></Field>
          </div>
          <Field label="Class"><input className={fieldCls} value={className} maxLength={40} onChange={(e) => setClassName(e.target.value)} placeholder="Grade 5 Blue" /></Field>
          {data.spaces.length ? (
            <Field label="Where (optional)">
              <select className={fieldCls} value={spaceId} onChange={(e) => setSpaceId(e.target.value)}>
                <option value="">Not said</option>
                {data.spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Field>
          ) : null}
          <Field label="Teacher (optional)"><input className={fieldCls} value={teacher} maxLength={60} onChange={(e) => setTeacher(e.target.value)} /></Field>
          <Button
            variant="primary"
            className="self-start"
            disabled={busy || !starts || !ends || !className.trim()}
            onClick={() => void save('/api/orgs/timetable', { orgId, weekday, starts, ends, className, spaceId: spaceId || null, teacher: teacher || undefined }).then((ok) => ok && setClassName(''))}
          >
            Add
          </Button>
        </Card>
      ) : null}
    </div>
  );
}

export function Duties({ token, orgId }: { token: string; orgId: string }) {
  const { data, error, busy, save } = useSchool<DutiesView>(token, `/api/orgs/${orgId}/duties`);
  const [staffUserId, setStaff] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [what, setWhat] = useState('');
  const [place, setPlace] = useState('');
  if (!data) return <Loading error={error} />;
  return (
    <div className="flex flex-col gap-3">
      {!data.duties.length ? <EmptyState title="No duties coming up" body={data.canManage ? 'Put your staff on duty: gate, first aid, the bus.' : 'Your director or admin adds them.'} /> : null}
      {data.duties.length ? (
        <Card>
          {data.duties.map((d) => (
            <ListRow
              key={d.id}
              title={`${d.what}${d.mine ? ' (you)' : ''}`}
              sub={[longDay(d.date), d.time, d.name, d.place].filter(Boolean).join(' · ')}
              trailing={data.canManage ? <Remove label={`Remove ${d.what}`} busy={busy} onClick={() => void save('/api/orgs/duties/remove', { orgId, dutyId: d.id })} /> : null}
            />
          ))}
        </Card>
      ) : null}
      <ErrorNote>{error}</ErrorNote>
      {data.canManage ? (
        <Card className="flex flex-col gap-2.5 p-4">
          <strong className="text-[15px]">Add a duty</strong>
          <Field label="Who">
            <select className={fieldCls} value={staffUserId} onChange={(e) => setStaff(e.target.value)}>
              <option value="">Choose…</option>
              {data.staff.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="What"><input className={fieldCls} value={what} maxLength={100} onChange={(e) => setWhat(e.target.value)} placeholder="Gate duty" /></Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Date"><input className={fieldCls} type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field label="Time (optional)"><input className={fieldCls} type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
          </div>
          <Field label="Where (optional)"><input className={fieldCls} value={place} maxLength={60} onChange={(e) => setPlace(e.target.value)} /></Field>
          <Button
            variant="primary"
            className="self-start"
            disabled={busy || !staffUserId || !date || what.trim().length < 2}
            onClick={() => void save('/api/orgs/duties', { orgId, staffUserId, date, time: time || undefined, what, place: place || undefined }).then((ok) => ok && setWhat(''))}
          >
            Add
          </Button>
        </Card>
      ) : null}
    </div>
  );
}

export function Awards({ token, view }: { token: string; view: OrgView }) {
  const orgId = view.org.id;
  const { data, error, busy, save } = useSchool<AwardsView>(token, `/api/orgs/${orgId}/awards`);
  const [sports, setSports] = useState<Sport[]>([]);
  const [to, setTo] = useState<'person' | 'team'>('person');
  const [name, setName] = useState('');
  const [who, setWho] = useState('');
  const [sportId, setSport] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    fetchSports().then(setSports).catch(() => setSports([]));
  }, []);
  if (!data) return <Loading error={error} />;
  const offered = data.mySports ? sports.filter((s) => data.mySports!.includes(s.id)) : sports;
  return (
    <div className="flex flex-col gap-3">
      {!data.awards.length ? <EmptyState title="No awards yet" body="Player of the term, most improved, team of the year." /> : null}
      {data.awards.length ? (
        <Card>
          {data.awards.map((a) => (
            <ListRow
              key={a.id}
              title={`${a.name}: ${a.to}`}
              sub={[a.sport ? sportLabel(a.sport) : null, a.term].filter(Boolean).join(' · ') || undefined}
              trailing={data.canManage ? <Remove label={`Remove ${a.name}`} busy={busy} onClick={() => void save('/api/orgs/awards/remove', { orgId, awardId: a.id })} /> : null}
            />
          ))}
        </Card>
      ) : null}
      <ErrorNote>{error}</ErrorNote>
      {data.canManage ? (
        <Card className="flex flex-col gap-2.5 p-4">
          <strong className="text-[15px]">Give an award</strong>
          <Field label="Award"><input className={fieldCls} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Player of the term" /></Field>
          <Segmented<'person' | 'team'> label="To" value={to} onChange={(v) => { setTo(v); setWho(''); }} options={[{ value: 'person', label: 'A person' }, { value: 'team', label: 'A team' }]} />
          <Field label="Who">
            <select className={fieldCls} value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="">Choose…</option>
              {to === 'person'
                ? view.players.filter((p) => p.status !== 'left').map((p) => <option key={p.playerId} value={p.playerId}>{p.name}</option>)
                : view.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <Field label={data.mySports ? 'Sport' : 'Sport (optional)'}>
            <select className={fieldCls} value={sportId} onChange={(e) => setSport(e.target.value)}>
              <option value="">{data.mySports ? 'Choose…' : 'Not for one sport'}</option>
              {offered.map((s) => <option key={s.id} value={s.id}>{sportLabel(s.name)}</option>)}
            </select>
          </Field>
          <Field label="Term or year (optional)"><input className={fieldCls} value={term} maxLength={40} onChange={(e) => setTerm(e.target.value)} placeholder="Term 1, 2027" /></Field>
          <Button
            variant="primary"
            className="self-start"
            disabled={busy || name.trim().length < 2 || !who || (!!data.mySports && !sportId)}
            onClick={() => void save('/api/orgs/awards', { orgId, name, sportId: sportId || null, term: term || undefined, ...(to === 'person' ? { playerId: who } : { teamId: who }) }).then((ok) => ok && setWho(''))}
          >
            Give it
          </Button>
        </Card>
      ) : null}
    </div>
  );
}
