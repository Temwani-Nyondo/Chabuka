import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { finishPersonAccount } from '../lib/waitapp';

// Where WaitApp sends someone back after they confirm connecting their own two accounts.
export default function WaitAppPersonPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { session } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  const code = params.get('code');
  const state = params.get('state');

  useEffect(() => {
    const token = session?.access_token;
    if (!code || !state || !token || started.current) return;
    started.current = true;
    finishPersonAccount(token, code, state)
      .then(() => navigate('/settings', { replace: true }))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not connect the accounts.'));
  }, [code, state, session, navigate]);

  return (
    <div className="page">
      <div className="page-head">
        <span className="eyebrow">Your account</span>
        <h1>Connecting WaitApp</h1>
      </div>
      {!code || !state ? (
        <p className="error">This link is incomplete. Go back to Settings and try again.</p>
      ) : error ? (
        <>
          <p className="error">{error}</p>
          <Link className="btn" to="/settings">
            Back to Settings
          </Link>
        </>
      ) : (
        <p className="loading">Connecting...</p>
      )}
    </div>
  );
}
