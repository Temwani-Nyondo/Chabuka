import { Capacitor, registerPlugin } from '@capacitor/core';
import { isNativeApp } from '../native/platform';

// One way to save a file from anywhere in Chabuka.
//
// In the Android app the file goes straight into the phone's Downloads folder (Downloads/Chabuka) through the
// ChabukaDownloads plugin in the app, and a bar says "Saved to Downloads" with Open and Share. An Android WebView
// ignores <a download> links, which is why this exists. On the website it is the normal browser download.

interface DownloadsPlugin {
  save(opts: { filename: string; mimeType: string; data: string }): Promise<{ uri: string; name: string }>;
  open(opts: { uri: string; mimeType: string }): Promise<void>;
  share(opts: { uri: string; mimeType: string }): Promise<void>;
}

const Downloads = registerPlugin<DownloadsPlugin>('ChabukaDownloads');

export type SaveResult = 'saved' | 'downloaded';

const nativeDownloads = (): boolean => isNativeApp() && Capacitor.isPluginAvailable('ChabukaDownloads');

/** Saves a file: to Downloads in the app, as a browser download on the web. */
export async function saveFile(filename: string, data: Blob | string, mimeType: string): Promise<SaveResult> {
  const blob = typeof data === 'string' ? new Blob([data], { type: mimeType }) : data;
  if (nativeDownloads()) {
    try {
      const saved = await Downloads.save({ filename, mimeType, data: await toBase64(blob) });
      showSavedBar(saved.name, saved.uri, mimeType);
      return 'saved';
    } catch (err) {
      showFailedBar(err instanceof Error ? err.message : 'Could not save to Downloads.');
      throw err;
    }
  }
  browserDownload(filename, blob);
  return 'downloaded';
}

/** True when saveFile goes to the phone's Downloads (the app), so callers can skip a share-first flow. */
export const savesToDownloads = nativeDownloads;

function browserDownload(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result ?? '');
      resolve(s.slice(s.indexOf(',') + 1));
    };
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.readAsDataURL(blob);
  });
}

let barTimer: ReturnType<typeof setTimeout> | undefined;

/** A small bar above the bottom navigation: "Saved to Downloads", with Open and Share. Plain DOM, so any caller can use it. */
function showSavedBar(name: string, uri: string, mimeType: string) {
  document.getElementById('chabuka-saved-bar')?.remove();
  clearTimeout(barTimer);

  const bar = document.createElement('div');
  bar.id = 'chabuka-saved-bar';
  bar.setAttribute('role', 'status');
  bar.className =
    'fixed inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] z-50 flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-[14px] text-ink shadow-lg lg:left-auto lg:right-6 lg:bottom-6 lg:w-96';

  const text = document.createElement('div');
  text.className = 'min-w-0 flex-1';
  const title = document.createElement('div');
  title.className = 'font-semibold';
  title.textContent = 'Saved to Downloads';
  const file = document.createElement('div');
  file.className = 'truncate text-[13px] text-muted';
  file.textContent = `Chabuka/${name}`;
  text.append(title, file);

  const note = (message: string) => {
    file.textContent = message;
  };
  const action = (label: string, run: () => Promise<void>) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'shrink-0 rounded-lg px-2.5 py-1.5 font-semibold text-brand-text';
    b.textContent = label;
    b.onclick = () => {
      run().catch((err: unknown) => note(err instanceof Error ? err.message : 'That did not work.'));
    };
    return b;
  };

  bar.append(
    text,
    action('Open', () => Downloads.open({ uri, mimeType })),
    action('Share', () => Downloads.share({ uri, mimeType })),
  );
  document.body.appendChild(bar);
  barTimer = setTimeout(() => bar.remove(), 8000);
}

function showFailedBar(message: string) {
  document.getElementById('chabuka-saved-bar')?.remove();
  clearTimeout(barTimer);
  const bar = document.createElement('div');
  bar.id = 'chabuka-saved-bar';
  bar.setAttribute('role', 'alert');
  bar.className =
    'fixed inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] z-50 rounded-xl border border-line bg-surface px-4 py-3 text-[14px] text-ink shadow-lg lg:left-auto lg:right-6 lg:bottom-6 lg:w-96';
  bar.textContent = message;
  document.body.appendChild(bar);
  barTimer = setTimeout(() => bar.remove(), 8000);
}
