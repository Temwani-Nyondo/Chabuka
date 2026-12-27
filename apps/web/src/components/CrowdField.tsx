import { CROWDS, CROWD_LABELS, type Crowd } from '@chabuka/shared';
import { Chip } from './ui';

/** Who an open game is for. Asked every time: nothing is picked for the host. */
export default function CrowdField({ value, onChange }: { value: Crowd | ''; onChange: (c: Crowd) => void }) {
  return (
    <div className="mb-3 flex flex-col gap-1.5 text-[13px] font-semibold">
      Who is it for?
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Who is it for">
        {CROWDS.map((c) => (
          <Chip key={c} on={value === c} onClick={() => onChange(c)}>
            {CROWD_LABELS[c]}
          </Chip>
        ))}
      </div>
      <span className="font-normal text-muted">Open games are for adults. Under-18s play through their team, school or club.</span>
    </div>
  );
}
