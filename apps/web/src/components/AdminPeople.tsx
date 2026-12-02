import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { fetchAdmins, fetchAudit, removeAdminAction, setAdminAction } from '../lib/admin';
import type { AdminRow, AuditRow } from '../lib/admin';

const ACTION_LABEL: Record<string, string> = {
  admin_added: 'Added an admin',
  admin_removed: 'Removed an admin',
  admin_level_changed: 'Changed an admin level',
  org_approved: 'Approved an organisation',
  org_rejected: 'Rejected an organisation',
  charity_verified: 'Verified a charity',
  charity_rejected: 'Rejected a charity registration',
  partner_added: 'Added a partner',
  partner_updated: 'Updated a partner',
};

// Super-admin only: who is an admin, and a record of what admins have decided.
export default function AdminPeople({ token }: { token: string }) {
  const [admins, setAdmins] = useState<AdminRow[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [email, setEmail] = useState('');
  const [level, setLevel] = useState<'admin' | 'super'>('admin');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [a, e] = await Promise.all([fetchAdmins(token), fetchAudit(token)]);
      setAdmins(a);
      setAudit(e);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load.');
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await setAdminAction(token, email.trim(), level);
      setEmail('');
    });
  };

  return (
    <>
      {error ? <p className="error">{error}</p> : null}
      <form className="card" onSubmit={add}>
        <strong>Add or change an admin</strong>
        <p className="muted">They need to have signed up already. Use the email they sign in with.</p>
        <input className="input" type="email" required placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <select className="input" value={level} onChange={(e) => setLevel(e.target.value as 'admin' | 'super')}>
          <option value="admin">Admin: reviews venues, schools and creators</option>
          <option value="super">Super-admin: also manages admins</option>
        </select>
        <button className="btn" type="submit" disabled={busy || !email.trim()}>Save</button>
      </form>
      {admins.map((a) => (
        <article className="card" key={a.userId}>
          <div className="row">
            <strong>{a.name}</strong>
            <span className="tag">{a.level === 'super' ? 'Super-admin' : 'Admin'}</span>
          </div>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Remove ${a.name} as an admin?`)) void run(() => removeAdminAction(token, a.userId));
            }}
          >
            Remove
          </button>
        </article>
      ))}
      <h2>Record of decisions</h2>
      {audit.length === 0 ? <p className="muted">Nothing yet.</p> : null}
      {audit.map((r) => (
        <p className="muted" key={r.id}>
          {new Date(r.at).toLocaleString('en-GB')} · {r.by} · {ACTION_LABEL[r.action] ?? r.action}
          {typeof r.detail['name'] === 'string' ? ` · ${r.detail['name']}` : ''}
          {typeof r.detail['email'] === 'string' ? ` · ${r.detail['email']}` : ''}
        </p>
      ))}
    </>
  );
}
