import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Button, Card, ErrorNote, PageHeader } from '../components/ui';
import { claimGuardianInvite, guardianInvitePreview } from '../lib/family';
import JoinGate from '../components/JoinGate';

// A second parent or guardian opens the link the first one sent, and is linked to the child.

export default function FamilyJoinPage() {
  const { code = '' } = useParams();
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const navigate = useNavigate();
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof guardianInvitePreview>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Signed in, the preview includes the child's first name; signed out it names the sender only.
  useEffect(() => {
    guardianInvitePreview(code, token || null).then(setPreview).catch((e: Error) => setError(e.message));
  }, [code, token]);

  const join = async () => {
    setBusy(true);
    setError(null);
    try {
      await claimGuardianInvite(token, code);
      navigate('/family', { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not link you.');
    } finally {
      setBusy(false);
    }
  };

  const closed = preview && preview.state !== 'open';
  return (
    <JoinGate
      title={preview?.invitedBy ? `${preview.invitedBy} asked you to be a parent or guardian` : 'Join as a guardian'}
      loading={!preview && !error}
      closed={error ?? (closed ? (preview.state === 'expired' ? 'This link expired. Ask for a new one.' : preview.state === 'used' ? 'This link was already used.' : 'This link was not found.') : null)}
      details={<p className="m-0">You&apos;ll see their child&apos;s games, manage their teams and get their notifications. Sign up as yourself, the parent or guardian.</p>}
    >
    <div className="mx-auto flex max-w-md flex-col gap-4 px-4 pt-4">
      <PageHeader title="Join as a guardian" />
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {closed ? (
        <ErrorNote>{preview.state === 'expired' ? 'This link expired. Ask for a new one.' : preview.state === 'used' ? 'This link was already used.' : 'This link was not found.'}</ErrorNote>
      ) : null}
      {preview?.state === 'open' ? (
        <Card>
          <p className="text-[15px]">
            {preview.invitedBy} asked you to be a parent or guardian for <strong>{preview.childFirstName}</strong> on Chabuka. You'll see their games,
            manage their teams and get their notifications.
          </p>
          <Button className="mt-3" variant="primary" disabled={busy} onClick={() => void join()}>
            Join as {preview.childFirstName}'s guardian
          </Button>
        </Card>
      ) : null}
    </div>
    </JoinGate>
  );
}
