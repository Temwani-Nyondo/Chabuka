import { useCallback, useEffect, useState } from 'react';
import ServiceFeeNote from './ServiceFeeNote';
import { Plus } from 'lucide-react';
import { SPONSOR_TIER_LABELS, SPONSOR_TIERS } from '@chabuka/shared';
import type { SponsorTier } from '@chabuka/shared';
import { API_BASE } from '../lib/api';
import { Badge, Button, ErrorNote, Section, RowsSkeleton } from './ui';
import { fieldCls } from './CompetitionForms';
import { money } from './Fundraising';

// Organiser: sponsor packages for this event, putting them on sale on WaitApp, and the orders companies make
// (with their contacts). A sponsorship paid another way (a bank transfer) is confirmed here; the logo then goes up.

interface Pkg { id: string; tier: SponsorTier; name: string; price: number; benefits: string | null; slots: number; sold: number }
interface Order { id: string; packageId: string; company: string; contactName: string; contactEmail: string; contactPhone: string | null; status: string; paidVia: string | null; amount: number | null; createdAt: string }
interface View { onSale: boolean; currency: string | null; packages: Pkg[]; orders: Order[]; raised: number }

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

const blank = { tier: 'gold' as SponsorTier, name: '', price: '', benefits: '', slots: '1' };

export default function Sponsorship({ token, competitionId }: { token: string; competitionId: string }) {
  const [view, setView] = useState<View | null>(null);
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await call<View>(`/api/competitions/${competitionId}/sponsorship`, token));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load sponsorship.');
    }
  }, [competitionId, token]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (done) setNotice(done);
      await load();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const savePkg = () =>
    void run(
      () => call('/api/competitions/sponsors/package', token, {
        competitionId,
        ...(editing ? { packageId: editing } : {}),
        tier: form.tier,
        name: form.name.trim(),
        price: Number(form.price),
        benefits: form.benefits.trim() || undefined,
        slots: Number(form.slots) || 1,
      }),
      view?.onSale ? 'Saved. Put the packages on sale again so WaitApp has the change.' : 'Saved.',
    ).then((ok) => {
      if (ok) {
        setForm(blank);
        setEditing(null);
      }
    });

  if (!view) return error ? <ErrorNote>{error}</ErrorNote> : <RowsSkeleton />;
  const cur = view.currency;
  const pkgName = new Map(view.packages.map((p) => [p.id, p.name]));

  return (
    <div className="flex flex-col gap-4">
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {notice ? <p className="m-0 text-[14px]">{notice}</p> : null}
      {view.raised > 0 ? <p className="m-0 text-[16px] font-bold">{money(view.raised, cur)} from sponsors</p> : null}

      <Section title="Packages">
        {view.packages.length === 0 ? <p className="text-[14px] text-muted">Offer packages companies can buy, for example a title sponsor and a few gold sponsors.</p> : null}
        <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
          {view.packages.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2 py-2 text-[14px]">
              <span className="min-w-0 flex-1">
                <strong>{p.name}</strong> <span className="text-muted">· {SPONSOR_TIER_LABELS[p.tier]} · {cur ? money(p.price, cur) : p.price.toLocaleString('en-GB')} · {p.sold} of {p.slots} sold</span>
                {p.benefits ? <span className="block text-[13px] text-muted">{p.benefits}</span> : null}
              </span>
              <Button size="sm" variant="ghost" onClick={() => { setEditing(p.id); setForm({ tier: p.tier, name: p.name, price: String(p.price), benefits: p.benefits ?? '', slots: String(p.slots) }); }}>Edit</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => call('/api/competitions/sponsors/package/remove', token, { competitionId, packageId: p.id }))}>Remove</Button>
            </li>
          ))}
        </ul>
        <div className="mt-2 flex flex-col gap-2">
          <select className={fieldCls} aria-label="Level" value={form.tier} onChange={(e) => setForm({ ...form, tier: e.target.value as SponsorTier })}>
            {SPONSOR_TIERS.map((t) => <option key={t} value={t}>{SPONSOR_TIER_LABELS[t]}</option>)}
          </select>
          <input className={fieldCls} placeholder="Package name, for example Title sponsor" value={form.name} maxLength={60} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <div className="flex gap-2">
            <input className={fieldCls} placeholder={`Price${cur ? ` (${cur})` : ''}`} inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
            <input className={`${fieldCls} w-28`} aria-label="How many" placeholder="How many" inputMode="numeric" value={form.slots} onChange={(e) => setForm({ ...form, slots: e.target.value })} />
          </div>
          <ServiceFeeNote />
          <textarea className={`${fieldCls} h-20 py-2`} maxLength={600} placeholder="What they get: logo on the event page and posters, a banner at the ground, 10 tickets..." value={form.benefits} onChange={(e) => setForm({ ...form, benefits: e.target.value })} />
          <div className="flex gap-2">
            <Button size="sm" icon={editing ? undefined : <Plus size={15} />} disabled={busy || !form.name.trim() || !(Number(form.price) > 0)} onClick={savePkg}>{editing ? 'Save package' : 'Add package'}</Button>
            {editing ? <Button size="sm" variant="ghost" onClick={() => { setEditing(null); setForm(blank); }}>Cancel</Button> : null}
          </div>
        </div>
        {view.packages.length ? (
          <Button className="mt-3" variant="primary" disabled={busy} onClick={() => void run(() => call('/api/competitions/sponsors/open', token, { competitionId }), 'Sent to WaitApp. Companies can choose a package on your public event page; paid packages open once WaitApp has reviewed the event.')}>
            {view.onSale ? 'Update the packages on sale' : 'Put the packages on sale'}
          </Button>
        ) : null}
      </Section>

      <Section title="Orders">
        {view.orders.length === 0 ? <p className="text-[14px] text-muted">None yet. Companies order from your public event page.</p> : null}
        <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
          {view.orders.map((o) => (
            <li key={o.id} className="flex flex-col gap-1 py-2 text-[14px]">
              <span className="flex flex-wrap items-center gap-2">
                <strong>{o.company}</strong>
                <span className="text-muted">{pkgName.get(o.packageId) ?? 'Package'}</span>
                <Badge tone={o.status === 'paid' ? 'brand' : o.status === 'pending' ? 'neutral' : 'muted'}>
                  {o.status === 'paid' ? (o.paidVia === 'offline' ? 'Paid (confirmed by you)' : 'Paid on WaitApp') : o.status === 'pending' ? 'Waiting for payment' : 'Cancelled'}
                </Badge>
              </span>
              <span className="text-[13px] text-muted">{o.contactName} · <a href={`mailto:${o.contactEmail}`}>{o.contactEmail}</a>{o.contactPhone ? ` · ${o.contactPhone}` : ''}</span>
              {o.status === 'pending' ? (
                <span className="flex gap-2">
                  <Button size="sm" disabled={busy} onClick={() => void run(() => call('/api/competitions/sponsors/order', token, { competitionId, orderId: o.id, decision: 'paid' }), 'Marked paid. Their logo is up.')}>Paid another way</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => call('/api/competitions/sponsors/order', token, { competitionId, orderId: o.id, decision: 'cancel' }))}>Cancel</Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

/** Public event page: the packages on offer and a short form for a company to order one. */
export function SponsorThisEvent({ competitionId, offer }: { competitionId: string; offer: { currency: string | null; packages: { id: string; tier: string; name: string; price: number; benefits: string | null; left: number }[] } }) {
  const [pick, setPick] = useState<string | null>(null);
  const [f, setF] = useState({ company: '', logoUrl: '', website: '', contactName: '', contactEmail: '', contactPhone: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const order = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/api/public/sponsor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          competitionId,
          packageId: pick,
          company: f.company.trim(),
          contactName: f.contactName.trim(),
          contactEmail: f.contactEmail.trim(),
          ...(f.contactPhone.trim() ? { contactPhone: f.contactPhone.trim() } : {}),
          ...(f.logoUrl.trim() ? { logoUrl: f.logoUrl.trim() } : {}),
          ...(f.website.trim() ? { website: f.website.trim() } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as { payUrl?: string; error?: string } | null;
      if (!res.ok || !data?.payUrl) throw new Error(data?.error ?? 'Could not send it.');
      window.location.href = data.payUrl;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send it.');
      setBusy(false);
    }
  };

  return (
    <Section title="Sponsor this event">
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {offer.packages.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              disabled={p.left === 0}
              onClick={() => setPick(p.id)}
              className={`w-full cursor-pointer rounded-xl border-2 bg-surface p-3 text-left text-ink disabled:cursor-not-allowed disabled:opacity-50 ${pick === p.id ? 'border-brand' : 'border-line'}`}
            >
              <span className="flex justify-between gap-2">
                <strong>{p.name}</strong>
                <strong>{money(p.price, offer.currency)}</strong>
              </span>
              {p.benefits ? <span className="block text-[13px] text-muted">{p.benefits}</span> : null}
              <span className="block text-[12px] text-muted">{p.left === 0 ? 'Taken' : `${p.left} available`}</span>
            </button>
          </li>
        ))}
      </ul>
      {pick ? (
        <div className="mt-3 flex flex-col gap-2">
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          <input className={fieldCls} placeholder="Company name" value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} />
          <input className={fieldCls} placeholder="Link to your logo (optional, or send it to the organiser)" value={f.logoUrl} onChange={(e) => setF({ ...f, logoUrl: e.target.value })} />
          <input className={fieldCls} placeholder="Website (optional), https://" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} />
          <input className={fieldCls} placeholder="Your name" value={f.contactName} onChange={(e) => setF({ ...f, contactName: e.target.value })} />
          <input className={fieldCls} type="email" placeholder="Email" value={f.contactEmail} onChange={(e) => setF({ ...f, contactEmail: e.target.value })} />
          <input className={fieldCls} placeholder="Phone (optional)" value={f.contactPhone} onChange={(e) => setF({ ...f, contactPhone: e.target.value })} />
          <Button variant="primary" disabled={busy || f.company.trim().length < 2 || f.contactName.trim().length < 2 || !f.contactEmail.includes('@')} onClick={() => void order()}>
            Continue to payment
          </Button>
          <p className="m-0 text-[12px] text-muted">You pay on WaitApp. Paying by bank transfer instead? Send the order and contact the organiser: they confirm it here and your logo goes up.</p>
        </div>
      ) : null}
    </Section>
  );
}
