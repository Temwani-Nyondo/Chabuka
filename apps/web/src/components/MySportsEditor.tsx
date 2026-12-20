import { useEffect, useState } from 'react';
import type { Level, Sport } from '@chabuka/shared';
import { useAuth } from '../auth/AuthContext';
import { supabase } from '../lib/supabase';
import { fetchSports } from '../lib/matches';
import { sportLabel } from './GameCard';
import { Button, Chip, ErrorNote, Segmented } from './ui';

// The sports you play and your level. Setup no longer asks for these (an invite or a parent link gets you in with a
// name and an area), so they are picked here, from Settings or Today's "Pick your sports" nudge.

const LEVELS: { value: Level; label: string }[] = [
  { value: 'recreational', label: 'Recreational' },
  { value: 'intermediate', label: 'Intermediate' },
  { value: 'competitive', label: 'Competitive' },
];

export default function MySportsEditor() {
  const { user, refreshProfile } = useAuth();
  const [sports, setSports] = useState<Sport[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [level, setLevel] = useState<Level>('recreational');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchSports().then(setSports).catch(() => setSports([]));
    if (!supabase || !user) return;
    void supabase
      .from('user_sports')
      .select('sport_id,level')
      .eq('user_id', user.id)
      .then(({ data }) => {
        const rows = (data ?? []) as { sport_id: string; level: Level | null }[];
        setPicked(rows.map((r) => r.sport_id));
        if (rows[0]?.level) setLevel(rows[0].level);
      });
  }, [user]);

  const toggle = (id: string) => {
    setSaved(false);
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  };

  const save = async () => {
    if (!supabase || !user) return;
    setBusy(true);
    setError(null);
    try {
      const { error: dErr } = await supabase.from('user_sports').delete().eq('user_id', user.id);
      if (dErr) throw dErr;
      if (picked.length) {
        const { error: iErr } = await supabase.from('user_sports').insert(picked.map((sport_id) => ({ user_id: user.id, sport_id, level })));
        if (iErr) throw iErr;
      }
      await refreshProfile();
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save your sports.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Your sports">
        {sports.map((s) => (
          <Chip key={s.id} on={picked.includes(s.id)} onClick={() => toggle(s.id)}>
            {sportLabel(s.name)}
          </Chip>
        ))}
      </div>
      <Segmented<Level> label="Level" value={level} onChange={(v) => { setLevel(v); setSaved(false); }} options={LEVELS} />
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      <div className="flex items-center gap-3">
        <Button variant="primary" disabled={busy} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save sports'}
        </Button>
        {saved ? <span className="text-[13px] text-muted">Saved.</span> : null}
      </div>
    </>
  );
}
