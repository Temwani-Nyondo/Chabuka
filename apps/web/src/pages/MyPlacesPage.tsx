import { Plus, Settings, Shield } from 'lucide-react';
import { requestCreate } from '../components/AppShell';
import { PLACE_GROUPS, PlaceRows } from '../components/PlaceList';
import { Button, Card, EmptyState, ListRow, PageHeader, Section, SectionLink, Skeleton } from '../components/ui';
import { useIsAdmin } from '../lib/admin';
import { usePlaces } from '../lib/places';

// Everything this account plays for or runs, one tap from each.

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
        PLACE_GROUPS.map((g) => {
          const rows = places.filter((p) => g.types.includes(p.type));
          return rows.length ? (
            <Section key={g.title} title={g.title} action={<SectionLink to={g.all}>All</SectionLink>}>
              <PlaceRows places={rows} />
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
