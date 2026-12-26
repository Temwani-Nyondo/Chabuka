import { useState } from 'react';
import { X } from 'lucide-react';
import { API_BASE } from '../lib/api';
import type { NeedsItem } from '@chabuka/shared';
import { Card, ListRow, Section } from './ui';
import { SportTile } from './ui/sport';

/** Reminders a person can clear or snooze. */
const DISMISSIBLE: NeedsItem['kind'][] = ['result', 'confirm', 'dispute', 'entries', 'challenge'];

const stamp = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// "Needs you" on Home: at most three at a time, each reminder can be snoozed for a week or cleared for good, and the
// whole list cleared at once. Clearing never changes the game: the score can still be added from the game page.

async function post(path: string, token: string, body: unknown) {
  const res = await fetch(`${API_BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error('Could not save that.');
}

export default function NeedsYouList({ items, token, onChange }: { items: NeedsItem[]; token: string; onChange: (next: NeedsItem[]) => void }) {
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const shown = all ? items : items.slice(0, 3);
  const drop = (i: NeedsItem, days?: number) => {
    onChange(items.filter((x) => x.id !== i.id));
    void post('/api/prompts/dismiss', token, { kind: i.kind, targetId: i.target, ...(days ? { days } : {}) }).catch(() => undefined);
  };
  const clearable = items.filter((i) => DISMISSIBLE.includes(i.kind));
  return (
    <Section
      title="Needs you"
      count={items.length}
      action={
        clearable.length ? (
          <button
            type="button"
            className="cursor-pointer border-0 bg-transparent text-[13px] font-semibold text-muted underline"
            onClick={() => {
              onChange(items.filter((i) => !DISMISSIBLE.includes(i.kind)));
              void post('/api/prompts/clear', token, { items: clearable.map((i) => ({ kind: i.kind, targetId: i.target })) }).catch(() => undefined);
            }}
          >
            Clear all
          </button>
        ) : undefined
      }
    >
      <Card className="overflow-hidden">
        {shown.map((n) => (
          <div key={n.id} className="flex items-stretch [&+&]:border-t [&+&]:border-line">
            <div className="min-w-0 flex-1">
              <ListRow
                to={n.to}
                chevron={false}
                leading={n.sport ? <SportTile name={n.sport} /> : undefined}
                title={<span className="block whitespace-normal leading-snug">{n.title}</span>}
                sub={[n.when ? stamp(n.when) : '', n.sub].filter(Boolean).join(', ')}
                trailing={<span className="shrink-0 rounded-[10px] bg-brand px-3 py-2 text-[13px] font-bold text-on-brand">{n.cta}</span>}
              />
            </div>
            {DISMISSIBLE.includes(n.kind) ? (
              <div className="flex shrink-0 flex-col justify-center gap-1 pr-2">
                <button type="button" aria-label="Clear this reminder" title="Clear" className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-muted hover:bg-surface-2" onClick={() => drop(n)}>
                  <X size={16} />
                </button>
                <button type="button" className="cursor-pointer border-0 bg-transparent text-[11px] text-muted underline" onClick={() => drop(n, 7)}>
                  Not now
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </Card>
      {items.length > 3 ? (
        <button type="button" className="mt-2 cursor-pointer border-0 bg-transparent text-[13px] font-semibold text-muted underline" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show ${items.length - 3} more`}
        </button>
      ) : null}
    </Section>
  );
}
