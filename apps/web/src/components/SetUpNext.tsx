import { useState } from 'react';
import { X } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { saveIntents, savedIntents } from '../lib/intent';
import type { Intent } from '../lib/intent';
import { usePlaces } from '../lib/places';
import type { PlaceType } from '../lib/places';
import { ROLE_CHOICES } from './RoleChoices';
import { ButtonLink, Card, Section } from './ui';

// What they said they do and have not set up yet. Each goes once it exists in My places, or when they put it away.
// "I play" is not here: Home's next game and the sports nudge already cover it.
const STEPS: Partial<Record<Intent, { title: string; body: string; to: string; go: string; done: PlaceType[] }>> = {
  team: { title: 'Set up your team', body: 'Find it and claim it, ask to join, or start it.', to: '/add-teams', go: 'Find it', done: ['team'] },
  league: { title: 'Set up your league', body: 'Start it, or bring one you already run.', to: '/leagues/new', go: 'Set up', done: ['league', 'competition'] },
  school: { title: 'Add your school or club', body: 'If it is already here, ask to help run it.', to: '/orgs?create=1', go: 'Add it', done: ['org'] },
  venue: { title: 'Add your venue', body: 'Claim it if it is listed. A new listing is checked first.', to: '/venues/dashboard?create=1', go: 'Add it', done: ['venue'] },
  follow: { title: 'Follow a team or league', body: 'Their scores and fixtures show up here.', to: '/explore', go: 'Find', done: [] },
};

export default function SetUpNext() {
  const { user } = useAuth();
  const { places, loaded } = usePlaces();
  const [putAway, setPutAway] = useState<Intent[]>([]);
  if (!loaded) return null;
  // A team they only play in is not the one they run.
  const has = (types: PlaceType[]) => places.some((p) => types.includes(p.type) && (p.type !== 'team' || p.leader));
  const all = savedIntents(user);
  const open = all.filter((i) => !putAway.includes(i) && STEPS[i] && !has(STEPS[i]!.done));
  if (!open.length) return null;

  const dismiss = (i: Intent) => {
    const gone = [...putAway, i];
    setPutAway(gone);
    void saveIntents(all.filter((x) => !gone.includes(x)));
  };

  return (
    <Section title="Finish setting up">
      {open.map((i) => {
        const step = STEPS[i]!;
        const Icon = ROLE_CHOICES.find((c) => c.value === i)!.icon;
        return (
          <Card key={i} className="flex items-center gap-3 p-3.5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-text">
              <Icon size={20} />
            </span>
            <span className="min-w-0 flex-1">
              <strong>{step.title}</strong>
              <br />
              <span className="text-[13px] text-muted">{step.body}</span>
            </span>
            <ButtonLink to={step.to} variant="primary" size="sm">
              {step.go}
            </ButtonLink>
            <button type="button" aria-label={`Not now: ${step.title}`} onClick={() => dismiss(i)} className="-mr-2 flex h-11 w-9 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-muted">
              <X size={18} />
            </button>
          </Card>
        );
      })}
    </Section>
  );
}
