import { useEffect, useState } from 'react';
import { schoolGet, type MyEntries } from '../lib/school';
import { longDay } from '../lib/venueBooking';
import { Card, ListRow } from './ui';

/** What I or my children are entered in at a coming sports day. Nothing when there is nothing. */
export default function SportsDayEntries({ token }: { token: string }) {
  const [list, setList] = useState<MyEntries['entries']>([]);
  useEffect(() => {
    let live = true;
    schoolGet<MyEntries>('/api/my-entries', token)
      .then((r) => live && setList(r.entries))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [token]);
  if (!list.length) return null;
  return (
    <section className="flex flex-col gap-2" aria-label="Sports day">
      <h2 className="m-0">Sports day</h2>
      <Card>
        {list.map((e) => (
          <ListRow key={`${e.activity}:${e.event}:${e.child ?? ''}`} title={`${e.event}${e.child ? `, ${e.child}` : ''}`} sub={[e.activity, longDay(e.date), e.place].filter(Boolean).join(' · ')} trailing={e.time ? <strong className="tnum">{e.time}</strong> : null} />
        ))}
      </Card>
    </section>
  );
}
