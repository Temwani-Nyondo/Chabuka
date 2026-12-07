import { useEffect, useState } from 'react';
import { Megaphone } from 'lucide-react';
import { API_BASE } from '../lib/api';
import { Button, ErrorNote, Sheet } from './ui';

// Post a game into one of your circles (a game belongs to one circle). Its organiser or a player in it can.
export default function ShareToCircle({ matchId, token, onDone }: { matchId: string; token: string; onDone?: () => void }) {
  const [open, setOpen] = useState(false);
  const [circles, setCircles] = useState<{ id: string; name: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (!open || circles) return;
    fetch(`${API_BASE}/api/my/circles-for-sharing`, { headers: { authorization: `Bearer ${token}` } })
      .then((r) => r.json())
      .then((b: { circles?: { id: string; name: string }[] }) => setCircles(b.circles ?? []))
      .catch(() => setCircles([]));
  }, [open, circles, token]);

  const share = async (circleId: string, name: string) => {
    setError(null);
    const res = await fetch(`${API_BASE}/api/circles/publish-game`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ matchId, circleId }) });
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) {
      setError(body?.error ?? 'Could not share it.');
      return;
    }
    setDone(`Posted in ${name}.`);
    onDone?.();
  };

  return (
    <>
      <Button size="sm" icon={<Megaphone size={15} />} onClick={() => setOpen(true)}>Share to a circle</Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Share to a circle">
        <div className="flex flex-col gap-2">
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          {done ? <p className="m-0 text-[14px]">{done}</p> : null}
          {circles === null ? <p className="text-muted">Loading…</p> : circles.length === 0 ? <p className="text-[14px] text-muted">You are not in any circles yet.</p> : null}
          {!done ? circles?.map((c) => <Button key={c.id} onClick={() => void share(c.id, c.name)}>{c.name}</Button>) : null}
        </div>
      </Sheet>
    </>
  );
}
