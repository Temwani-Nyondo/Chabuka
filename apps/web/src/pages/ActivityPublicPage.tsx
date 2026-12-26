import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import Board, { Table } from '../components/activity/Board';
import * as api from '../lib/activities';
import type { ActivityBoardView } from '../lib/activities';
import { Button, ErrorNote, Skeleton } from '../components/ui';

// An activity's public table and results, without an account. ?view=tv is for a screen at the ground and keeps itself
// up to date; ?view=print is for paper.

export default function ActivityPublicPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const mode = params.get('view');
  const [view, setView] = useState<ActivityBoardView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () => api.fetchPublicActivity(id).then((v) => { setView(v); setError(null); }).catch((e: Error) => setError(e.message));
    void load();
    if (mode !== 'tv') return;
    const timer = window.setInterval(load, 20_000);
    return () => window.clearInterval(timer);
  }, [id, mode]);

  if (!view) return <div className="mx-auto max-w-2xl px-4 py-6">{error ? <ErrorNote>{error}</ErrorNote> : <Skeleton className="h-64" />}</div>;
  return (
    <div className={mode === 'tv' ? 'mx-auto flex max-w-5xl flex-col gap-5 px-6 py-6 text-[1.4rem] [&_table]:text-[1.5rem]' : 'mx-auto flex max-w-2xl flex-col gap-4 px-4 pb-16 pt-4'}>
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="m-0 text-[1.6em] font-bold">{view.name}</h1>
          <p className="m-0 text-muted">{[view.host.name, view.date ? new Date(view.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : null].filter(Boolean).join(' · ')}</p>
        </div>
        {mode === 'print' ? (
          <span className="flex gap-2 print:hidden">
            <Link to={`/a/${id}`} className="btn">Back</Link>
            <Button variant="primary" onClick={() => window.print()}>Print</Button>
          </span>
        ) : null}
      </header>
      {mode === 'tv' ? <Table view={view} /> : <Board view={view} />}
    </div>
  );
}
