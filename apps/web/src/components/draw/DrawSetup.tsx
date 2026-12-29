import { useState } from 'react';
import { ArrowDown, ArrowUp, Eye, Shuffle } from 'lucide-react';
import { SEEDING_LABELS, isDrawFormat, secondChanceCuts } from '@chabuka/shared';
import type { SeedingMethod } from '@chabuka/shared';
import { Button, Card, Chip, ErrorNote, Segmented, cx } from '../ui';
import DrawView from './DrawView';
import { boxesFromPreview } from '../../lib/draw';
import type { DrawPreview } from '../../lib/pool';

// "Make the draw": how it is seeded, the draw options for the format, and a preview before anything is saved. The same
// for team competitions and pool events; the page passes in how to save and how to preview.

export interface DrawSettingsValue {
  seedingMethod: SeedingMethod;
  protectedSeeds: number;
  thirdPlace: boolean;
  secondChanceUntil: number | null;
}

type Seed = { seed: number; id: string; name: string };

export default function DrawSetup({
  format,
  entrants,
  value,
  noun,
  ratingHelp,
  onChange,
  loadPreview,
  saveOrder,
}: {
  format: string;
  /** Confirmed entrants now. */
  entrants: number;
  value: DrawSettingsValue;
  /** "teams" or "players". */
  noun: string;
  /** What "by rating" means for this sport, in a few words. */
  ratingHelp: string;
  onChange: (patch: Partial<DrawSettingsValue>) => Promise<void>;
  loadPreview: () => Promise<DrawPreview<Seed>>;
  saveOrder: (order: string[]) => Promise<void>;
}) {
  const [preview, setPreview] = useState<DrawPreview<Seed> | null>(null);
  const [order, setOrder] = useState<Seed[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draw = isDrawFormat(format);
  const cuts = format === 'second_chance' ? secondChanceCuts(entrants) : [];

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };
  const refresh = () =>
    run(async () => {
      const p = await loadPreview();
      setPreview(p);
      setOrder(p.seeds);
    });
  const change = (patch: Partial<DrawSettingsValue>) =>
    run(async () => {
      await onChange(patch);
      if (preview) {
        const p = await loadPreview();
        setPreview(p);
        setOrder(p.seeds);
      }
    });
  const move = (i: number, by: -1 | 1) => {
    if (!order) return;
    const next = [...order];
    const j = i + by;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j] as Seed, next[i] as Seed];
    setOrder(next.map((s, k) => ({ ...s, seed: k + 1 })));
  };
  const orderChanged = !!order && !!preview && order.some((s, i) => s.id !== preview.seeds[i]?.id);

  return (
    <Card className="flex flex-col gap-4 p-3.5">
      <div className="flex flex-col gap-2">
        <span className="text-[13px] font-bold">Seeding</span>
        <Segmented<SeedingMethod>
          label="Seeding"
          value={value.seedingMethod}
          onChange={(v) => void change({ seedingMethod: v })}
          options={(['random', 'rating', 'manual'] as const).map((m) => ({ value: m, label: m === 'manual' ? 'Your order' : m === 'rating' ? 'By rating' : 'Random' }))}
        />
        <p className="m-0 text-[13px] text-muted">
          {value.seedingMethod === 'random'
            ? `A fair random draw of the ${noun}.`
            : value.seedingMethod === 'rating'
              ? `Strongest first, by ${ratingHelp}. Top seeds meet as late as possible.`
              : `You set the order. Seed 1 and seed 2 can only meet in the final.`}
        </p>
        {value.seedingMethod === 'random' && draw ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[13px] font-semibold">Keep the top apart</span>
            {[0, 2, 4, 8].filter((n) => n === 0 || n < entrants).map((n) => (
              <Chip key={n} on={value.protectedSeeds === n} onClick={() => void change({ protectedSeeds: n })}>
                {n === 0 ? 'No' : `Top ${n}`}
              </Chip>
            ))}
          </div>
        ) : null}
      </div>

      {format === 'second_chance' && cuts.length ? (
        <div className="flex flex-col gap-2">
          <span className="text-[13px] font-bold">Straight knockout from</span>
          <div className="flex flex-wrap gap-1.5">
            {cuts.map((n) => (
              <Chip key={n} on={(value.secondChanceUntil ?? 8) === n} onClick={() => void change({ secondChanceUntil: n })}>
                {n === 2 ? 'The final' : n === 4 ? 'Semi-finals' : n === 8 ? 'Quarter-finals' : `Last ${n}`}
              </Chip>
            ))}
          </div>
          <p className="m-0 text-[13px] text-muted">Everyone plays at least twice; a first loss sends {noun === 'teams' ? 'a team' : 'a player'} to the second-life side.</p>
        </div>
      ) : null}

      {format === 'knockout' || format === 'second_chance' ? (
        <label className="flex items-center gap-2 text-[14px] font-semibold">
          <input type="checkbox" checked={value.thirdPlace} onChange={(e) => void change({ thirdPlace: e.target.checked })} className="h-4 w-4" />
          Play a third-place match
        </label>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button size="sm" icon={<Eye size={15} />} disabled={busy || entrants < 2} onClick={() => void refresh()}>
          {busy ? 'Working...' : preview ? 'Refresh the preview' : 'Preview the draw'}
        </Button>
        {preview && value.seedingMethod === 'random' ? (
          <Button size="sm" variant="ghost" icon={<Shuffle size={15} />} disabled={busy} onClick={() => void refresh()}>
            Shuffle again
          </Button>
        ) : null}
      </div>
      {error ? <ErrorNote>{error}</ErrorNote> : null}

      {preview && order ? (
        <div className="flex flex-col gap-3">
          {preview.note ? <p className="m-0 text-[12px] font-semibold text-muted">{preview.note}</p> : null}
          <div className="flex flex-col gap-1">
            <span className="text-[13px] font-bold">Seeds</span>
            <ol className="m-0 flex list-none flex-col gap-1 p-0">
              {order.map((s, i) => (
                <li key={s.id} className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5">
                  <span className="tnum w-6 text-[13px] font-extrabold text-muted">{s.seed}</span>
                  <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{s.name}</span>
                  <button type="button" aria-label={`Move ${s.name} up`} disabled={i === 0 || busy} onClick={() => move(i, -1)} className={cx('grid h-7 w-7 place-items-center rounded-md text-ink hover:bg-line/40 disabled:opacity-25')}>
                    <ArrowUp size={15} />
                  </button>
                  <button type="button" aria-label={`Move ${s.name} down`} disabled={i === order.length - 1 || busy} onClick={() => move(i, 1)} className="grid h-7 w-7 place-items-center rounded-md text-ink hover:bg-line/40 disabled:opacity-25">
                    <ArrowDown size={15} />
                  </button>
                </li>
              ))}
            </ol>
            {orderChanged ? (
              <Button
                size="sm"
                variant="primary"
                className="mt-1 self-start"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await saveOrder(order.map((s) => s.id));
                    const p = await loadPreview();
                    setPreview(p);
                    setOrder(p.seeds);
                  })
                }
              >
                Use this order
              </Button>
            ) : null}
          </div>
          {preview.matches.length ? (
            <DrawView preview boxes={boxesFromPreview(preview.matches, new Map(order.map((s) => [s.id, s.seed])))} />
          ) : (
            <p className="m-0 text-[13px] text-muted">{SEEDING_LABELS[value.seedingMethod]}: the seeds set the groups or the fixture list.</p>
          )}
        </div>
      ) : null}
    </Card>
  );
}
