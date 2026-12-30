import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { closeConcern, fetchConcerns, type Concern } from '../lib/fees';
import { fieldCls } from '../components/CompetitionForms';
import { Button, Card, EmptyState, ErrorNote, PageHeader } from '../components/ui';

export default function AdminSafeguardingPage() {
  const { session } = useAuth();
  const token = session?.access_token;
  const [rows, setRows] = useState<Concern[] | null>(null);
  const [outcome, setOutcome] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    if (token) fetchConcerns(token).then((r) => setRows(r.concerns)).catch((e: Error) => setError(e.message));
  }, [token]);
  useEffect(load, [load]);
  const close = (id: string) => {
    if (token) closeConcern(token, id, outcome[id] ?? '').then(load).catch((e: Error) => setError(e.message));
  };
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-3 px-4 pb-28 pt-3 lg:pb-8">
      <PageHeader title="Safeguarding reports" sub="Answer each within 24 hours." back="/admin/venues" />
      <ErrorNote>{error}</ErrorNote>
      {rows && !rows.length ? <EmptyState title="No reports" body="Concerns people send appear here." /> : null}
      {rows?.map((r) => (
        <Card key={r.id} className="flex flex-col gap-2 p-4 text-[14px]">
          <p className="m-0 text-[13px] text-muted">
            {r.from} · {new Date(r.at).toLocaleString('en-GB')}
            {r.status === 'open' ? ` · answer by ${new Date(r.dueAt).toLocaleString('en-GB')}` : ' · closed'}
            {r.page ? ` · from ${r.page}` : ''}
          </p>
          <p className="m-0 whitespace-pre-line">{r.about}</p>
          {r.status === 'open' ? (
            <>
              <textarea className={fieldCls} rows={2} value={outcome[r.id] ?? ''} onChange={(e) => setOutcome({ ...outcome, [r.id]: e.target.value })} placeholder="What was done" />
              <Button size="sm" onClick={() => close(r.id)}>Close report</Button>
            </>
          ) : (
            <p className="m-0 text-muted">Done: {r.outcome}</p>
          )}
        </Card>
      ))}
    </div>
  );
}
