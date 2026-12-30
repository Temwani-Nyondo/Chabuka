import { useCallback, useEffect, useState } from 'react';
import ServiceFeeNote from './ServiceFeeNote';
import { Plus, Trash2 } from 'lucide-react';
import { API_BASE } from '../lib/api';
import { Button, ErrorNote, StatTile } from './ui';
import { fieldCls } from './CompetitionForms';

// Organiser: sell spectator tickets for this tournament through WaitApp (day pass, whole event, free community tickets),
// and see sales and the crowd checked in at the gate.

interface Summary {
  open: boolean; checkoutUrl: string | null; currency: string | null; tiers: { name: string; price: number }[];
  sold: number; checkedIn: number; refunded: number; byTier: { name: string; count: number }[];
}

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

export default function SpectatorTickets({ token, competitionId }: { token: string; competitionId: string }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [tiers, setTiers] = useState<{ name: string; price: string }[]>([{ name: 'Day pass', price: '20' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await call<Summary>(`/api/competitions/${competitionId}/spectators`, token);
      setSummary(s);
      if (s.tiers.length) setTiers(s.tiers.map((t) => ({ name: t.name, price: String(t.price) })));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load sales.');
    }
  }, [competitionId, token]);
  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    const clean = tiers.map((t) => ({ name: t.name.trim(), price: Number(t.price) }));
    if (clean.some((t) => !t.name || !Number.isFinite(t.price) || t.price < 0)) {
      setError('Give each ticket type a name and a price (0 for free).');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ status: string | null }>('/api/competitions/spectators/open', token, { competitionId, tiers: clean });
      setNotice(r.status === 'pending_review' ? 'Sent to WaitApp. Paid tickets go on sale once WaitApp has reviewed the event.' : r.status === 'draft' ? 'Saved on WaitApp as a draft: your WaitApp account needs to be active to sell.' : 'Tickets are on sale.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open tickets.');
    } finally {
      setBusy(false);
    }
  };

  const cur = summary?.currency ?? '';
  return (
    <div className="flex flex-col gap-3">
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {notice ? <p className="text-[14px]">{notice}</p> : null}
      {summary?.open ? (
        <div className="grid grid-cols-3 gap-2">
          <StatTile value={summary.sold} label="Tickets sold" />
          <StatTile value={summary.checkedIn} label="At the gate" />
          <StatTile value={summary.refunded} label="Refunded" />
        </div>
      ) : null}
      {summary?.byTier.length ? <p className="text-[13px] text-muted">{summary.byTier.map((t) => `${t.name}: ${t.count}`).join(' · ')}</p> : null}

      <p className="text-[14px] text-muted">
        Ticket types. WaitApp sells them in your WaitApp account&apos;s currency, checks them at the gate with its scanner and pays you out. A public
        event is also listed in WaitApp&apos;s Discover.
      </p>
      {tiers.map((t, i) => (
        <div key={i} className="flex items-center gap-2">
          <input className={fieldCls} aria-label="Ticket name" value={t.name} maxLength={60} onChange={(e) => setTiers((list) => list.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
          <input className={`${fieldCls} w-28`} aria-label={`Price${cur ? ` (${cur})` : ''}`} inputMode="decimal" value={t.price} onChange={(e) => setTiers((list) => list.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))} />
          {tiers.length > 1 ? (
            <button type="button" aria-label="Remove" className="cursor-pointer border-0 bg-transparent p-2 text-muted" onClick={() => setTiers((list) => list.filter((_, j) => j !== i))}>
              <Trash2 size={16} />
            </button>
          ) : null}
        </div>
      ))}
      <ServiceFeeNote />
      <div className="flex gap-2">
        {tiers.length < 4 ? <Button size="sm" icon={<Plus size={15} />} onClick={() => setTiers((list) => [...list, { name: '', price: '0' }])}>Add a type</Button> : null}
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void save()}>{summary?.open ? 'Update tickets' : 'Open ticket sales'}</Button>
      </div>
      {summary?.checkoutUrl ? (
        <a href={summary.checkoutUrl} target="_blank" rel="noreferrer" className="text-[14px] font-semibold underline">Open the ticket page</a>
      ) : null}
    </div>
  );
}
