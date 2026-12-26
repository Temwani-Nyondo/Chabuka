import { useEffect, useState } from 'react';
import { useAuth } from '../../auth/AuthContext';
import * as api from '../../lib/leagues';
import { fetchMyTeams } from '../../lib/teams';
import type { MyTeam } from '../../lib/teams';
import { fieldCls } from '../CompetitionForms';
import { Button, Card, ErrorNote, Section } from '../ui';

/** For someone who runs two records of one team: a Chabuka admin approves joining them. */
export default function MergeTeams({ token, team }: { token: string; team: { id: string; name: string; sport_id: string } }) {
  const { user } = useAuth();
  const [others, setOthers] = useState<MyTeam[]>([]);
  const [drop, setDrop] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!user) return;
    fetchMyTeams(user.id)
      .then((all) => setOthers(all.filter((t) => t.role !== 'player' && t.team.id !== team.id && t.team.sport_id === team.sport_id)))
      .catch(() => undefined);
  }, [user, team.id, team.sport_id]);
  if (!others.length) return null;

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.mergeTeams(token, team.id, drop);
      setNote('Sent. Chabuka checks it, then both histories come together here.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send it.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Same team twice?">
      <Card className="flex flex-col gap-2 p-3.5">
        <select className={fieldCls} value={drop} onChange={(e) => setDrop(e.target.value)} aria-label="The other record of this team">
          <option value="">Pick your other team</option>
          {others.map((t) => (
            <option key={t.team.id} value={t.team.id}>{t.team.name}</option>
          ))}
        </select>
        <p className="m-0 text-[13px] text-muted">The one you pick is folded into {team.name}.</p>
        {note ? <p className="m-0 text-[14px] font-semibold text-brand-text">{note}</p> : null}
        <ErrorNote>{error}</ErrorNote>
        <Button disabled={busy || !drop || !!note} onClick={() => void send()}>Ask to merge</Button>
      </Card>
    </Section>
  );
}
