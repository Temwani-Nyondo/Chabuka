import { Building, CircleUserRound, GraduationCap, Shield, Trophy } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Place, PlaceType } from '../lib/places';
import { Bib, Card, ListRow } from './ui';

// The kinds of place, each with its bib colour. Home and My places list them the same way.
export const PLACE_GROUPS: { title: string; types: PlaceType[]; icon: LucideIcon; all: string; bib: string }[] = [
  { title: 'Teams', types: ['team'], icon: Shield, all: '/teams', bib: '#ff7a1a' },
  { title: 'Schools and clubs', types: ['org'], icon: GraduationCap, all: '/orgs', bib: '#4bd98a' },
  { title: 'Leagues and competitions', types: ['league', 'competition', 'event'], icon: Trophy, all: '/leagues', bib: '#ff94c2' },
  { title: 'Venues', types: ['venue'], icon: Building, all: '/venues/dashboard', bib: '#52c1ff' },
  { title: 'Your children', types: ['child'], icon: CircleUserRound, all: '/family', bib: '#ffd60a' },
];

export function PlaceBib({ type }: { type: PlaceType }) {
  const g = PLACE_GROUPS.find((x) => x.types.includes(type))!;
  return (
    <span className="relative block shrink-0">
      <Bib size={44} fill={g.bib} />
      <g.icon size={18} className="absolute left-1/2 top-[62%] -translate-x-1/2 -translate-y-1/2 text-[#141414]" aria-hidden="true" />
    </span>
  );
}

export function PlaceRows({ places, sub }: { places: Place[]; sub?: (p: Place) => string | undefined }) {
  return (
    <Card className="overflow-hidden">
      {places.map((p, i) => (
        <ListRow key={`${p.path}-${i}`} to={p.path} leading={<PlaceBib type={p.type} />} title={p.name} sub={sub?.(p) ?? p.sub} />
      ))}
    </Card>
  );
}
