import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { circleCall } from './CircleExtras';
import ConfirmButton from './ConfirmButton';
import { fieldCls } from './CompetitionForms';
import { Button, Card, ErrorNote, Section } from './ui';

// An existing team joining an organisation (both agree) or leaving one.

type Request = { orgId: string; orgName: string; teamId: string; teamName: string; askedBy: 'team' | 'organisation' };

function useRequests(token: string, key: { orgId: string } | { teamId: string }) {
  const [requests, setRequests] = useState<Request[]>([]);
  const body = JSON.stringify(key);
  const load = useCallback(() => {
    circleCall<{ requests: Request[] }>('/api/orgs/teams/requests', token, JSON.parse(body)).then((r) => setRequests(r.requests)).catch(() => setRequests([]));
  }, [token, body]);
  useEffect(load, [load]);
  return { requests, load };
}

function useAct(done: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    void fn()
      .then(done)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'That did not work.'))
      .finally(() => setBusy(false));
  };
  return { busy, error, run };
}

/** On the team page, for its owner. */
export function TeamOrgCard({ token, teamId, org, onChanged }: { token: string; teamId: string; org: { id: string; name: string } | null; onChanged: () => void }) {
  const { requests, load } = useRequests(token, { teamId });
  const { busy, error, run } = useAct(() => { load(); setFound([]); setQuery(''); onChanged(); });
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    const q = query.trim().replace(/[%_]/g, '');
    if (!supabase || q.length < 3) return setFound([]);
    const timer = setTimeout(() => {
      void supabase!.from('organisations').select('id,name').ilike('name', `%${q}%`).limit(5).then(({ data }) => setFound((data ?? []) as { id: string; name: string }[]));
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  return (
    <Section title="Organisation">
      <Card className="flex flex-col gap-2 p-3.5 text-[14px]">
        <ErrorNote>{error}</ErrorNote>
        {org ? (
          <>
            <p className="m-0">Part of <Link to={`/o/${org.id}`} className="font-semibold">{org.name}</Link>.</p>
            <ConfirmButton size="sm" disabled={busy} question={`Leave ${org.name}? The team then has 30 days before its own yearly fee is due.`} confirmLabel="Leave" onConfirm={() => run(() => circleCall('/api/orgs/teams/leave', token, { teamId }))}>
              Leave {org.name}
            </ConfirmButton>
          </>
        ) : (
          <>
            {requests.map((r) => (
              <div key={r.orgId} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">{r.askedBy === 'team' ? `Waiting for ${r.orgName} to answer.` : `${r.orgName} invited this team.`}</span>
                {r.askedBy === 'organisation' ? <Button size="sm" variant="primary" disabled={busy} onClick={() => run(() => circleCall('/api/orgs/teams/ask', token, { orgId: r.orgId, teamId }))}>Join</Button> : null}
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => circleCall('/api/orgs/teams/ask/drop', token, { orgId: r.orgId, teamId }))}>{r.askedBy === 'team' ? 'Withdraw' : 'Turn down'}</Button>
              </div>
            ))}
            <label className="flex flex-col gap-1">
              <span className="text-muted">Ask to join a club or organisation. The team keeps its own yearly fee.</span>
              <input className={fieldCls} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Type its name" maxLength={80} />
            </label>
            {found.map((o) => (
              <Button key={o.id} size="sm" disabled={busy} onClick={() => run(() => circleCall('/api/orgs/teams/ask', token, { orgId: o.id, teamId }))}>
                Ask {o.name}
              </Button>
            ))}
          </>
        )}
      </Card>
    </Section>
  );
}

/** On the organisation page, for its director and admins. Nothing shows when no team is waiting. */
export function OrgTeamRequests({ token, orgId, onChanged }: { token: string; orgId: string; onChanged: () => void }) {
  const { requests, load } = useRequests(token, { orgId });
  const { busy, error, run } = useAct(() => { load(); onChanged(); });
  const waiting = requests.filter((r) => r.askedBy === 'team');
  if (!waiting.length) return null;
  return (
    <Section title={`Teams asking to join (${waiting.length})`}>
      <Card className="flex flex-col gap-2 p-3.5 text-[14px]">
        <ErrorNote>{error}</ErrorNote>
        {waiting.map((r) => (
          <div key={r.teamId} className="flex flex-wrap items-center gap-2">
            <Link to={`/teams/${r.teamId}`} className="min-w-0 flex-1 font-semibold">{r.teamName}</Link>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => run(() => circleCall('/api/orgs/teams/ask', token, { orgId, teamId: r.teamId }))}>Accept</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => circleCall('/api/orgs/teams/ask/drop', token, { orgId, teamId: r.teamId }))}>Turn down</Button>
          </div>
        ))}
      </Card>
    </Section>
  );
}
