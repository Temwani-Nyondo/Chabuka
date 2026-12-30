import { useCallback, useEffect, useState } from 'react';
import ServiceFeeNote from './ServiceFeeNote';
import { formatMoney } from '@chabuka/shared';
import * as api from '../lib/seasons';
import { Badge, Button, Card, ErrorNote } from './ui';

// The team entry fee on a tournament or league: the organiser sets it and opens payments; a captain pays from here.
export default function EntryFee({ token, competitionId }: { token: string; competitionId: string }) {
  const [view, setView] = useState<api.TeamFeeView | null>(null);
  const [amount, setAmount] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.fetchTeamFee(token, competitionId).then(setView).catch(() => undefined);
  }, [token, competitionId]);
  useEffect(load, [load]);

  const run = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await what();
      setAmount(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };
  const pay = (teamId: string) =>
    run(async () => {
      const out = await api.teamPayLink(token, competitionId, teamId);
      if (out.checkoutUrl) window.location.assign(out.checkoutUrl);
    });

  if (!view) return null;
  const owing = view.myTeams.filter((t) => t.feeStatus === 'due' || t.feeStatus === 'paid');
  if (!view.admin && (view.fee <= 0 || !owing.length)) return null;
  const price = formatMoney(view.fee, view.currency);

  return (
    <Card>
      <h3 className="m-0 text-[15px] font-semibold">Team entry fee</h3>
      {view.fee > 0 ? <p className="m-0 mt-1 text-[14px]">{price} a team</p> : <p className="m-0 mt-1 text-[14px] text-muted">Free to enter.</p>}
      {view.admin && !view.onSale ? <div className="mt-2"><ServiceFeeNote /></div> : null}
      {view.admin && !view.onSale ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input className="input w-32" inputMode="decimal" aria-label="Entry fee" placeholder="Entry fee" value={amount ?? (view.fee ? String(view.fee) : '')} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />
          <Button size="sm" disabled={busy || amount === null} onClick={() => void run(() => api.setTeamEntryFee(token, competitionId, Number(amount) || 0))}>Save fee</Button>
          {view.fee > 0 && amount === null ? <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => api.openTeamEntryPayments(token, competitionId))}>Open entry payments</Button> : null}
        </div>
      ) : null}
      {view.admin && view.onSale ? (
        <p className="m-0 mt-2 text-[13px] text-muted">
          {view.sale === 'live' ? `Payments are open. ${view.paid} of ${view.entered} teams have paid.` : view.sale === 'pending' ? 'WaitApp is checking this sale. Teams can pay once it is approved.' : 'This sale was cancelled on WaitApp.'}
        </p>
      ) : null}
      {owing.map((t) => (
        <div key={t.teamId} className="mt-2 flex flex-wrap items-center gap-2 text-[14px]">
          <strong className="flex-1">{t.name}</strong>
          {t.feeStatus === 'paid' ? <Badge tone="brand">Entry paid</Badge> : view.onSale && view.sale === 'live' ? (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void pay(t.teamId)}>Pay {price}</Button>
          ) : (
            <span className="text-[13px] text-muted">Payments open soon</span>
          )}
        </div>
      ))}
      {error ? <div className="mt-2"><ErrorNote>{error}</ErrorNote></div> : null}
    </Card>
  );
}
