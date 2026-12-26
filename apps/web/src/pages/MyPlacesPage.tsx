import { Building, CircleUserRound, GraduationCap, Plus, Settings, Shield, Trophy } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { requestCreate } from '../components/AppShell';
import { Button, Card, EmptyState, ListRow, PageHeader, Section, Skeleton } from '../components/ui';
import { useIsAdmin } from '../lib/admin';
import { usePlaces } from '../lib/places';
import type { PlaceType } from '../lib/places';

// Everything this account plays for or runs, one tap from each. `all` is the fuller list page for that kind.
const GROUPS: { title: string; types: PlaceType[]; icon: LucideIcon; all: string }[] = [
  { title: 'Teams', types: ['team'], icon: Shield, all: '/teams' },
  { title: 'Schools and clubs', types: ['org'], icon: GraduationCap, all: '/orgs' },
  { title: 'Leagues and competitions', types: ['league', 'competition', 'event'], icon: Trophy, all: '/leagues' },
  { title: 'Venues', types: ['venue'], icon: Building, all: '/venues/dashboard' },
  { title: 'Your children', types: ['child'], icon: CircleUserRound, all: '/family' },
];

export default function MyPlacesPage() {
  const { places, loaded } = usePlaces();
  const isAdmin = useIsAdmin();
  return (
    <div className="mx-auto flex max-w-[720px] flex-col gap-5 px-4 pt-4">
      <PageHeader
        title="My places"
        sub="Teams, schools, competitions and venues you are part of."
        actions={<Button size="sm" variant="primary" icon={<Plus size={15} />} onClick={() => requestCreate('menu')}>Add</Button>}
      />
      {!loaded ? (
        <Skeleton className="h-40" />
      ) : places.length === 0 ? (
        <EmptyState
          icon={<Shield size={22} />}
          title="Nothing here yet"
          body="Start a team, or add the school, club or venue you run. To join a team, ask its captain for the invite link."
          action={<Button variant="primary" onClick={() => requestCreate('menu')}>Add one</Button>}
        />
      ) : (
        GROUPS.map((g) => {
          const rows = places.filter((p) => g.types.includes(p.type));
          return rows.length ? (
            <Section key={g.title} title={g.title} action={<Link to={g.all} className="text-[13px] font-semibold text-brand-text no-underline">All</Link>}>
              <Card className="overflow-hidden">
                {rows.map((p, i) => (
                  <ListRow key={`${p.path}-${i}`} to={p.path} leading={<g.icon size={20} />} title={p.name} sub={p.sub} />
                ))}
              </Card>
            </Section>
          ) : null;
        })
      )}
      {isAdmin ? (
        <Card className="overflow-hidden">
          <ListRow to="/admin/venues" leading={<Settings size={20} />} title="Admin" />
        </Card>
      ) : null}
    </div>
  );
}
