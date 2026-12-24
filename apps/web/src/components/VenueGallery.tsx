import { useState } from 'react';
import VenuePhoto from './VenuePhoto';

// A venue's pictures: one banner when there is a single photo, a swipeable strip with a counter when there are more.
// Tapping a picture opens it large. Falls back to the initial banner when there are none.
export default function VenueGallery({ photos, name }: { photos: string[]; name: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const list = (photos ?? []).filter(Boolean);
  if (list.length <= 1) return <VenuePhoto photos={list} name={name} banner />;
  return (
    <>
      <div className="relative">
        <div className="flex snap-x snap-mandatory gap-2 overflow-x-auto rounded-2xl" style={{ scrollbarWidth: 'none' }}>
          {list.map((url, i) => (
            <button key={url} type="button" onClick={() => setOpen(url)} className="relative h-48 w-[85%] shrink-0 snap-center overflow-hidden rounded-2xl border-0 p-0 sm:h-64" aria-label={`Open photo ${i + 1} of ${list.length}`}>
              <img src={url} alt={`${name} photo ${i + 1}`} loading={i === 0 ? 'eager' : 'lazy'} className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
        <span className="pointer-events-none absolute bottom-2 right-3 rounded-full bg-black/55 px-2 py-0.5 text-[12px] font-semibold text-white">{list.length} photos</span>
      </div>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4" role="dialog" aria-modal="true" onClick={() => setOpen(null)}>
          <img src={open} alt={name} className="max-h-full max-w-full rounded-xl object-contain" />
        </div>
      ) : null}
    </>
  );
}
