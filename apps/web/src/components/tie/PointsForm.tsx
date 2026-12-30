import { useState } from 'react';
import { pointsLine } from '@chabuka/shared';
import type { ExtraPoints, PointsRule } from '@chabuka/shared';
import { Button, ErrorNote } from '../ui';
import { Check, Num } from './parts';

export type PointsBody = Omit<PointsRule, 'extra'> & ExtraPoints & { everyDivision: boolean };

/** What a win, draw and loss are worth, and anything on top. The table is worked out again from every result. */
export default function PointsForm({ saved, unit, divisions = 1, busy, error, onSave }: { saved: PointsRule; unit: string; divisions?: number; busy: boolean; error: string | null; onSave: (body: PointsBody) => void }) {
  const [base, setBase] = useState({ win: saved.win, draw: saved.draw, loss: saved.loss });
  const [extra, setExtra] = useState<ExtraPoints>(saved.extra ?? { perScore: 0, cleanWin: 0, closeLoss: null, forfeitPenalty: 0 });
  const [every, setEvery] = useState(divisions > 1);
  const one = unit.replace(/s$/, '');
  const num = (label: string, value: number, max: number, set: (n: number) => void, hint?: string) => <Num label={label} hint={hint} min={0} max={max} value={value} onChange={(n) => set(n ?? 0)} />;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-3 gap-2">
        {num('Win', base.win, 10, (win) => setBase((b) => ({ ...b, win })))}
        {num('Draw', base.draw, 10, (draw) => setBase((b) => ({ ...b, draw })))}
        {num('Loss', base.loss, 10, (loss) => setBase((b) => ({ ...b, loss })))}
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-4">
        <strong className="text-[14px]">On top of that</strong>
        <div className="grid grid-cols-2 gap-3">
          {num(`For each ${one}`, extra.perScore, 5, (perScore) => setExtra((x) => ({ ...x, perScore })))}
          {num('For a win to nil', extra.cleanWin, 10, (cleanWin) => setExtra((x) => ({ ...x, cleanWin })))}
        </div>
        <Check label="Points for a close loss" on={!!extra.closeLoss} onChange={(on) => setExtra((x) => ({ ...x, closeLoss: on ? { within: 1, points: 1 } : null }))} />
        {extra.closeLoss ? (
          <div className="grid grid-cols-2 gap-3">
            <Num label="Losing by up to" min={1} max={50} value={extra.closeLoss.within} onChange={(n) => setExtra((x) => ({ ...x, closeLoss: { points: x.closeLoss?.points ?? 1, within: n ?? 1 } }))} />
            <Num label="is worth" min={1} max={10} value={extra.closeLoss.points} onChange={(n) => setExtra((x) => ({ ...x, closeLoss: { within: x.closeLoss?.within ?? 1, points: n ?? 1 } }))} />
          </div>
        ) : null}
        {num('Taken off a team that doesn’t turn up', extra.forfeitPenalty, 20, (forfeitPenalty) => setExtra((x) => ({ ...x, forfeitPenalty })))}
      </div>
      {divisions > 1 ? <Check label="Use this in every division" on={every} onChange={setEvery} /> : null}
      <p className="m-0 rounded-xl bg-surface-2 px-3 py-2 text-[14px]">{pointsLine({ ...base, extra }, unit)}</p>
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" disabled={busy} onClick={() => onSave({ ...base, ...extra, everyDivision: divisions > 1 && every })}>Save</Button>
    </div>
  );
}
