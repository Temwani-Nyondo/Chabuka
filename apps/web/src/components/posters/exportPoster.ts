// Turns a poster SVG into a PNG in the browser: fonts and images are embedded first, so the picture is the same on
// every device and the canvas is never blocked by images from another site.

import { FONT_FAMILIES } from './RacePosters';
import { saveFile, savesToDownloads } from '../../lib/saveFile';

const FONT_CSS = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(FONT_FAMILIES.display)}:ital,wght@0,700;0,800;0,900;1,900&family=${encodeURIComponent(FONT_FAMILIES.script)}&family=${encodeURIComponent(FONT_FAMILIES.body)}:wght@400;500;600;700&display=swap`;
let fontCache: Promise<string> | null = null;

async function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** The poster fonts as @font-face rules with the font files inlined. */
export function posterFontCss(): Promise<string> {
  if (!fontCache) {
    fontCache = (async () => {
      const css = await (await fetch(FONT_CSS)).text();
      const urls = [...new Set([...css.matchAll(/url\((https:[^)]+)\)/g)].map((m) => m[1]!))];
      let out = css;
      for (const u of urls) {
        try {
          out = out.split(u).join(await toDataUrl(await (await fetch(u)).blob()));
        } catch {
          // leave the remote url: the preview still works, the PNG falls back to a system font
        }
      }
      return out;
    })().catch(() => '');
  }
  return fontCache;
}

/** Loads the poster fonts into the page too, so the on-screen preview matches the download. */
export async function loadPosterFonts(): Promise<void> {
  if (document.getElementById('poster-fonts')) return;
  const link = document.createElement('link');
  link.id = 'poster-fonts';
  link.rel = 'stylesheet';
  link.href = FONT_CSS;
  document.head.appendChild(link);
}

/** A remote image (logo, sponsor) as a data URL, or null if it can't be fetched. */
export async function imageAsDataUrl(url: string | null | undefined): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith('data:')) return url;
  try {
    const res = await fetch(url, { mode: 'cors' });
    if (!res.ok) return null;
    return await toDataUrl(await res.blob());
  } catch {
    return null;
  }
}

export async function posterToPng(svg: SVGSVGElement, width: number, height: number): Promise<Blob> {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  clone.removeAttribute('style');
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  style.textContent = await posterFontCss();
  clone.insertBefore(style, clone.firstChild);
  const xml = new XMLSerializer().serializeToString(clone);
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Could not draw the poster.'));
      img.src = url;
    });
    // Give embedded fonts a moment to apply inside the SVG image before drawing.
    await new Promise((r) => setTimeout(r, 150));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not draw the poster.');
    ctx.drawImage(img, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the picture.'))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Shares the PNG on a phone (WhatsApp, Instagram...) or downloads it. */
export async function sharePng(blob: Blob, filename: string): Promise<'shared' | 'downloaded' | 'saved'> {
  // In the app: straight to Downloads; the saved bar offers Share.
  if (savesToDownloads()) return saveFile(filename, blob, 'image/png');
  const file = new File([blob], filename, { type: 'image/png' });
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  if (nav.canShare?.({ files: [file] }) && nav.share) {
    try {
      await nav.share({ files: [file], title: filename });
      return 'shared';
    } catch {
      // dismissed: fall through to a download
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return 'downloaded';
}
