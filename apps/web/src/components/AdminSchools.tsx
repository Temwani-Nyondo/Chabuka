import { RowsSkeleton } from './ui';
import { useCallback, useEffect, useState } from 'react';
import EmptyState from './EmptyState';
import { fetchCharityForReview, fetchOrgsForReview, reviewCharityAction, reviewOrgAction } from '../lib/admin';
import type { CharityRow, OrgReviewRow } from '../lib/admin';

type Status = 'pending' | 'approved' | 'rejected';

// Admin: decide which schools, clubs, academies and associations may handle rosters, parent links and seasons.
export default function AdminSchools({ token }: { token: string }) {
  const [status, setStatus] = useState<Status>('pending');
  const [rows, setRows] = useState<OrgReviewRow[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await fetchOrgsForReview(token, status));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load them.');
    } finally {
      setLoading(false);
    }
  }, [token, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (id: string, decision: 'approve' | 'reject') => {
    const note = notes[id]?.trim();
    if (decision === 'reject' && !note) {
      setError('Say why you are rejecting it, so they can fix it.');
      return;
    }
    setBusyId(id);
    setError(null);
    try {
      await reviewOrgAction(token, id, decision, note);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the decision.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <CharityChecks token={token} />
      <h2>Organisations</h2>
      <div className="chips" role="tablist" aria-label="Status">
        {(['pending', 'approved', 'rejected'] as Status[]).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={status === t} className={status === t ? 'chip chip-active' : 'chip'} onClick={() => setStatus(t)}>
            {t === 'pending' ? 'Waiting' : t === 'approved' ? 'Approved' : 'Rejected'}
          </button>
        ))}
      </div>
      {error ? <p className="error">{error}</p> : null}
      {loading ? <RowsSkeleton /> : null}
      {!loading && rows.length === 0 ? <EmptyState title="Nothing here" hint={status === 'pending' ? 'No schools or clubs are waiting.' : 'None in this list.'} /> : null}
      {rows.map((o) => (
        <article className="card" key={o.id}>
          <div className="row">
            <strong>{o.name}</strong>
            <span className="tag">{o.kind}</span>
          </div>
          <p className="muted">
            {[o.area, o.city].filter(Boolean).join(', ') || 'No area'} · Set up by {o.createdBy} · {new Date(o.createdAt).toLocaleDateString('en-GB')}
          </p>
          {o.note ? <p className="muted">Note: {o.note}</p> : null}
          {status !== 'approved' ? (
            <>
              <input
                className="input"
                placeholder={status === 'pending' ? 'Reason (needed to reject)' : 'Note'}
                value={notes[o.id] ?? ''}
                onChange={(e) => setNotes((n) => ({ ...n, [o.id]: e.target.value }))}
              />
              <div className="row">
                <button type="button" className="btn" disabled={busyId === o.id} onClick={() => void decide(o.id, 'approve')}>Approve</button>
                {status === 'pending' ? (
                  <button type="button" className="btn btn-ghost" disabled={busyId === o.id} onClick={() => void decide(o.id, 'reject')}>Reject</button>
                ) : null}
              </div>
            </>
          ) : null}
        </article>
      ))}
    </>
  );
}

// Charity registrations waiting to be checked. Verifying one lets that organisation's events take donations.
function CharityChecks({ token }: { token: string }) {
  const [rows, setRows] = useState<CharityRow[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(await fetchCharityForReview(token, 'submitted'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load them.');
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (id: string, decision: 'verify' | 'reject') => {
    const note = notes[id]?.trim();
    if (decision === 'reject' && !note) {
      setError('Say why, so they can fix it.');
      return;
    }
    setBusyId(id);
    setError(null);
    try {
      await reviewCharityAction(token, id, decision, note);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the decision.');
    } finally {
      setBusyId(null);
    }
  };

  if (!rows.length && !error) return null;
  return (
    <>
      <h2>Charity registrations to check</h2>
      {error ? <p className="error">{error}</p> : null}
      {rows.map((o) => (
        <article className="card" key={o.id}>
          <div className="row">
            <strong>{o.name}</strong>
            <span className="tag">{o.kind}</span>
          </div>
          <p className="muted">
            {o.registrar ?? 'Registrar not given'} · No. {o.registrationNumber ?? '-'}
            {o.documentUrl ? (
              <>
                {' '}· <a href={o.documentUrl} target="_blank" rel="noreferrer">See the certificate</a>
              </>
            ) : null}
          </p>
          <input className="input" placeholder="Reason (needed to reject)" value={notes[o.id] ?? ''} onChange={(e) => setNotes((n) => ({ ...n, [o.id]: e.target.value }))} />
          <div className="row">
            <button type="button" className="btn" disabled={busyId === o.id} onClick={() => void decide(o.id, 'verify')}>Verify</button>
            <button type="button" className="btn btn-ghost" disabled={busyId === o.id} onClick={() => void decide(o.id, 'reject')}>Reject</button>
          </div>
        </article>
      ))}
    </>
  );
}
