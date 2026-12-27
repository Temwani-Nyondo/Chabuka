import { sportBackdrop, sportTheme } from './sport';

// The sport picker: a court or bib tile for each sport instead of a plain list, so choosing feels like the game it is for.
// One tap picks; the chosen tile gets a ring. Used on the screens where a game or tournament is set up.
export default function SportTiles({ sports, value, onChange, label }: { sports: { id: string; name: string }[]; value: string; onChange: (id: string) => void; label?: (name: string) => string }) {
  return (
    <div role="radiogroup" aria-label="Sport" className="grid grid-cols-3 gap-2 sm:grid-cols-4">
      {sports.map((s) => {
        const theme = sportTheme(s.name);
        const on = s.id === value;
        return (
          <button
            key={s.id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(s.id)}
            className="relative grid h-20 items-end overflow-hidden rounded-xl border-0 p-2 text-left text-white"
            style={{ backgroundColor: theme.surface, backgroundImage: `url(${sportBackdrop(s.name)})`, backgroundSize: 'cover', backgroundPosition: 'center', outline: on ? '4px solid var(--text)' : 'none', outlineOffset: -1 }}
          >
            <span className="absolute inset-0" style={{ background: `${theme.surface}${on ? '00' : '59'}` }} />
            <span className="relative w-fit rounded-md px-1.5 py-0.5 capitalize text-[14px] font-extrabold leading-tight" style={{ background: theme.surface }}>{label ? label(s.name) : s.name}</span>
          </button>
        );
      })}
    </div>
  );
}
