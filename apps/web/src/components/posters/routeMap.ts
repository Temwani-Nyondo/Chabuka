// A still map of a race route for posters: OpenStreetMap street tiles stitched on a canvas, then faded (mostly
// desaturated and washed pale) so the route and its points, drawn on top in the poster's SVG, stand out. OpenStreetMap
// data and tiles may be used in a saved image with the credit below. (CARTO's tiles, used before, now need a paid key.)

import type { RoutePoint, RoutePoi } from '@chabuka/shared';

const TILE = 256;
const tileUrl = (z: number, x: number, y: number) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
export const MAP_CREDIT = '© OpenStreetMap contributors';

function world(lat: number, lng: number, z: number) {
  const scale = TILE * 2 ** z;
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * scale, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale };
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export interface RouteMap {
  image: string; // PNG data URL of the street map
  width: number;
  height: number;
  /** The route as an SVG path in map pixels. */
  path: string;
  start: [number, number];
  finish: [number, number];
  pois: { type: RoutePoi['type']; label: string | null; x: number; y: number }[];
}

/** Builds the map for a route at the given size, zoomed to fit with a margin. */
export async function buildRouteMap(points: RoutePoint[], pois: RoutePoi[], width: number, height: number): Promise<RouteMap> {
  const lats = points.map((p) => p[0]);
  const lngs = points.map((p) => p[1]);
  const [minLat, maxLat, minLng, maxLng] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
  let z = 17;
  for (; z > 3; z--) {
    const a = world(maxLat, minLng, z);
    const b = world(minLat, maxLng, z);
    if (b.x - a.x <= width * 0.84 && b.y - a.y <= height * 0.84) break;
  }
  const c = world((minLat + maxLat) / 2, (minLng + maxLng) / 2, z);
  const left = c.x - width / 2;
  const top = c.y - height / 2;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#EEF0EC';
  ctx.fillRect(0, 0, width, height);
  const tiles: Promise<void>[] = [];
  for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + width) / TILE); tx++) {
    for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + height) / TILE); ty++) {
      const n = 2 ** z;
      if (ty < 0 || ty >= n) continue;
      const wx = ((tx % n) + n) % n;
      tiles.push(loadImage(tileUrl(z, wx, ty)).then((img) => { if (img) ctx.drawImage(img, tx * TILE - left, ty * TILE - top); }));
    }
  }
  await Promise.all(tiles);
  // Fade the street map: take most of the colour out, then wash it pale.
  ctx.globalCompositeOperation = 'saturation';
  ctx.globalAlpha = 0.75;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, width, height);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.fillStyle = 'rgba(248, 248, 245, 0.5)';
  ctx.fillRect(0, 0, width, height);
  const at = (lat: number, lng: number): [number, number] => {
    const p = world(lat, lng, z);
    return [Math.round((p.x - left) * 10) / 10, Math.round((p.y - top) * 10) / 10];
  };
  const xy = points.map((p) => at(p[0], p[1]));
  return {
    image: canvas.toDataURL('image/png'),
    width,
    height,
    path: xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' '),
    start: xy[0]!,
    finish: xy[xy.length - 1]!,
    pois: pois.filter((p) => p.type !== 'start' && p.type !== 'finish' && p.type !== 'turn').map((p) => {
      const [x, y] = at(p.lat, p.lng);
      return { type: p.type, label: p.label ?? null, x, y };
    }),
  };
}
