import { sportBackdrop, sportTheme } from './sport';

// The sport's court or bib at the top of a setup screen. It changes as soon as a sport is picked, so setting up a game or a
// tournament feels like the sport it is for. Decorative: never a picture of a real venue.
export default function SportHeader({ sport, title, sub }: { sport: string | null | undefined; title: string; sub?: string }) {
  const theme = sportTheme(sport);
  return (
    <header
      className="relative overflow-hidden rounded-2xl text-white"
      style={{ backgroundColor: theme.surface, backgroundImage: `url(${sportBackdrop(sport)})`, backgroundSize: 'cover', backgroundPosition: 'center' }}
    >
      <div className="absolute inset-0" style={{ background: `${theme.surface}80` }} />
      <div className="relative px-4 py-5">
        <h1 className="m-0 text-white">{title}</h1>
        {sub ? <p className="m-0 mt-1 text-[13px] opacity-85">{sub}</p> : null}
        {sport ? <p className="m-0 mt-2 text-[11px] font-bold uppercase tracking-[0.1em]" style={{ color: theme.accent }}>{sport}</p> : null}
      </div>
    </header>
  );
}
