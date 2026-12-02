import { useCallback, useEffect, useState } from 'react';
import { API_BASE } from '../lib/api';

// Admin: the organisations Chabuka is working with or talking to, where each stands, the agreement and the next step.

interface Partner {
  id: string; name: string; orgId: string | null; kind: string | null; stage: string; agreement: string | null; contact: string | null;
  nextStep: string | null; nextDate: string | null; valueNote: string | null; notes: string | null; updatedAt: string; events: number | null;
}
const STAGES: [string, string][] = [['lead', 'Lead'], ['contacted', 'Contacted'], ['talking', 'Talking'], ['pilot', 'Pilot'], ['active', 'Active'], ['paused', 'Paused'], ['lost', 'Lost']];
const AGREEMENTS: [string, string][] = [['', 'Not agreed'], ['commission', 'Commission only'], ['funded', 'Funded partner (in their budget)'], ['quoted', 'Quoted service']];
const blank = { id: '', name: '', kind: '', stage: 'lead', agreement: '', contact: '', nextStep: '', nextDate: '', valueNote: '', notes: '', orgId: '' };

async function call<T>(path: string, token: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? 'That did not work.');
  return data;
}

export default function AdminPartners({ token }: { token: string }) {
  const [rows, setRows] = useState<Partner[]>([]);
  const [form, setForm] = useState(blank);
  const [stage, setStage] = useState('open');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setRows((await call<{ partners: Partner[] }>('/api/admin/partners', token)).partners);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load.');
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await call('/api/admin/partners', token, {
        ...(form.id ? { id: form.id } : {}),
        name: form.name.trim(),
        kind: form.kind.trim() || null,
        stage: form.stage,
        agreement: form.agreement || null,
        contact: form.contact.trim() || null,
        nextStep: form.nextStep.trim() || null,
        nextDate: form.nextDate || null,
        valueNote: form.valueNote.trim() || null,
        notes: form.notes.trim() || null,
        orgId: form.orgId.trim() || null,
      });
      setForm(blank);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  const shown = rows.filter((r) => (stage === 'open' ? r.stage !== 'lost' && r.stage !== 'paused' : r.stage === stage));
  const label = (list: [string, string][], v: string | null) => list.find(([k]) => k === (v ?? ''))?.[1] ?? v ?? '';

  return (
    <>
      {error ? <p className="error">{error}</p> : null}
      <div className="chips" role="tablist" aria-label="Stage">
        {[['open', 'In progress'], ...STAGES].map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={stage === k} className={stage === k ? 'chip chip-active' : 'chip'} onClick={() => setStage(k!)}>{l}</button>
        ))}
      </div>
      {shown.map((p) => (
        <article className="card" key={p.id}>
          <div className="row">
            <strong>{p.name}</strong>
            <span className="tag">{label(STAGES, p.stage)}</span>
          </div>
          <p className="muted">
            {[p.kind, label(AGREEMENTS, p.agreement), p.valueNote, p.events != null ? `${p.events} events on Chabuka` : null].filter(Boolean).join(' · ')}
          </p>
          {p.nextStep ? <p className="muted">Next: {p.nextStep}{p.nextDate ? ` (by ${p.nextDate})` : ''}</p> : null}
          {p.contact ? <p className="muted">Contact: {p.contact}</p> : null}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setForm({ id: p.id, name: p.name, kind: p.kind ?? '', stage: p.stage, agreement: p.agreement ?? '', contact: p.contact ?? '', nextStep: p.nextStep ?? '', nextDate: p.nextDate ?? '', valueNote: p.valueNote ?? '', notes: p.notes ?? '', orgId: p.orgId ?? '' })}
          >
            Edit
          </button>
        </article>
      ))}
      <div className="card">
        <strong>{form.id ? 'Edit partner' : 'Add a partner'}</strong>
        <input className="input" placeholder="Name, for example Grassroot Soccer Zambia" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input className="input" placeholder="Kind: NGO, school association, company CSR..." value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })} />
        <select className="input" value={form.stage} onChange={(e) => setForm({ ...form, stage: e.target.value })}>{STAGES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select className="input" value={form.agreement} onChange={(e) => setForm({ ...form, agreement: e.target.value })}>{AGREEMENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <input className="input" placeholder="Contact (who, how)" value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} />
        <input className="input" placeholder="Next step" value={form.nextStep} onChange={(e) => setForm({ ...form, nextStep: e.target.value })} />
        <input className="input" type="date" value={form.nextDate} onChange={(e) => setForm({ ...form, nextDate: e.target.value })} />
        <input className="input" placeholder="Value (for example K15,000 a year in their budget)" value={form.valueNote} onChange={(e) => setForm({ ...form, valueNote: e.target.value })} />
        <input className="input" placeholder="Their organisation id on Chabuka (optional)" value={form.orgId} onChange={(e) => setForm({ ...form, orgId: e.target.value })} />
        <textarea className="input" placeholder="Notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
        <div className="row">
          <button type="button" className="btn" disabled={busy || form.name.trim().length < 2} onClick={() => void save()}>Save</button>
          {form.id ? <button type="button" className="btn btn-ghost" onClick={() => setForm(blank)}>Cancel</button> : null}
        </div>
      </div>
    </>
  );
}
