import { useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { instantIn } from '@chabuka/shared';
import type { PoolTableRow } from '../../lib/pool';
import { whatsappShare } from '../../lib/leagues';
import { myToday, myZone } from '../../lib/place';
import { buttonClass } from '../ui';
import { Field, fieldCls } from '../tie/parts';

export const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: myZone() }) : '';

/** Do something, and say plainly when it did not work. */
export function useRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

/** A date and a time, on the clock of the person setting it. */
export function DateTime({ value, onChange }: { value: { date: string; time: string }; onChange: (v: { date: string; time: string }) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="Date"><input className={fieldCls} type="date" min={myToday()} value={value.date} onChange={(e) => onChange({ ...value, date: e.target.value })} /></Field>
      <Field label="Start"><input className={fieldCls} type="time" value={value.time} onChange={(e) => onChange({ ...value, time: e.target.value })} /></Field>
    </div>
  );
}
export const toInstant = (v: { date: string; time: string }) => instantIn(v.date, v.time, myZone()).toISOString();
export function fromInstant(iso: string): { date: string; time: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: myZone(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p['year']}-${p['month']}-${p['day']}`, time: `${p['hour']}:${p['minute']}` };
}

export function ShareButton({ text, label = 'Share' }: { text: string; label?: string }) {
  return (
    <a className={buttonClass('secondary', 'sm')} href={whatsappShare(text)} target="_blank" rel="noreferrer" aria-label={`${label} on WhatsApp`}>
      <MessageCircle size={15} aria-hidden="true" /> {label}
    </a>
  );
}

export function PoolTable({ rows }: { rows: PoolTableRow[] }) {
  return (
    <table className="w-full text-[14px]">
      <thead className="text-left text-[12px] text-muted">
        <tr>
          <th className="w-7 py-1" aria-label="Place" />
          <th className="py-1">Player</th>
          <th className="px-1.5 text-right" title="Played">P</th>
          <th className="px-1.5 text-right" title="Won">W</th>
          <th className="px-1.5 text-right" title="Lost">L</th>
          <th className="pl-1.5 text-right">Frames</th>
        </tr>
      </thead>
      <tbody className="tnum">
        {rows.map((r, i) => (
          <tr key={r.id} className="border-t border-line">
            <td className="py-2 text-muted">{i + 1}</td>
            <td className="py-2 font-semibold">{r.name}</td>
            <td className="px-1.5 text-right">{r.played}</td>
            <td className="px-1.5 text-right font-bold">{r.won}</td>
            <td className="px-1.5 text-right">{r.lost}</td>
            <td className="pl-1.5 text-right">{r.framesFor}-{r.framesAgainst}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
