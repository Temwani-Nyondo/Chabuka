/** A map link for a pinned spot, or null when nothing was pinned. */
export const directionsTo = (lat: number | null | undefined, lng: number | null | undefined): string | null =>
  lat == null || lng == null ? null : `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
