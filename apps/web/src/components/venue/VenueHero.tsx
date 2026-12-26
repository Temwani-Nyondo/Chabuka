import { useState } from 'react';
import { Images, MapPin } from 'lucide-react';
import { sportBackdrop } from '../ui/sport';

// The venue's picture with its name on it. Without photos it shows the sport's court or bib, never a blank banner.
export default function VenueHero({ name, area, sports, photos }: { name: string; area: string | null; sports: string[]; photos: string[] }) {
  const list = (photos ?? []).filter(Boolean);
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      <div className="relative h-52 overflow-hidden rounded-3xl sm:h-72">
        <img src={list[0] ?? sportBackdrop(sports[0])} alt="" className="h-full w-full object-cover" />
        <div className={list[0] ? 'absolute inset-0 bg-black/40' : 'absolute inset-0 bg-black/20'} aria-hidden="true" />
        <div className="absolute inset-x-0 bottom-0 p-4 text-white sm:p-6">
          <h1 className="m-0 text-[26px] font-extrabold leading-tight tracking-[-0.02em] sm:text-[34px]">{name}</h1>
          <p className="m-0 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] font-semibold">
            {area ? <span className="inline-flex items-center gap-1"><MapPin size={15} />{area}</span> : null}
            {sports.length ? <span>{sports.join(', ')}</span> : null}
          </p>
        </div>
        {list.length > 1 ? (
          <button type="button" onClick={() => setOpen(0)} className="absolute right-3 top-3 inline-flex cursor-pointer items-center gap-1.5 rounded-full border-0 bg-black/60 px-3 py-1.5 text-[13px] font-semibold text-white">
            <Images size={15} />
            {list.length} photos
          </button>
        ) : null}
      </div>
      {open !== null ? (
        <div className="fixed inset-0 z-[2100] flex flex-col gap-3 overflow-y-auto bg-black/90 p-4" role="dialog" aria-modal="true" aria-label="Photos" onClick={() => setOpen(null)}>
          <button type="button" className="self-end rounded-full border-0 bg-white/15 px-3 py-1.5 text-[14px] font-semibold text-white">Close</button>
          {list.map((url, i) => (
            <img key={url} src={url} alt={`${name}, photo ${i + 1}`} className="mx-auto max-h-[80dvh] max-w-full rounded-xl object-contain" />
          ))}
        </div>
      ) : null}
    </>
  );
}
