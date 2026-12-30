import { useCallback, useEffect, useState } from 'react';
import ServiceFeeNote from '../components/ServiceFeeNote';
import { useNavigate, useParams } from 'react-router-dom';
import { Check, ChevronLeft, ExternalLink } from 'lucide-react';
import { formatMoney } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { addMoneyItem, closeMoneyItem, fetchMoney, markMoneyPaid, membershipLink, type MoneyItem, type MoneyKind, type MoneyPageData } from '../lib/money';
import { longDay } from '../lib/venueBooking';
import TicketAccountCard from '../components/TicketAccountCard';
import { Button, Card, ErrorNote, PageHeader, Segmented } from '../components/ui';

const money = (n: number, currency: string | null) => (currency ? formatMoney(n, currency) : String(n));

/** A team's, club's, school's or circle's money: what is asked for, what I owe, and, for those who run it, who has paid. */
export default function MoneyPage() {
  const { kind = 'team', id = '' } = useParams<{ kind: MoneyKind; id: string }>();
  const { session } = useAuth();
  const token = session?.access_token;
  const navigate = useNavigate();
  const [page, setPage] = useState<MoneyPageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!token) return;
    fetchMoney(token, kind, id)
      .then(setPage)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load the money page.'));
  }, [token, kind, id]);
  useEffect(load, [load]);

  const attempt = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 pb-28 pt-3 lg:pb-8">
      <button type="button" onClick={() => navigate(-1)} className="-ml-1 inline-flex h-9 items-center gap-1 self-start text-[14px] font-semibold text-ink">
        <ChevronLeft size={20} /> Back
      </button>
      <PageHeader title="Money" sub="Membership fees and fundraisers. Paid on WaitApp." />
      <ErrorNote>{error}</ErrorNote>
      {notice ? <p className="m-0 rounded-xl bg-surface-2 p-3 text-[14px]">{notice}</p> : null}
      {!page ? (error ? null : <p className="loading">Loading...</p>) : null}
      {page?.canManage && token ? <TicketAccountCard token={token} kind={kind} id={id} name="this" /> : null}
      {page && !page.items.length ? <p className="m-0 text-[14px] text-muted">Nothing has been asked for yet.</p> : null}
      {page?.items.map((item) => (
        <Item
          key={item.id}
          item={item}
          manage={page.canManage}
          busy={busy}
          onPay={(memberId) =>
            void attempt(async () => {
              window.location.href = await membershipLink(token!, item.id, memberId);
            })
          }
          onMark={(memberId, paid) => void attempt(() => markMoneyPaid(token!, item.id, memberId, paid))}
          onClose={() => {
            if (window.confirm(`Close "${item.title}"? Nobody can pay it from here after that.`)) void attempt(() => closeMoneyItem(token!, item.id));
          }}
        />
      ))}
      {page?.canManage && page.hasAccount && token ? (
        <AddItem
          busy={busy}
          onAdd={(input) =>
            void attempt(async () => {
              const out = await addMoneyItem(token, kind, id, input);
              setNotice(out.checking ? 'Saved. WaitApp checks each new payment before it opens.' : 'Saved.');
            })
          }
        />
      ) : null}
    </div>
  );
}

function Item({ item, manage, busy, onPay, onMark, onClose }: { item: MoneyItem; manage: boolean; busy: boolean; onPay: (memberId: string) => void; onMark: (memberId: string, paid: boolean) => void; onClose: () => void }) {
  const membership = item.kind === 'membership';
  const owing = item.members.filter((m) => !m.paid).length;
  return (
    <Card className="flex flex-col gap-2.5 p-4">
      <div>
        <strong className="block text-[16px]">{item.title}</strong>
        <span className="block text-[13px] text-muted">
          {[membership ? money(item.amount, item.currency) : `Gifts from ${money(item.amount, item.currency)}`, item.dueOn ? `due ${longDay(item.dueOn)}` : null, item.closed ? 'closed' : null].filter(Boolean).join(' · ')}
        </span>
      </div>
      {!membership ? (
        <p className="m-0 text-[14px]">
          <strong>{money(item.raised, item.currency)}</strong> raised{item.goal ? ` of ${money(item.goal, item.currency)}` : ''} from {item.payments} gift{item.payments === 1 ? '' : 's'}
        </p>
      ) : null}
      {item.giveUrl ? (
        <a href={item.giveUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 self-start rounded-[10px] border border-line px-3 text-[13px] font-bold text-ink no-underline hover:bg-surface-2">
          Give <ExternalLink size={14} />
        </a>
      ) : null}
      {item.mine.map((m) => (
        <div key={m.memberId} className="flex items-center justify-between gap-3">
          <span className="text-[14px]">{m.name}</span>
          {m.paid ? (
            <span className="inline-flex items-center gap-1 text-[13px] font-semibold text-brand-text">
              <Check size={15} /> Paid
            </span>
          ) : item.closed ? (
            <span className="text-[13px] text-muted">Not paid</span>
          ) : (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => onPay(m.memberId)}>
              Pay
            </Button>
          )}
        </div>
      ))}
      {manage && membership ? (
        <details className="border-t border-line pt-2">
          <summary className="cursor-pointer py-1.5 text-[14px] font-semibold">
            Who has paid: {item.members.length - owing} of {item.members.length}
          </summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-1.5 p-0">
            {item.members.map((m) => (
              <li key={m.memberId} className="flex items-center justify-between gap-3 text-[14px]">
                <span>{m.name}</span>
                {m.paid && !m.byHand ? (
                  <span className="text-[13px] font-semibold text-brand-text">Paid on WaitApp</span>
                ) : (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => onMark(m.memberId, !m.paid)}>
                    {m.paid ? 'Paid by hand · undo' : 'Mark as paid'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {manage && !item.closed ? (
        <Button size="sm" variant="ghost" className="self-start" disabled={busy} onClick={onClose}>
          Close
        </Button>
      ) : null}
    </Card>
  );
}

function AddItem({ busy, onAdd }: { busy: boolean; onAdd: (input: { kind: 'membership' | 'fundraiser'; title: string; amount: number; goal?: number; dueOn?: string }) => void }) {
  const [kind, setKind] = useState<'membership' | 'fundraiser'>('membership');
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [goal, setGoal] = useState('');
  const [dueOn, setDueOn] = useState('');
  const ready = title.trim().length >= 2 && Number(amount) >= 1;
  return (
    <Card className="flex flex-col gap-2.5 p-4">
      <strong className="text-[15px]">Ask for money</strong>
      <Segmented<'membership' | 'fundraiser'> label="What kind" value={kind} onChange={setKind} options={[{ value: 'membership', label: 'Membership fee' }, { value: 'fundraiser', label: 'Fundraiser' }]} />
      <label className="field">
        What it is for
        <input className="input" value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'membership' ? '2027 membership' : 'New kit'} />
      </label>
      <label className="field">
        {kind === 'membership' ? 'Each member pays' : 'Smallest gift'}
        <input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <ServiceFeeNote />
      {kind === 'membership' ? (
        <label className="field">
          Due by (optional)
          <input className="input" type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
        </label>
      ) : (
        <label className="field">
          Goal (optional)
          <input className="input" inputMode="decimal" value={goal} onChange={(e) => setGoal(e.target.value)} />
        </label>
      )}
      <p className="m-0 text-[13px] text-muted">WaitApp takes 2.5% of what is paid through it.</p>
      <Button
        className="self-start"
        disabled={busy || !ready}
        onClick={() => onAdd({ kind, title: title.trim(), amount: Number(amount), ...(kind === 'fundraiser' && Number(goal) > 0 ? { goal: Number(goal) } : {}), ...(kind === 'membership' && dueOn ? { dueOn } : {}) })}
      >
        {busy ? 'Saving...' : 'Add'}
      </Button>
    </Card>
  );
}
