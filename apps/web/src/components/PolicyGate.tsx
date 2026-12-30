import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { acceptPolicies, fetchPolicyStatus } from '../lib/fees';
import { Button, ErrorNote } from './ui';

/** Asked once for each version of the Terms and Privacy pages. */
export default function PolicyGate() {
  const { session } = useAuth();
  const token = session?.access_token;
  const [version, setVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (token) fetchPolicyStatus(token).then((s) => setVersion(s.needed ? s.version : null)).catch(() => undefined);
  }, [token]);
  if (!token || !version) return null;
  return (
    <div role="region" aria-label="Terms and privacy" className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2 px-4 py-2.5 text-[14px]">
      <span className="min-w-0 flex-1">
        Our <a href="/terms" className="font-semibold text-ink underline">Terms</a> and <a href="/privacy" className="font-semibold text-ink underline">Privacy</a> pages have changed.
      </span>
      <ErrorNote>{error}</ErrorNote>
      <Button size="sm" variant="primary" onClick={() => void acceptPolicies(token, version).then(() => setVersion(null)).catch((e: Error) => setError(e.message))}>
        I agree
      </Button>
    </div>
  );
}
