import { useEffect, useState } from 'react';
import { formatMoney, INCLUDED_PLACES, PERSON_TABLE_MAX_DAYS } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { fetchPlanPrices, type PlanPrices } from '../lib/fees';
import { isNativeApp } from '../native/platform';
import { Card, PageHeader } from '../components/ui';

// What is free, what has a yearly fee, and who pays it. No prices inside the Android app (Google's billing rules).

const PLANS = [
  { kind: null, name: 'People and circles', who: 'Players, fans and organisers', items: ['Play, follow and book venues', 'Circles, casual games and polls', `Run tournaments, races, golf days and pool nights of any size. A table of fixtures runs up to ${PERSON_TABLE_MAX_DAYS} days`, 'Sell entries and tickets'] },
  { kind: 'team', name: 'Team', who: 'Its captain, its owner, a circle admin or an organiser pays', items: ['Enter competitions and challenges', 'Squads, line-ups and invites', 'A playing record under one name'] },
  { kind: 'organisation', name: 'Club or organisation', who: 'Its director or admin pays', items: [`${INCLUDED_PLACES.organisation} teams of its own included, more are the team price each`, 'Leagues and seasons', 'Staff, members and events in its name'] },
  { kind: 'school', name: 'School, college or university', who: 'Its director or admin pays', items: [`${INCLUDED_PLACES.school} teams of its own included, more are the team price each`, 'Leagues, seasons and school activities', 'Houses, points and grounds. House and class teams are free'] },
] as const;

export default function PlansPage() {
  const { session } = useAuth();
  const token = session?.access_token;
  const [prices, setPrices] = useState<PlanPrices | null>(null);
  useEffect(() => {
    if (!token || isNativeApp()) return;
    fetchPlanPrices(token).then(setPrices).catch(() => undefined);
  }, [token]);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 pb-28 pt-3 lg:pb-8">
      <PageHeader title="Plans" sub="People gather free. Teams pay to compete. Organisations pay to run things that last." back="/" />
      {PLANS.map((p) => {
        const price = p.kind ? prices?.prices[p.kind] : null;
        return (
          <Card key={p.name} className="flex flex-col gap-1.5 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="m-0 text-[18px]">{p.name}</h2>
              <strong className="text-[15px]">{!p.kind ? 'Free' : price ? `${formatMoney(price.amount, price.currency)} a year` : 'Yearly fee'}</strong>
            </div>
            <p className="m-0 text-[13px] text-muted">{p.who}</p>
            <ul className="m-0 pl-5 text-[14px]">
              {p.items.map((i) => <li key={i}>{i}</li>)}
            </ul>
          </Card>
        );
      })}
      <p className="m-0 text-[13px] text-muted">
        {prices?.on ? `New teams and organisations get ${prices.trialDays} free days. ` : ''}
        When money is paid through Chabuka there is a service fee of 5%, with a minimum of K5 in Zambia. Venues have a free page and pay 5% on online bookings.
        When a fee runs out there are 14 more days, and nothing is deleted after that.
      </p>
    </div>
  );
}
