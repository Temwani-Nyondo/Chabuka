import { useState } from 'react';
import ServiceFeeNote from '../ServiceFeeNote';
import { formatMoney } from '@chabuka/shared';
import BookPitch from '../school/BookPitch';
import PlacePin, { type Pinned } from '../PlacePin';
import TicketAccountCard from '../TicketAccountCard';
import { Field, fieldCls } from '../CompetitionForms';
import { AUDIENCE_LABEL, WEEK, WEEKDAYS, type FormerStudents, type GroundsView } from '../../lib/school';
import { longDay } from '../../lib/venueBooking';
import { Badge, Button, Card, Chip, EmptyState, ErrorNote, ListRow, Section, Segmented, Skeleton } from '../ui';
import { useSchool } from './useSchool';

// The school's own courts, pitches and pool, closed to outsiders unless it opens hours; and its former students.

type Space = GroundsView['spaces'][number];

export function Grounds({ token, orgId, isSchool }: { token: string; orgId: string; isSchool: boolean }) {
  const { data, error, busy, save } = useSchool<GroundsView>(token, `/api/orgs/${orgId}/grounds`);
  const [editing, setEditing] = useState<string | null>(null);
  const [booking, setBooking] = useState(false);
  const money = (n: number, currency: string | null) => (currency ? formatMoney(n, currency) : String(n));
  if (!data) return error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-40" />;
  const opening = (s: Space) => (s.days.length ? `Outsiders: ${s.days.map((d) => WEEKDAYS[d]!.slice(0, 3)).join(', ')} ${s.from} to ${s.to} · ${s.audiences.map((a) => AUDIENCE_LABEL[a]).join(', ')} · ${s.price ? `${money(s.price, s.currency)} an hour` : 'Free'}` : 'Closed to outsiders');
  const waiting = data.requests.filter((r) => r.status === 'pending');
  const agreed = data.requests.filter((r) => r.status === 'approved');
  return (
    <div className="flex flex-col gap-3">
      <ErrorNote>{error}</ErrorNote>
      {waiting.length ? (
        <Section title="Asking to use a space">
          {waiting.map((r) => (
            <Card key={r.id} className="flex flex-col gap-2 p-3.5">
              <span className="text-[14px]">
                <strong>{r.by}</strong> asks for {r.space}, {longDay(r.date)}, {r.from} to {r.to}{r.amount ? `, ${money(r.amount, r.currency)}` : ''}.<br />
                <span className="text-muted">Adult there: {r.responsible}{r.note ? `. ${r.note}` : ''}</span>
              </span>
              <span className="flex gap-2">
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void save('/api/spaces/decide', { requestId: r.id, approve: true })}>Approve</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save('/api/spaces/decide', { requestId: r.id, approve: false })}>Decline</Button>
              </span>
            </Card>
          ))}
        </Section>
      ) : null}
      {agreed.length ? (
        <Section title="Agreed">
          <Card>
            {agreed.map((r) => (
              <ListRow
                key={r.id}
                title={`${r.space} · ${longDay(r.date)}`}
                sub={[`${r.from} to ${r.to}`, r.forWhom ?? r.by, r.amount ? (r.paid >= r.amount ? 'Paid' : `${money(r.amount - r.paid, r.currency)} not paid yet`) : null].filter(Boolean).join(' · ')}
                trailing={<Button size="sm" variant="ghost" disabled={busy} onClick={() => window.confirm(`Cancel ${r.forWhom ?? r.by}'s booking?${r.paid > 0 ? ' They have paid: refund them from your WaitApp account.' : ''}`) && void save('/api/spaces/decide', { requestId: r.id, approve: false })}>Cancel</Button>}
              />
            ))}
          </Card>
        </Section>
      ) : null}
      {data.spaces.length && (data.canManage || data.teams.length) ? (
        booking ? (
          <Card className="p-4">
            <BookPitch spaces={data.spaces} teams={data.teams} withClass busy={busy} onCancel={() => setBooking(false)} onBook={(body) => void save('/api/spaces/book', body).then((ok) => ok && setBooking(false))} />
          </Card>
        ) : (
          <Button variant="primary" className="self-start" onClick={() => setBooking(true)}>Book for a class or team</Button>
        )
      ) : null}
      {data.canManage ? <SchoolPlace place={data.place} busy={busy} onSave={(p) => void save('/api/orgs/place', { orgId, ...p })} /> : null}
      {data.canManage ? <TicketAccountCard token={token} kind="org" id={orgId} name="this" /> : null}
      {data.canManage && isSchool ? (
        <Card className="flex flex-col gap-2 p-3.5">
          <Segmented<'primary' | 'secondary' | ''> label="School level" value={data.level ?? ''} onChange={(v) => v && void save('/api/orgs/level', { orgId, level: v })} options={[{ value: 'primary', label: 'Primary' }, { value: 'secondary', label: 'Secondary' }]} />
          <p className="m-0 text-[13px] text-muted">A primary school can only open its grounds to outsiders on weekends.</p>
        </Card>
      ) : null}
      {!data.spaces.length ? <EmptyState title="No spaces listed" body={data.canManage ? 'List your courts, pitches and pool. They stay closed to outsiders unless you open hours.' : 'Your director or admin lists them.'} /> : null}
      {data.spaces.map((s) =>
        editing === s.id ? (
          <SpaceForm key={s.id} space={s} busy={busy} primary={data.level === 'primary'} onCancel={() => setEditing(null)} onSave={(body) => void save('/api/orgs/spaces', { orgId, spaceId: s.id, ...body }).then((ok) => ok && setEditing(null))} onRemove={() => window.confirm(`Remove ${s.name}?`) && void save('/api/orgs/spaces/remove', { orgId, spaceId: s.id })} />
        ) : (
          <Card key={s.id}>
            <ListRow title={s.name} sub={opening(s)} trailing={data.canManage ? <Button size="sm" onClick={() => setEditing(s.id)}>Change</Button> : null} />
          </Card>
        ),
      )}
      {data.canManage ? (
        editing === 'new' ? (
          <SpaceForm busy={busy} primary={data.level === 'primary'} onCancel={() => setEditing(null)} onSave={(body) => void save('/api/orgs/spaces', { orgId, ...body }).then((ok) => ok && setEditing(null))} />
        ) : (
          <Button className="self-start" onClick={() => setEditing('new')}>Add a space</Button>
        )
      ) : null}
    </div>
  );
}

function SchoolPlace({ place, busy, onSave }: { place: Pinned; busy: boolean; onSave: (place: Pinned) => void }) {
  const [value, setValue] = useState(place);
  const changed = value.location !== place.location || value.lat !== place.lat || value.lng !== place.lng;
  return (
    <Card className="flex flex-col gap-2 p-3.5">
      <PlacePin label="Where the grounds are" value={value} onChange={setValue} />
      {changed ? <Button variant="primary" size="sm" className="self-start" disabled={busy} onClick={() => onSave(value)}>Save the place</Button> : null}
    </Card>
  );
}

function SpaceForm({ space, busy, primary, onSave, onCancel, onRemove }: { space?: Space; busy: boolean; primary: boolean; onSave: (body: Record<string, unknown>) => void; onCancel: () => void; onRemove?: () => void }) {
  const [name, setName] = useState(space?.name ?? '');
  const [days, setDays] = useState<number[]>(space?.days ?? []);
  const [from, setFrom] = useState(space?.from ?? '');
  const [to, setTo] = useState(space?.to ?? '');
  const [audiences, setAudiences] = useState<string[]>(space?.audiences ?? []);
  const [price, setPrice] = useState(space?.price ? String(space.price) : '');
  const flip = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);
  return (
    <Card className="flex flex-col gap-3 p-4">
      <Field label="Name"><input className={fieldCls} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Main field" /></Field>
      <div>
        <p className="m-0 mb-1.5 text-[14px] font-semibold">Open to outsiders on</p>
        <div className="flex flex-wrap gap-1.5">
          {WEEK.filter((d) => !primary || d === 0 || d === 6).map((d) => (
            <Chip key={d} on={days.includes(d)} onClick={() => setDays(flip(days, d))}>{WEEKDAYS[d]!.slice(0, 3)}</Chip>
          ))}
        </div>
        <p className="m-0 mt-1.5 text-[13px] text-muted">Pick no day to keep it closed. Closed spaces are not shown to anyone outside.</p>
      </div>
      {days.length ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Field label="From"><input className={fieldCls} type="time" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="To"><input className={fieldCls} type="time" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
          <div>
            <p className="m-0 mb-1.5 text-[14px] font-semibold">Who may ask</p>
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(AUDIENCE_LABEL).map(([id, label]) => (
                <Chip key={id} on={audiences.includes(id)} onClick={() => setAudiences(flip(audiences, id))}>{label}</Chip>
              ))}
            </div>
          </div>
          <Field label="Price per hour for outsiders (leave empty if free)"><input className={fieldCls} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
          <p className="m-0 text-[13px] text-muted">Each request waits for your yes. With a price, they pay on WaitApp after you say yes, into your account, less the service fee. Your own classes and teams book free.</p>
          <ServiceFeeNote />
        </>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy || !name.trim()} onClick={() => onSave({ name, days, from: from || null, to: to || null, audiences, price: Number(price) > 0 ? Number(price) : null })}>Save</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        {onRemove ? <Button variant="ghost" disabled={busy} onClick={onRemove}>Remove</Button> : null}
      </div>
    </Card>
  );
}

export function FormerStudentsList({ token, orgId }: { token: string; orgId: string }) {
  const { data, error, busy, save } = useSchool<FormerStudents>(token, `/api/orgs/${orgId}/former-students`);
  if (!data) return error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-40" />;
  const decide = (userId: string, approve: boolean) => void save('/api/orgs/former-students/decide', { orgId, userId, approve });
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-[14px] text-muted">Adults who went here. Approving one shows them no pupil, roster or staff screen. They ask from your public page.</p>
      <ErrorNote>{error}</ErrorNote>
      {!data.alumni.length ? <EmptyState title="Nobody yet" body="Share your public page with former students." /> : null}
      {data.alumni.length ? (
        <Card>
          {data.alumni.map((a) => (
            <ListRow
              key={a.userId}
              title={a.nameAtSchool}
              sub={[`Left ${a.yearLeft}`, a.note].filter(Boolean).join(' · ')}
              trailing={
                a.status === 'pending' ? (
                  <span className="flex gap-1">
                    <Button size="sm" variant="primary" disabled={busy} onClick={() => decide(a.userId, true)}>Approve</Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide(a.userId, false)}>Decline</Button>
                  </span>
                ) : (
                  <span className="flex items-center gap-1">
                    <Badge tone="brand">Approved</Badge>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => window.confirm(`Remove ${a.nameAtSchool}?`) && decide(a.userId, false)}>Remove</Button>
                  </span>
                )
              }
            />
          ))}
        </Card>
      ) : null}
    </div>
  );
}
