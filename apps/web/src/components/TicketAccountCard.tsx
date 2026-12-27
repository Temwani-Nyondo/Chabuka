import { useCallback, useEffect, useState } from 'react';
import { Button, Card } from './ui';
import { getTicketAccount, removeTicketAccount, startTicketAccount } from '../lib/waitapp';
import type { TicketAccount } from '../lib/waitapp';

/** A team's, club's, school's or circle's own WaitApp account: where the money for what it sells goes. */
export default function TicketAccountCard({ token, kind, id, name }: { token: string; kind: 'team' | 'org' | 'circle'; id: string; name: string }) {
  const [account, setAccount] = useState<TicketAccount | null | undefined>(undefined);
  const [payee, setPayee] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    getTicketAccount(token, kind, id)
      .then(setAccount)
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Could not check ticket sales.');
        setAccount(null);
      });
  }, [token, kind, id]);
  useEffect(load, [load]);

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (account === undefined) return null;
  return (
    <Card className="flex flex-col gap-2 p-4">
      <strong className="text-[15px]">WaitApp account for {name === 'this' ? 'money paid here' : name}</strong>
      {account ? (
        <>
          <p className="m-0 text-[14px] text-muted">
            {account.approved === false
              ? `Waiting for WaitApp to approve the account. Nothing goes on sale until then.`
              : account.approved
                ? `Money is paid to ${account.payeeName} through WaitApp.`
                : `Set up for ${account.payeeName}. WaitApp could not be reached to check on it just now.`}
          </p>
          <div className="actions-row">
            {account.approved !== true ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={load}>
                Check again
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                if (window.confirm(`Disconnect ${name} from this WaitApp account? Anything already on sale can no longer be changed from here.`)) {
                  void attempt(async () => {
                    await removeTicketAccount(token, kind, id);
                    setAccount(null);
                  });
                }
              }}
            >
              Disconnect
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="m-0 text-[14px] text-muted">
            Sell tickets, entries and collect fees into its own WaitApp account. No subscription: WaitApp takes a commission on what is sold.
          </p>
          <label className="field">
            The adult who is paid
            <input className="input" value={payee} maxLength={80} onChange={(e) => setPayee(e.target.value)} placeholder="Full name" />
          </label>
          <Button
            className="self-start"
            disabled={busy || payee.trim().length < 2}
            onClick={() =>
              void attempt(async () => {
                window.location.href = await startTicketAccount(token, kind, id, payee.trim());
              })
            }
          >
            {busy ? 'Opening WaitApp...' : 'Set up ticket sales'}
          </Button>
        </>
      )}
      {error ? <p className="error">{error}</p> : null}
    </Card>
  );
}
