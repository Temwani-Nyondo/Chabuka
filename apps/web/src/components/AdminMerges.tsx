import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import * as api from '../lib/leagues';
import { Button, Card, ErrorNote, Section } from './ui';

export default function AdminMerges() {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const [merges, setMerges] = useState<Awaited<ReturnType<typeof api.fetchMerges>>['merges']>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    if (token) api.fetchMerges(token).then((r) => setMerges(r.merges)).catch(() => setMerges([]));
  }, [token]);
  useEffect(load, [load]);
  const decide = async (id: string, approve: boolean) => {
    setError(null);
    try {
      await api.decideMerge(token, id, approve);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    }
  };
  if (!merges.length) return null;
  return (
    <Section title="Team merges" count={merges.length}>
      <ErrorNote>{error}</ErrorNote>
      {merges.map((m) => (
        <Card key={m.id} className="flex flex-col gap-2 p-3.5">
          <span className="text-[14px]">Fold <strong>{m.dropName}</strong> into <strong>{m.keepName}</strong>{m.askedBy ? `, asked by ${m.askedBy}` : ''}</span>
          <span className="flex gap-2">
            <Button size="sm" variant="primary" onClick={() => window.confirm(`Merge ${m.dropName} into ${m.keepName}? This can't be undone.`) && void decide(m.id, true)}>Merge</Button>
            <Button size="sm" onClick={() => void decide(m.id, false)}>Decline</Button>
          </span>
        </Card>
      ))}
    </Section>
  );
}
