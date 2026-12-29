import { useEffect, useState } from 'react';
import { runAction } from '../lib/api';
import { Button, Card } from './ui';

// "I have started": the runner's own choice. It starts a "running for" clock that family can follow on the race TV.
// No location is read or sent.

export const runningFor = (since: string, now = Date.now()) => {
  const mins = Math.max(0, Math.floor((now - new Date(since).getTime()) / 60_000));
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${String(mins % 60).padStart(2, '0')} min`;
};

interface Props {
  token: string;
  raceId: string;
  entry: { id: string; runner_name: string; bib: number | null; self_started_at?: string | null };
  startsAt: string;
  gunStarted: boolean;
  act: (fn: () => Promise<unknown>, ok: string) => Promise<unknown>;
}

export function SelfStart({ token, raceId, entry, startsAt, gunStarted, act }: Props) {
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, []);
  const planned = new Date(startsAt).getTime();
  const open = gunStarted || (now >= planned - 60 * 60_000 && now <= planned + 24 * 60 * 60_000);
  if (!open && !entry.self_started_at) return null;

  const set = async (undo: boolean) => {
    setBusy(true);
    await act(() => runAction('self_start_race', { entryId: entry.id, undo }, token), undo ? 'Taken off the running list.' : 'Your clock is running. Go well.');
    setBusy(false);
  };
  const share = async () => {
    const url = `${window.location.origin}/tv/${raceId}${entry.bib ? `?bib=${entry.bib}` : ''}`;
    if (navigator.share) await navigator.share({ title: `Follow ${entry.runner_name}`, url }).catch(() => undefined);
    else await act(() => navigator.clipboard.writeText(url), 'Link copied. Send it to whoever is following you.');
  };

  return (
    <Card className="flex flex-col gap-2 p-4">
      {entry.self_started_at ? (
        <>
          <strong className="text-[18px]">
            {entry.runner_name}: running for {runningFor(entry.self_started_at, now)}
          </strong>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => void share()}>Share with family</Button>
            <Button variant="ghost" disabled={busy} onClick={() => void set(true)}>I have not started</Button>
          </div>
        </>
      ) : (
        <>
          <Button variant="primary" disabled={busy} onClick={() => void set(false)}>
            I have started{entry.bib ? ` (bib ${entry.bib})` : ''}
          </Button>
          <p className="m-0 text-[13px] text-muted">Shows your name and how long you have been running on the race TV. Your location is not shared. Official times still come from the finish line.</p>
        </>
      )}
    </Card>
  );
}
