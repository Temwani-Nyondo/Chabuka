import { useEffect, useState } from 'react';
import { Button } from './ui';
import { getPersonAccount, removePersonAccount, startPersonAccount } from '../lib/waitapp';

/** Connecting your own WaitApp account, so a club you follow in both places counts you once. */
export default function WaitAppPersonCard({ token }: { token: string }) {
  const [account, setAccount] = useState<{ hint: string | null } | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getPersonAccount(token)
      .then(setAccount)
      .catch(() => setAccount(null));
  }, [token]);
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
    <>
      <p className="m-0 text-[14px] text-muted">
        {account
          ? `Connected${account.hint ? ` to ${account.hint}` : ''}. Following a club or circle in both places counts you once.`
          : 'If you use WaitApp too, connect the two so that following a club or circle in both places counts you once. You sign in to each and confirm; nothing is matched on its own.'}
      </p>
      {account ? (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          disabled={busy}
          onClick={() =>
            void attempt(async () => {
              await removePersonAccount(token);
              setAccount(null);
            })
          }
        >
          Disconnect
        </Button>
      ) : (
        <Button
          size="sm"
          className="self-start"
          disabled={busy}
          onClick={() =>
            void attempt(async () => {
              window.location.href = await startPersonAccount(token);
            })
          }
        >
          {busy ? 'Opening WaitApp...' : 'Connect my WaitApp account'}
        </Button>
      )}
      {error ? <p className="error">{error}</p> : null}
    </>
  );
}
