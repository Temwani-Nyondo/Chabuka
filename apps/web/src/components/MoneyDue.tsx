import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatMoney } from '@chabuka/shared';
import { fetchDues, type Due } from '../lib/money';
import { longDay } from '../lib/venueBooking';
import { Card, ListRow } from './ui';

/** Membership fees still to pay, for me and my children. Nothing when there are none. */
export default function MoneyDue({ token }: { token: string }) {
  const [dues, setDues] = useState<Due[]>([]);
  useEffect(() => {
    let live = true;
    fetchDues(token)
      .then((d) => live && setDues(d))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [token]);
  if (!dues.length) return null;
  return (
    <section className="flex flex-col gap-2" aria-label="To pay">
      <h2 className="m-0">To pay</h2>
      <Card>
        {dues.map((d) => (
          <Link key={`${d.itemId}:${d.memberName ?? ''}`} to={`/money/${d.kind}/${d.ownerId}`} className="block text-ink no-underline">
            <ListRow
              title={`${d.title}${d.memberName ? ` for ${d.memberName}` : ''}`}
              sub={[d.ownerName, d.currency ? formatMoney(d.amount, d.currency) : null, d.dueOn ? `due ${longDay(d.dueOn)}` : null].filter(Boolean).join(' · ')}
              chevron
            />
          </Link>
        ))}
      </Card>
    </section>
  );
}
