import { useEffect, useState } from 'react';
import { BadgeCheck, CircleAlert } from 'lucide-react';
import { formatMoney } from '@chabuka/shared';
import { fetchFees, payFee, type FeeStatus } from '../lib/fees';
import { longDay } from '../lib/venueBooking';
import { isNativeApp } from '../native/platform';
import { Button, Card, ErrorNote } from './ui';

// Where one team's (or school's) yearly fee stands, with the way to pay it. Shown only once fees are switched on, and
// only to people who may pay. Inside the Android app there is no price and no pay button (Google's billing rules).

export default function FeeCard({ token, teamId, orgId, label }: { token: string; teamId?: string; orgId?: string; label?: string }) {
  const [status, setStatus] = useState<FeeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchFees(token, teamId ? [teamId] : [], orgId)
      .then((s) => live && setStatus(s))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [token, teamId, orgId]);

  const fee = teamId ? status?.teams[0] : status?.school;
  if (!status?.on || !fee || fee.state === 'free' || fee.state === 'off') return null;

  const who = teamId && status.teams[0]?.schoolId ? 'The yearly fee for all its teams' : 'Yearly fee';
  const line = {
    paid: `Paid until ${fee.until ? longDay(fee.until) : ''}`,
    grace: `Ran out. Everything keeps working until ${fee.until ? longDay(fee.until) : ''}`,
    trial: `Free until ${fee.until ? longDay(fee.until) : ''}`,
    name: 'Only a name until its captain claims it.',
    listed: 'Due. Squads, line-ups, invites and challenges are locked. Fixtures and the table carry on.',
  }[fee.state];
  const due = fee.state !== 'paid' && fee.state !== 'name';
  const outlasts = teamId ? status.teams[0]?.outlasts : undefined;
  const price = !isNativeApp() && fee.price ? `${formatMoney(fee.price.amount, fee.price.currency)} a year` : null;

  const pay = async () => {
    setBusy(true);
    setError(null);
    try {
      const school = teamId ? status.teams[0]?.schoolId : orgId;
      await payFee(token, school ? { orgId: school, ...(teamId ? { teamIds: [teamId] } : {}) } : { teamIds: [teamId!] });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the payment.');
      setBusy(false);
    }
  };

  return (
    <Card className="flex flex-col gap-2 p-4">
      <div className="flex items-start gap-3">
        {fee.active ? <BadgeCheck size={20} className="mt-0.5 shrink-0 text-brand" /> : <CircleAlert size={20} className="mt-0.5 shrink-0 text-danger" />}
        <p className="m-0 flex-1 text-[14px]">
          <strong>{label ? `${label}: ` : ''}{who}{price ? ` · ${price}` : ''}</strong>
          <span className="block text-muted">{line}</span>
          <a href="/plans" className="text-[13px] font-semibold text-ink underline">See plans</a>
          {outlasts ? <span className="block text-muted">{outlasts.name} runs to {longDay(outlasts.endsOn)}. Renewing now adds a year to your date.</span> : null}
        </p>
        {!isNativeApp() ? (
          <Button size="sm" variant={due ? 'primary' : 'secondary'} disabled={busy} onClick={() => void pay()}>
            {due ? 'Pay' : 'Renew'}
          </Button>
        ) : null}
      </div>
      {!isNativeApp() && status.receipts?.length ? (
        <details>
          <summary className="cursor-pointer text-[13px] font-semibold">Receipts</summary>
          <ul className="m-0 mt-1 flex list-none flex-col gap-1.5 p-0 text-[13px] text-muted">
            {status.receipts.map((r) => (
              <li key={r.reference}>
                {formatMoney(r.amount, r.currency)} paid on {longDay(r.paidAt.slice(0, 10))} for {r.names}
                {r.coversTo ? `, covering to ${longDay(r.coversTo)}` : ''}. Reference {r.reference}.
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <ErrorNote>{error}</ErrorNote>
    </Card>
  );
}
