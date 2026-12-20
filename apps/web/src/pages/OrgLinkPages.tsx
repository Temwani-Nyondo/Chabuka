import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Button, Card, ErrorNote, PageHeader } from '../components/ui';
import { fieldCls } from '../components/CompetitionForms';
import * as api from '../lib/orgs';
import JoinGate from '../components/JoinGate';

// Links that organisations send: a staff invite (join as coach, admin or director) and a pupil's parent link
// (a parent or guardian links to their child on the school's roster).

const closedText = (state: string) =>
  state === 'expired' ? 'This link expired. Ask for a new one.' : state === 'used' ? 'This link was already used.' : 'This link was not found.';

export function StaffJoinPage() {
  const { code = '' } = useParams();
  const { session } = useAuth();
  const navigate = useNavigate();
  const [p, setP] = useState<Awaited<ReturnType<typeof api.staffInvitePreview>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.staffInvitePreview(code).then(setP).catch((e: Error) => setError(e.message));
  }, [code]);
  const roleText = p?.role === 'admin' ? 'an admin' : p?.role ? `a ${p.role}` : 'staff';
  const join = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.claimStaffInvite(session?.access_token ?? '', code);
      navigate(`/orgs/${r.orgId}`, { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not join.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <JoinGate
      title={p?.orgName ? `${p.orgName} invited you to join as ${roleText}` : 'Join the staff'}
      loading={!p && !error}
      closed={error ?? (p && p.state !== 'open' ? closedText(p.state) : null)}
      details={
        <>
          <p className="m-0">
            {p?.role === 'coach'
              ? 'Coaches run teams and squads: line-ups, fixtures and results.'
              : p?.role === 'admin'
                ? 'Admins look after the roster and parent links.'
                : 'Directors run everything, including the staff.'}
          </p>
          <p className="m-0 text-muted">Staff are adults. You sign up as yourself; nothing is posted for you.</p>
        </>
      }
    >
    <div className="mx-auto flex max-w-md flex-col gap-4 px-4 pt-4">
      <PageHeader title="Join the staff" />
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {p && p.state !== 'open' ? <ErrorNote>{closedText(p.state)}</ErrorNote> : null}
      {p?.state === 'open' ? (
        <Card>
          <p className="text-[15px]">
            Join <strong>{p.orgName}</strong> as {p.role === 'admin' ? 'an admin' : `a ${p.role}`}.
          </p>
          <Button className="mt-3" variant="primary" disabled={busy} onClick={() => void join()}>
            Join
          </Button>
        </Card>
      ) : null}
    </div>
    </JoinGate>
  );
}

export function RosterClaimPage() {
  const { code = '' } = useParams();
  const { session } = useAuth();
  const navigate = useNavigate();
  const [p, setP] = useState<Awaited<ReturnType<typeof api.rosterClaimPreview>> | null>(null);
  const [birthDate, setBirthDate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Signed in, the preview includes the child's first name; signed out it names the school only.
  useEffect(() => {
    api.rosterClaimPreview(code, session?.access_token ?? null).then(setP).catch((e: Error) => setError(e.message));
  }, [code, session?.access_token]);
  const claim = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.claimRoster(session?.access_token ?? '', code, birthDate);
      navigate('/family', { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not link your child.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <JoinGate
      title={p?.orgName ? `${p.orgName} sent you a parent link` : 'Link your child'}
      loading={!p && !error}
      closed={error ?? (p && p.state !== 'open' ? closedText(p.state) : null)}
      details={
        <>
          <p className="m-0">
            Your child is on {p?.orgName ?? 'the school'}&apos;s team list. As their parent or guardian you&apos;ll see their teams and games, answer for
            them, and choose what others can see.
          </p>
          <p className="m-0 text-muted">Sign up as yourself, the parent. You&apos;ll confirm your child&apos;s date of birth next.</p>
        </>
      }
    >
    <div className="mx-auto flex max-w-md flex-col gap-4 px-4 pt-4">
      <PageHeader title="Link your child" />
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {p && p.state !== 'open' ? <ErrorNote>{closedText(p.state)}</ErrorNote> : null}
      {p?.state === 'open' ? (
        <Card>
          <p className="text-[15px]">
            <strong>{p.orgName}</strong> added <strong>{p.childFirstName}</strong> to Chabuka for school sport. As their parent or guardian you'll see their
            teams and games, answer for them, and choose what others can see.
          </p>
          <label className="mt-3 flex flex-col gap-1.5 text-[14px] font-semibold">
            Confirm {p.childFirstName}'s date of birth
            <input className={fieldCls} type="date" value={birthDate} onChange={(e) => setBirthDate(e.target.value)} />
          </label>
          <Button className="mt-3" variant="primary" disabled={busy || !birthDate} onClick={() => void claim()}>
            I'm {p.childFirstName}'s parent or guardian
          </Button>
        </Card>
      ) : null}
    </div>
    </JoinGate>
  );
}
