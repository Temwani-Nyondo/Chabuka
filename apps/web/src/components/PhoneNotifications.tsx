import { useEffect, useState } from 'react';
import { fetchPushState, savePushEnabled } from '../native/push';

// The one switch for push on a phone. In-app notifications (the bell) are not affected.
export default function PhoneNotifications({ token }: { token: string }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void fetchPushState(token).then((s) => setEnabled(s ? s.enabled : null));
  }, [token]);
  if (enabled === null) return null;
  return (
    <label className="flex items-start gap-3 text-[14px]">
      <input
        type="checkbox"
        className="mt-1"
        checked={enabled}
        disabled={busy}
        onChange={(e) => {
          const next = e.target.checked;
          setBusy(true);
          void savePushEnabled(token, next)
            .then((ok) => ok && setEnabled(next))
            .finally(() => setBusy(false));
        }}
      />
      <span>
        <strong>Notify me on this phone</strong>
        <span className="block text-muted">Your match is called, a result needs confirming, game invites and answers. Everything still shows in Notifications.</span>
      </span>
    </label>
  );
}
