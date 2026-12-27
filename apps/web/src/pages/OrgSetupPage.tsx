import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import * as api from '../lib/orgs';
import type { GroupsView, OrgView } from '../lib/orgs';
import { loadSports, whatsappShare } from '../lib/leagues';
import { NewGroupSet } from '../components/org/OrgGroups';
import { Field, fieldCls } from '../components/CompetitionForms';
import { sportLabel } from '../components/GameCard';
import { Button, Card, Chip, ErrorNote, PageHeader, PageSkeleton } from '../components/ui';

// The first visit to a new school or club: your role, its sports, how it groups people, and who helps run it.
// Every step can be skipped and done later.

const ALL_STEPS = ['You', 'Sports', 'Groups', 'Staff'] as const;

export default function OrgSetupPage() {
  const { id = '' } = useParams();
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const typedGroups = useRef<(() => Promise<unknown>) | null>(null);
  const [org, setOrg] = useState<OrgView | null>(null);
  const [groups, setGroups] = useState<GroupsView | null>(null);
  const [sports, setSports] = useState<{ id: string; name: string }[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!token) return;
    void Promise.all([api.fetchOrg(token, id), api.fetchGroups(token, id)])
      .then(([o, g]) => {
        setOrg(o);
        setGroups(g);
        setPicked(g.sportIds);
        setTitle(g.title ?? '');
      })
      .catch((e: Error) => setError(e.message));
  }, [token, id]);
  useEffect(load, [load]);
  useEffect(() => {
    void loadSports().then(setSports);
  }, []);

  const done = () => navigate(`/orgs/${id}`, { replace: true });
  const next = async (save?: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      if (save) await save();
      if (step === STEPS.length - 1) done();
      else setStep((s) => s + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  const invite = async (role: 'coach' | 'admin') => {
    setError(null);
    try {
      const { url } = await api.inviteStaff(token, id, role);
      window.open(whatsappShare(`Help run ${org?.org.name} on Chabuka as ${role === 'coach' ? 'a coach' : 'an admin'}: ${url}`), '_blank', 'noreferrer');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not make the link.');
    }
  };

  // A school, college or university starts with two questions; groups and staff are asked when first needed.
  const STEPS: readonly (typeof ALL_STEPS)[number][] = org && api.isEducation(org.org.kind) ? ALL_STEPS.slice(0, 2) : ALL_STEPS;

  if (!org || !groups) return <div className="mx-auto max-w-md px-4 py-6">{error ? <ErrorNote>{error}</ErrorNote> : <PageSkeleton />}</div>;
  const director = groups.role === 'director';

  return (
    <div className="mx-auto flex max-w-md flex-col gap-4 px-4 pb-24 pt-4">
      <PageHeader title={`Set up ${org.org.name}`} sub={`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`} />
      <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${STEPS.length}, 1fr)` }} aria-hidden="true">
        {STEPS.map((s, i) => (
          <span key={s} className={`h-1.5 rounded-full ${i <= step ? 'bg-brand' : 'bg-surface-3'}`} />
        ))}
      </div>
      {org.org.review_status === 'pending' ? <p className="m-0 text-[13px] text-muted">Chabuka is checking it, usually within a day. You can set everything up meanwhile.</p> : null}
      {step === 0 ? (
        <Card className="flex flex-col gap-3 p-4">
          <Field label="Your role there">
            <input className={fieldCls} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={60} placeholder="e.g. Sports master, Head teacher, Club secretary" />
          </Field>
        </Card>
      ) : null}
      {step === 1 ? (
        <Card className="flex flex-col gap-3 p-4">
          <p className="m-0 text-[14px]">Which sports do you offer?</p>
          <div className="flex flex-wrap gap-2">
            {sports.map((s) => (
              <Chip key={s.id} on={picked.includes(s.id)} onClick={() => setPicked((c) => (c.includes(s.id) ? c.filter((x) => x !== s.id) : [...c, s.id]))}>{sportLabel(s.name)}</Chip>
            ))}
          </div>
        </Card>
      ) : null}
      {step === 2 ? (
        <Card className="flex flex-col gap-3 p-4">
          {groups.sets.length ? <p className="m-0 text-[14px]"><strong>Added:</strong> {groups.sets.map((s) => `${s.name} (${s.groups.length})`).join(', ')}</p> : null}
          <NewGroupSet key={groups.sets.length} token={token} orgId={id} taken={groups.sets.map((s) => s.kind)} onDone={load} unsaved={typedGroups} />
        </Card>
      ) : null}
      {step === 3 ? (
        <Card className="flex flex-col gap-3 p-4">
          <p className="m-0 text-[14px]">{director ? 'Send a link on WhatsApp. Each works once, for 14 days.' : 'Your director invites staff.'}</p>
          {director ? (
            <>
              <Button onClick={() => void invite('coach')}>Invite a coach</Button>
              <Button onClick={() => void invite('admin')}>Invite an admin</Button>
            </>
          ) : null}
        </Card>
      ) : null}
      <ErrorNote>{error}</ErrorNote>
      <Button
        variant="primary"
        size="lg"
        disabled={busy}
        onClick={() =>
          void next(
            step === 0
              ? () => api.orgAction(token, 'my-title', { orgId: id, title })
              : step === 1 && groups.role !== 'coach'
                ? () => api.orgAction(token, 'sports', { orgId: id, sportIds: picked })
                : step === 2 && typedGroups.current
                  ? async () => {
                      await typedGroups.current?.();
                      typedGroups.current = null;
                      load();
                    }
                  : undefined,
          )
        }
      >
        {step === STEPS.length - 1 ? 'Finish' : 'Continue'}
      </Button>
      <Button variant="ghost" onClick={done}>Do this later</Button>
    </div>
  );
}
