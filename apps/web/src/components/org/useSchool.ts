import { useCallback, useEffect, useState } from 'react';
import { schoolGet, schoolPost } from '../../lib/school';

/** One screen's data, reloaded after anything it saves. */
export function useSchool<T>(token: string, path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    schoolGet<T>(path, token).then(setData).catch((e: Error) => setError(e.message));
  }, [path, token]);
  useEffect(load, [load]);
  const save = async (to: string, body: unknown): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await schoolPost(to, token, body);
      load();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { data, error, busy, save };
}
