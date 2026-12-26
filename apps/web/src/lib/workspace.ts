// The places one account runs: schools and clubs, leagues, venues. The last one opened is where Chabuka opens next time.
const KEY = 'chabuka:workspace';

export function rememberWorkspace(path: string | null): void {
  try {
    if (path) window.localStorage.setItem(KEY, path);
    else window.localStorage.removeItem(KEY);
  } catch {
    // Private mode: it opens on Today.
  }
}

export function lastWorkspace(): string {
  try {
    const v = window.localStorage.getItem(KEY);
    return v && /^\/(orgs|leagues|competitions|venues)\/[\w-]+(\/manage)?$/.test(v) ? v : '/today';
  } catch {
    return '/today';
  }
}
