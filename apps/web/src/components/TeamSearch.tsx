import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { findTeams } from '../lib/leagues';
import type { FoundTeam } from '../lib/leagues';
import { Card, Crest, ListRow, Section } from './ui';

/** Teams by name, for Find's search box. */
export default function TeamSearch({ search }: { search: string }) {
  const token = useAuth().session?.access_token;
  const [teams, setTeams] = useState<FoundTeam[] | null>(null);
  const wanted = search.trim();
  useEffect(() => {
    setTeams(null);
    if (!token || wanted.length < 2) return;
    const t = setTimeout(() => void findTeams(token, wanted).then((r) => setTeams(r.teams)).catch(() => setTeams([])), 300);
    return () => clearTimeout(t);
  }, [token, wanted]);
  if (wanted.length < 2) return <p className="m-0 text-[14px] text-muted">Looking for a team? Type its name in the search box.</p>;
  if (!teams) return null;
  return (
    <Section title="Teams">
      {teams.length ? (
        <Card>
          {teams.map((t) => (
            <ListRow key={t.id} to={`/teams/${t.id}`} leading={<Crest id={t.id} name={t.name} src={t.logoUrl} />} title={t.name} sub={t.area ?? undefined} />
          ))}
        </Card>
      ) : (
        <p className="m-0 text-[14px] text-muted">No team by that name.</p>
      )}
    </Section>
  );
}
