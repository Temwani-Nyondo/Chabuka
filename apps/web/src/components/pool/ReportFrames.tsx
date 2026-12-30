import { useState } from 'react';
import ScoreInput from '../ScoreInput';
import { Button, ErrorNote } from '../ui';

/** Frames entry for one match: the two scores, then report. A scoreboard's score is only replaced after saying so. */
export default function ReportFrames({
  raceTo,
  names,
  current,
  starts,
  busy,
  onSave,
}: {
  raceTo: number;
  names: [string, string];
  /** The result being corrected. */
  current?: [number, number];
  /** Frames each side began on. */
  starts?: [number, number];
  busy: boolean;
  onSave: (a: number, b: number, over: { replace?: boolean; endBoard?: boolean }) => Promise<unknown>;
}) {
  const [sa, sb] = starts ?? [0, 0];
  const [a, setA] = useState<number | null>(current?.[0] ?? (sa || null));
  const [b, setB] = useState<number | null>(current?.[1] ?? (sb || null));
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const valid = a !== null && b !== null && a >= sa && b >= sb && ((a === raceTo && b < raceTo) || (b === raceTo && a < raceTo));
  const boardDiffers = !!problem?.includes('yours replaces it');
  const save = (endBoard: boolean) => {
    if (a === null || b === null) return;
    setSaving(true);
    setProblem(null);
    onSave(a, b, { ...(current ? { replace: true } : {}), ...(endBoard ? { endBoard: true } : {}) })
      .catch((e: unknown) => setProblem(e instanceof Error ? e.message : 'That did not work.'))
      .finally(() => setSaving(false));
  };
  const off = busy || saving;
  const start = sa ? `${names[0]} started on ${sa}, so their score includes it.` : sb ? `${names[1]} started on ${sb}, so their score includes it.` : null;
  return (
    <div className="mt-2 flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2">
        <ScoreInput name={names[0]} unit="frames" max={raceTo} value={a} onChange={setA} disabled={off} />
        <ScoreInput name={names[1]} unit="frames" max={raceTo} value={b} onChange={setB} disabled={off} />
      </div>
      <p className="m-0 text-center text-[12px] text-muted">
        Race to {raceTo}: one side has exactly {raceTo}. {start}
      </p>
      <ErrorNote>{problem}</ErrorNote>
      <Button size="sm" variant="primary" disabled={off || !valid || (!!current && a === current[0] && b === current[1])} onClick={() => save(boardDiffers)}>
        {saving ? 'Saving…' : boardDiffers ? `Use ${a}-${b} and close the scoreboard` : current && valid ? `Change ${current[0]}-${current[1]} to ${a}-${b}` : 'Report the result'}
      </Button>
    </div>
  );
}
