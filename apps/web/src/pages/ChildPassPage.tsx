import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { LogoMark, Button, ErrorNote } from '../components/ui';
import { fieldCls } from '../components/CompetitionForms';
import { passAnswer, passView } from '../lib/family';
import type { ChildDashboard } from '../lib/family';
import { WeekList } from './FamilyPage';

// A child's pass (under 16, no login): their games, changes, results and team news. Opened from the link a parent or
// guardian made; a PIN if they set one. Nothing else can be done from here.

export default function ChildPassPage() {
  const { token = '' } = useParams();
  const [data, setData] = useState<ChildDashboard | null>(null);
  const [needPin, setNeedPin] = useState(false);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const open = useCallback(
    async (withPin?: string) => {
      setBusy(true);
      setError(null);
      try {
        setData(await passView(token, withPin));
        setNeedPin(false);
      } catch (e) {
        const err = e as Error & { status?: number };
        if (err.status === 401) {
          setNeedPin(true);
          if (withPin) setError(err.message);
        } else setError(err.message);
      } finally {
        setBusy(false);
      }
    },
    [token],
  );
  useEffect(() => {
    void open();
  }, [open]);

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col gap-4 bg-bg px-4 pb-16 pt-6">
      <div className="flex items-center gap-2">
        <LogoMark size={28} />
        <strong className="text-[17px]">{data ? `${data.firstName}'s games` : 'Chabuka'}</strong>
      </div>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {needPin ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void open(pin);
          }}
        >
          <label className="flex flex-col gap-1.5 text-[14px] font-semibold">
            Enter your PIN
            <input className={fieldCls} inputMode="numeric" maxLength={4} autoFocus value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
          </label>
          <Button type="submit" variant="primary" disabled={busy || pin.length !== 4}>
            Open
          </Button>
        </form>
      ) : null}
      {data ? (
        <WeekList
          data={data}
          onAnswer={
            data.canSetAvailability
              ? (pollId, response) => {
                  void passAnswer(token, pollId, response, pin || undefined)
                    .then(() => open(pin || undefined))
                    .catch((e: Error) => setError(e.message));
                }
              : undefined
          }
        />
      ) : null}
      {data && !data.canSetAvailability && data.polls.length > 0 ? (
        <p className="text-[13px] text-muted">Your parent or guardian answers these for you.</p>
      ) : null}
    </div>
  );
}
