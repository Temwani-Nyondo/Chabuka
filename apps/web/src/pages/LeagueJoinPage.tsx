import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { LEAGUE_ROLE_LABELS } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import * as api from '../lib/leagues';
import AuthForm from '../components/AuthForm';
import { clearPendingNext, stashPendingNext } from '../lib/pendingInvite';
import { Button, Card, ErrorNote, PageHeader } from '../components/ui';

// An invite to help run a league.
export default function LeagueJoinPage() {
  const { code = '' } = useParams();
  const { session, loading, needsOnboarding } = useAuth();
  const token = session?.access_token ?? '';
  const navigate = useNavigate();
  const [invite, setInvite] = useState<Awaited<ReturnType<typeof api.fetchInvite>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Kept through sign-up, so they come back here once their account is ready.
  useEffect(() => {
    if (loading) return;
    const path = `/leagues/join/${code}`;
    if (!token || needsOnboarding) stashPendingNext(path);
    else clearPendingNext(path);
  }, [loading, token, needsOnboarding, code]);
  useEffect(() => {
    if (token) api.fetchInvite(token, code).then(setInvite).catch((e: Error) => setError(e.message));
  }, [token, code]);

  const join = async () => {
    setBusy(true);
    try {
      const out = await api.leagueAction<{ leagueId: string }>(token, 'join', { code });
      navigate(`/leagues/${out.leagueId}?tab=home`, { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not join.');
      setBusy(false);
    }
  };

  if (loading) return null;
  if (token && needsOnboarding) return <Navigate to="/onboarding" replace />;
  if (!token) {
    return (
      <div className="mx-auto flex max-w-md flex-col gap-4 px-4 py-8">
        <PageHeader title="Help run a league" sub="Sign in or create your account to accept the invite." />
        <Card className="p-4">
          <AuthForm invited initialMode="signup" onAuthenticated={() => undefined} />
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-md flex-col gap-4 px-4 pb-24 pt-4">
      <PageHeader title="Help run a league" back="/leagues" />
      <ErrorNote>{error}</ErrorNote>
      {invite ? (
        <Card className="flex flex-col gap-3 p-4">
          <p className="m-0">
            Join <strong>{invite.name}</strong> as {LEAGUE_ROLE_LABELS[invite.role].toLowerCase()}.
          </p>
          <Button variant="primary" block disabled={busy} onClick={() => void join()}>Join</Button>
        </Card>
      ) : null}
    </div>
  );
}
