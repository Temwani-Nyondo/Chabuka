import { sportLabel } from '../GameCard';
import { Chip } from '.';

/** Several sports at once. The order they were picked in is kept: the first is the main one. */
export default function SportChips({ sports, value, onChange, label = 'Sports' }: { sports: { id: string; name: string }[]; value: string[]; onChange: (ids: string[]) => void; label?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[13px] font-semibold">{label}</span>
      <div className="flex flex-wrap gap-2" role="group" aria-label={label}>
        {sports.map((s) => (
          <Chip key={s.id} on={value.includes(s.id)} onClick={() => onChange(value.includes(s.id) ? value.filter((x) => x !== s.id) : [...value, s.id])}>
            {sportLabel(s.name)}
          </Chip>
        ))}
      </div>
    </div>
  );
}
