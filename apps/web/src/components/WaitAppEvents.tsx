import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { Card, Section } from './ui';
import { fetchWaitAppEvents } from '../lib/waitapp';
import type { WaitAppEvent } from '../lib/waitapp';
import { myZone } from '../lib/place';

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: myZone() });
const price = (e: WaitAppEvent) => (e.fromPrice > 0 ? `From ${e.currency} ${e.fromPrice.toLocaleString('en-GB')}` : 'Free');
const places = (n: number | null) => (n === null ? null : n <= 0 ? 'Full' : `${n} place${n === 1 ? '' : 's'} left`);

/** Sport events from organisers on WaitApp: seen here, booked there. */
export default function WaitAppEvents({ show }: { show: (e: WaitAppEvent) => boolean }) {
  const [events, setEvents] = useState<WaitAppEvent[]>([]);
  useEffect(() => {
    let stop = false;
    void fetchWaitAppEvents().then((list) => {
      if (!stop) setEvents(list);
    });
    return () => {
      stop = true;
    };
  }, []);
  const shown = events.filter(show).slice(0, 10);
  if (!shown.length) return null;
  return (
    <Section title="Booked on WaitApp">
      <div className="flex flex-col gap-2.5">
        {shown.map((e) => (
          <a key={e.id} href={e.url} target="_blank" rel="noreferrer" className="card-link">
            <Card className="flex items-center justify-between gap-3 p-3.5">
              <span className="min-w-0">
                <strong className="block text-[15px]">{e.title}</strong>
                <span className="block text-[13px] text-muted">{[when(e.startsAt), e.place ?? e.city, e.organiser].filter(Boolean).join(' · ')}</span>
                <span className="block text-[13px] font-semibold">{[price(e), places(e.placesLeft)].filter(Boolean).join(' · ')}</span>
              </span>
              <ExternalLink size={18} className="shrink-0 text-muted" />
            </Card>
          </a>
        ))}
      </div>
    </Section>
  );
}
