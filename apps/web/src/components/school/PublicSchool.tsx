import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { formatMoney } from '@chabuka/shared';
import { Field, fieldCls } from '../CompetitionForms';
import { stashPendingNext } from '../../lib/pendingInvite';
import { AUDIENCE_LABEL, WEEKDAYS, schoolGet, schoolPost, type MySpaceRequests, type OpenSpaces } from '../../lib/school';
import { longDay } from '../../lib/venueBooking';
import { directionsTo } from '../../lib/directions';
import { Button, Card, ErrorNote, Section } from '../ui';

// On a school's public page: grounds it has opened to outsiders, and "I went here".

function useSignIn() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  return () => {
    stashPendingNext(pathname);
    navigate('/login', { state: { from: pathname } });
  };
}

export function OpenGrounds({ token, orgId }: { token: string; orgId: string }) {
  const [data, setData] = useState<OpenSpaces | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  useEffect(() => {
    schoolGet<OpenSpaces>(`/api/public/orgs/${orgId}/spaces`, null).then(setData).catch(() => setData(null));
  }, [orgId]);
  const signIn = useSignIn();
  const [mine, setMine] = useState<MySpaceRequests['requests']>([]);
  const loadMine = useCallback(() => {
    if (!token) return setMine([]);
    schoolGet<MySpaceRequests>(`/api/orgs/${orgId}/my-space-requests`, token).then((r) => setMine(r.requests)).catch(() => setMine([]));
  }, [token, orgId]);
  useEffect(loadMine, [loadMine]);
  if (!data?.spaces.length && !mine.length) return null;
  return (
    <Section title="Grounds you can ask for">
      {data?.place?.location || directionsTo(data?.place?.lat, data?.place?.lng) ? (
        <p className="m-0 mb-2 text-[14px] text-muted">
          {data?.place?.location}{' '}
          {directionsTo(data?.place?.lat, data?.place?.lng) ? <a className="font-semibold text-brand-text" href={directionsTo(data?.place?.lat, data?.place?.lng)!} target="_blank" rel="noreferrer">Directions</a> : null}
        </p>
      ) : null}
      {mine.map((r) => (
        <Card key={r.id} className="mb-2 flex flex-wrap items-center gap-2 p-4">
          <span className="min-w-0 flex-1 text-[14px]">
            <strong className="block">{r.space}, {longDay(r.date)}, {r.from} to {r.to}</strong>
            <span className="block text-muted">
              {r.status === 'pending' ? 'Waiting for the school' : r.status === 'declined' ? 'Not agreed' : 'Agreed'}
              {r.amount && r.status !== 'declined' ? ` · ${r.paid >= r.amount ? 'paid' : formatMoney(r.amount, r.currency ?? 'ZMW')}` : ''}
            </span>
          </span>
          {r.payUrl ? <a className="btn-link text-[14px] font-semibold text-brand-text" href={r.payUrl} target="_blank" rel="noreferrer">Pay on WaitApp</a> : null}
        </Card>
      ))}
      {data?.spaces.map((s) => (
        <Card key={s.id} className="mb-2 flex flex-col gap-2 p-4">
          <div>
            <strong className="block text-[15px]">{s.name}</strong>
            <span className="block text-[13px] text-muted">
              {s.days.map((d) => WEEKDAYS[d]).join(', ')}, {s.from} to {s.to}. For: {s.audiences.map((a) => AUDIENCE_LABEL[a]!.toLowerCase()).join(', ')}.{s.price ? ` ${formatMoney(s.price, s.currency ?? 'ZMW')} an hour, paid after the school says yes.` : ' Free.'}
            </span>
            {s.taken.length ? <span className="block text-[13px] text-muted">Taken: {s.taken.map((t) => `${longDay(t.date)} ${t.from} to ${t.to}`).join('; ')}</span> : null}
          </div>
          {asking === s.id && token ? (
            <Ask token={token} spaceId={s.id} onDone={() => { setAsking(null); loadMine(); }} onSent={loadMine} />
          ) : (
            <Button size="sm" className="self-start" onClick={() => (token ? setAsking(s.id) : signIn())}>Ask to use it</Button>
          )}
        </Card>
      ))}
    </Section>
  );
}

function Ask({ token, spaceId, onDone, onSent }: { token: string; spaceId: string; onDone: () => void; onSent: () => void }) {
  const [date, setDate] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [responsibleName, setName] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  if (sent) return <p className="m-0 text-[14px]">Sent. The school answers, and you get a notification either way.</p>;
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await schoolPost('/api/spaces/request', token, { spaceId, date, from, to, responsibleName, note: note || undefined });
      setSent(true);
      onSent();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2.5">
      <Field label="Date"><input className={fieldCls} type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="From"><input className={fieldCls} type="time" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input className={fieldCls} type="time" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      <Field label="Adult who will be there"><input className={fieldCls} value={responsibleName} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="What it is for (optional)"><input className={fieldCls} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></Field>
      <ErrorNote>{error}</ErrorNote>
      <div className="flex gap-2">
        <Button variant="primary" disabled={busy || !date || !from || !to || responsibleName.trim().length < 2} onClick={() => void send()}>Send</Button>
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

export function FormerStudentCard({ token, orgId, orgName }: { token: string; orgId: string; orgName: string }) {
  const [status, setStatus] = useState<string | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [nameAtSchool, setName] = useState('');
  const [yearLeft, setYear] = useState('');
  const [error, setError] = useState<string | null>(null);
  const signIn = useSignIn();
  const load = useCallback(() => {
    if (!token) return setStatus(null);
    schoolGet<{ status: string | null }>(`/api/orgs/${orgId}/former-students/me`, token).then((r) => setStatus(r.status)).catch(() => setStatus(null));
  }, [token, orgId]);
  useEffect(load, [load]);
  if (status === undefined || status === 'declined') return null;
  if (status === 'approved') return <p className="m-0 text-[14px] font-semibold text-brand-text">You are listed as a former student of {orgName}.</p>;
  if (status === 'pending') return <p className="m-0 text-[14px] text-muted">{orgName} is checking that you went there.</p>;
  if (!open) {
    return <Button size="sm" variant="ghost" className="self-start" onClick={() => (token ? setOpen(true) : signIn())}>I went here</Button>;
  }
  const send = () =>
    schoolPost('/api/orgs/former-students', token, { orgId, nameAtSchool, yearLeft: Number(yearLeft) })
      .then(load)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'That did not work.'));
  return (
    <Card className="flex flex-col gap-2.5 p-4">
      <Field label="Your name when you were there"><input className={fieldCls} value={nameAtSchool} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Year you left"><input className={fieldCls} inputMode="numeric" value={yearLeft} maxLength={4} onChange={(e) => setYear(e.target.value)} /></Field>
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" className="self-start" disabled={nameAtSchool.trim().length < 2 || yearLeft.length !== 4} onClick={() => void send()}>Ask the school to add me</Button>
    </Card>
  );
}
