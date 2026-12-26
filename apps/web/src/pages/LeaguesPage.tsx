import { useCallback, useEffect, useState } from 'react';
import { Plus, Trophy } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import * as api from '../lib/leagues';
import type { LeagueCard } from '../lib/leagues';
import { fieldCls } from '../components/CompetitionForms';
import { Badge, Button, Card, Crest, EmptyState, ErrorNote, ListRow, PageHeader, Section } from '../components/ui';

// Leagues you run, and public leagues to find and follow.
export default function LeaguesPage() {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const navigate = useNavigate();
  const [mine, setMine] = useState<LeagueCard[]>([]);
  const [all, setAll] = useState<LeagueCard[] | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (token) api.fetchMyLeagues(token).then((r) => setMine(r.leagues)).catch((e: Error) => setError(e.message));
  }, [token]);
  const find = useCallback(() => {
    if (token) api.browseLeagues(token, search).then((r) => setAll(r.leagues)).catch((e: Error) => setError(e.message));
  }, [token, search]);
  useEffect(() => {
    const t = setTimeout(find, 250);
    return () => clearTimeout(t);
  }, [find]);

  const row = (l: LeagueCard, trailing?: string) => (
    <ListRow key={l.id} to={`/leagues/${l.id}`} leading={<Crest name={l.name} id={l.id} src={l.logoUrl} />} title={l.name} sub={l.area ?? undefined} trailing={trailing ? <Badge>{trailing}</Badge> : null} />
  );
  const others = (all ?? []).filter((l) => !mine.some((m) => m.id === l.id));

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 pb-24 pt-4">
      <PageHeader title="Leagues" sub="Tables and fixtures, season after season." actions={<Button size="sm" variant="primary" icon={<Plus size={15} />} onClick={() => navigate('/leagues/new')}>Start one</Button>} />
      <ErrorNote>{error}</ErrorNote>
      {mine.length ? (
        <Section title="You run">
          <Card>{mine.map((l) => row(l, l.role === 'scorer' ? 'Scorer' : 'Organiser'))}</Card>
        </Section>
      ) : null}
      <Section title="Find a league">
        <input className={fieldCls} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or area" aria-label="Search leagues" />
        {all && others.length === 0 ? (
          <EmptyState icon={<Trophy size={22} />} title="No leagues found" body="Run one? Add your teams and the table looks after itself." action={<Button variant="primary" onClick={() => navigate('/leagues/new')}>Start a league</Button>} />
        ) : (
          <Card>{others.map((l) => row(l, l.following ? 'Following' : undefined))}</Card>
        )}
      </Section>
    </div>
  );
}
