import { useCallback, useEffect, useState } from 'react';
import { fetchGameHistory } from '../lib/api';
import type { HistoryLine } from '@chabuka/shared';
import { useDataChanged } from '../lib/dataChanged';
import { Card, Section } from './ui';

const stamp = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Who scored, corrected, moved or took back this game, and when. Hidden until something has happened. */
export default function GameHistory({ token, kind, id }: { token: string; kind: 'match' | 'fixture'; id: string }) {
  const [lines, setLines] = useState<HistoryLine[]>([]);
  const load = useCallback(() => fetchGameHistory(token, kind, id).then(setLines).catch(() => undefined), [token, kind, id]);
  useEffect(() => void load(), [load]);
  useDataChanged(load);
  if (lines.length === 0) return null;
  return (
    <Section title="History">
      <Card className="overflow-hidden">
        <ol className="m-0 list-none p-0">
          {lines.map((l, i) => (
            <li key={`${l.at}-${i}`} className="flex flex-col gap-0.5 px-3.5 py-2.5 text-[14px] [&+&]:border-t [&+&]:border-line">
              <span className="font-semibold">
                {l.what}
                {l.newTime ? `: ${stamp(l.newTime)}` : ''}
              </span>
              {l.reason ? <span className="text-[13px]">{l.reason}</span> : null}
              <span className="text-[12px] text-muted">
                {l.who ? `${l.who}, ` : ''}
                {stamp(l.at)}
              </span>
            </li>
          ))}
        </ol>
      </Card>
    </Section>
  );
}
