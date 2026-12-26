import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import * as api from '../lib/leagues';
import type { FoundTeam } from '../lib/leagues';
import { askToJoinTeam } from '../lib/teamAdmin';
import { runAction } from '../lib/api';
import { requestCreate } from '../components/AppShell';
import { fieldCls } from '../components/CompetitionForms';
import { Button, Card, Crest, ErrorNote, ListRow, PageHeader, Section } from '../components/ui';

// After sign-up: an invite link, a team already on Chabuka (claim, ask, or follow), a new one, or skip.
export default function AddTeamsPage() {
  const { session } = useAuth();
  const token = session?.access_token ?? '';
  const navigate = useNavigate();
  const [link, setLink] = useState('');
  const [search, setSearch] = useState('');
  const [teams, setTeams] = useState<FoundTeam[]>([]);
  const [done, setDone] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    const t = setTimeout(() => {
      api.findTeams(token, search).then((r) => setTeams(r.teams)).catch((e: Error) => setError(e.message));
    }, 300);
    return () => clearTimeout(t);
  }, [token, search]);

  const openLink = () => {
    const code = /\/(?:i|invite)\/([\w-]+)/.exec(link.trim())?.[1] ?? (/^[\w-]{4,}$/.test(link.trim()) ? link.trim() : null);
    if (code) navigate(`/i/${encodeURIComponent(code)}`);
    else setError('Paste the whole invite link your captain sent.');
  };

  const act = async (t: FoundTeam, work: () => Promise<unknown>, label: string) => {
    setError(null);
    try {
      await work();
      setDone((cur) => ({ ...cur, [t.id]: label }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    }
  };

  const action = (t: FoundTeam) => {
    if (t.member) return <span className="text-[13px] text-muted">You're in it</span>;
    if (done[t.id]) return <span className="text-[13px] font-semibold text-brand-text">{done[t.id]}</span>;
    if (t.unclaimed) return <Button size="sm" variant="primary" onClick={() => void act(t, () => api.claimTeam(token, t.id), 'Claim sent')}>It's mine</Button>;
    if (t.joinPolicy !== 'invite') return <Button size="sm" onClick={() => void act(t, () => askToJoinTeam(token, t.id), t.joinPolicy === 'open' ? 'Joined' : 'Asked')}>{t.joinPolicy === 'open' ? 'Join' : 'Ask to join'}</Button>;
    return <Button size="sm" onClick={() => void act(t, () => runAction('follow', { subjectType: 'team', subjectId: t.id }, token), 'Following')}>Follow</Button>;
  };

  return (
    <div className="mx-auto flex max-w-[640px] flex-col gap-5 px-4 pb-24 pt-4">
      <PageHeader title="Add your teams" sub="Play for more than one? Add them all." />
      <ErrorNote>{error}</ErrorNote>
      <Section title="Got an invite link?">
        <div className="flex gap-2">
          <input className={fieldCls} value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste it here" aria-label="Invite link" />
          <Button onClick={openLink} disabled={!link.trim()}>Open</Button>
        </div>
      </Section>
      <Section title="Already on Chabuka?">
        <input className={fieldCls} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Team name" aria-label="Search teams" />
        {teams.length ? (
          <Card>
            {teams.map((t) => (
              <ListRow key={t.id} leading={<Crest id={t.id} name={t.name} src={t.logoUrl} />} title={<Link to={`/teams/${t.id}`} className="text-ink no-underline">{t.name}</Link>} sub={t.area ?? undefined} trailing={action(t)} />
            ))}
          </Card>
        ) : search.trim().length >= 2 ? (
          <p className="m-0 text-[14px] text-muted">No team by that name yet.</p>
        ) : null}
      </Section>
      <Section title="Not here?">
        <Button onClick={() => requestCreate('team')}>Start a team</Button>
      </Section>
      <Button variant="primary" size="lg" onClick={() => navigate('/today', { replace: true })}>Done</Button>
    </div>
  );
}
