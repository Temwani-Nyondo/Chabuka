import { useEffect, useState } from 'react';
import { Card } from './ui';
import { getCircleSharing, setCircleSharing } from '../lib/waitapp';

/** Whether the circle's WhatsApp group may be shown to anyone on the connected WaitApp page. Off unless an admin says so. */
export default function WaitAppShare({ token, circleId }: { token: string; circleId: string }) {
  const [state, setState] = useState<{ whatsappPublic: boolean; hasWhatsapp: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getCircleSharing(token, circleId)
      .then(setState)
      .catch(() => setState(null));
  }, [token, circleId]);
  if (!state?.hasWhatsapp) return null;
  return (
    <Card className="flex flex-col gap-2 p-4">
      <label className="flex items-start gap-2.5 text-[14px]">
        <input
          type="checkbox"
          className="mt-1"
          checked={state.whatsappPublic}
          onChange={(e) => {
            const show = e.target.checked;
            setError(null);
            setState({ ...state, whatsappPublic: show });
            setCircleSharing(token, circleId, show).catch((err: unknown) => {
              setState({ ...state, whatsappPublic: !show });
              setError(err instanceof Error ? err.message : 'Could not save.');
            });
          }}
        />
        <span>
          <strong className="block">Show the WhatsApp group on our WaitApp page</strong>
          <span className="block text-[13px] text-muted">Anyone who opens that page can then join the group. Only for a public circle.</span>
        </span>
      </label>
      {error ? <p className="error">{error}</p> : null}
    </Card>
  );
}
