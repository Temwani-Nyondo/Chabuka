import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Button, Card, ErrorNote, PageHeader } from '../components/ui';
import JoinGate from '../components/JoinGate';
import { claimManagerLink, managerLinkPreview } from '../lib/venueBooking';

// A venue owner's link: join as a manager, with or without a Chabuka account yet.

const closedText = (state: string) =>
  state === 'expired' ? 'This link expired. Ask for a new one.' : state === 'used' ? 'This link was already used.' : 'This link was not found.';

export default function VenueJoinPage() {
  const { code = '' } = useParams();
  const { session } = useAuth();
  const navigate = useNavigate();
  const [p, setP] = useState<Awaited<ReturnType<typeof managerLinkPreview>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    managerLinkPreview(code).then(setP).catch((e: Error) => setError(e.message));
  }, [code]);
  const join = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await claimManagerLink(session?.access_token ?? '', code);
      navigate(`/venues/${r.venueId}/manage`, { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not join.');
    } finally {
      setBusy(false);
    }
  };
  const does = 'Managers run bookings, closures and spaces.';
  return (
    <JoinGate
      title={p?.venueName ? `Help run ${p.venueName}` : 'Help run a venue'}
      loading={!p && !error}
      closed={error ?? (p && p.state !== 'open' ? closedText(p.state) : null)}
      details={<p className="m-0">{does}</p>}
    >
      <div className="mx-auto flex max-w-md flex-col gap-4 px-4 pt-4">
        <PageHeader title="Help run a venue" />
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        {p && p.state !== 'open' ? <ErrorNote>{closedText(p.state)}</ErrorNote> : null}
        {p?.state === 'open' ? (
          <Card className="p-4">
            <p className="m-0 text-[15px]">
              Join <strong>{p.venueName}</strong> as a manager. {does}
            </p>
            <Button className="mt-3" variant="primary" disabled={busy} onClick={() => void join()}>
              Join
            </Button>
          </Card>
        ) : null}
      </div>
    </JoinGate>
  );
}
