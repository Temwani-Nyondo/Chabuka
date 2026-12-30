import { useCallback, useEffect, useState } from 'react';
import { fetchOrgPlaces, setOrgPlace, type OrgPlaces as Places } from '../lib/fees';
import { Button, Card, ErrorNote, Sheet } from './ui';

// How many of an organisation's places are used, and which teams hold them. Nothing until fees are on.

export default function OrgPlaces({ token, orgId, version }: { token: string; orgId: string; version: number }) {
  const [places, setPlaces] = useState<Places | null>(null);
  const [open, setOpen] = useState(false);
  const [wanted, setWanted] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    fetchOrgPlaces(token, orgId).then(setPlaces).catch(() => setPlaces(null));
  }, [token, orgId]);
  useEffect(load, [load, version]);
  if (!places?.on || !places.teams.length) return null;

  const full = places.used >= places.limit;
  const give = (teamId: string, replace?: string) => {
    setBusy(true);
    setError(null);
    setOrgPlace(token, orgId, teamId, replace)
      .then(() => { setWanted(null); load(); })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const wantedName = places.teams.find((t) => t.teamId === wanted)?.name;

  return (
    <Card className="flex items-center gap-3 p-4">
      <p className="m-0 flex-1 text-[14px]">
        <strong>{Math.min(places.used, places.limit)} of {places.limit} places used</strong>
        <span className="block text-muted">Teams with a place are covered by the organisation&apos;s yearly fee. Others pay the team fee.</span>
      </p>
      <Button size="sm" onClick={() => { setWanted(null); setError(null); setOpen(true); }}>Choose</Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Places">
        <div className="flex flex-col gap-2">
          <ErrorNote>{error}</ErrorNote>
          {wanted ? <p className="m-0 text-[14px]">All places are taken. Which team gives its place to {wantedName}?</p> : <p className="m-0 text-[14px] text-muted">A team keeps its place for the year once it enters a competition.</p>}
          {places.teams.filter((t) => !wanted || t.covered).map((t) => (
            <div key={t.teamId} className="flex items-center gap-2 text-[14px]">
              <span className="min-w-0 flex-1">
                {t.name}
                <span className="block text-[12px] text-muted">{t.covered ? (t.locked ? 'Has a place, fixed for the year' : 'Has a place') : 'No place'}</span>
              </span>
              {wanted ? (
                <Button size="sm" disabled={busy || t.locked} onClick={() => give(wanted, t.teamId)}>Take its place</Button>
              ) : !t.covered ? (
                <Button size="sm" disabled={busy} onClick={() => (full ? setWanted(t.teamId) : give(t.teamId))}>Give a place</Button>
              ) : null}
            </div>
          ))}
          {wanted ? <Button size="sm" variant="ghost" onClick={() => setWanted(null)}>Back</Button> : null}
        </div>
      </Sheet>
    </Card>
  );
}
