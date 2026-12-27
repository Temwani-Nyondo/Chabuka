import type { ActivityRules, OutingInput, OutingType } from '../lib/waitapp';

/** What the organiser types; turned into what WaitApp is sent by `outingInput`. */
export interface OutingDraft {
  type: OutingType;
  difficulty: string;
  distance: string;
  meetName: string;
  meetTime: string;
  /** null until the organiser changes it: the kind's own starting point applies. */
  emergencyContact: boolean | null;
  waiver: boolean | null;
  waiverText: string;
}

export function emptyOuting(type: OutingType, meetName: string): OutingDraft {
  return { type, difficulty: '', distance: '', meetName, meetTime: '', emergencyContact: null, waiver: null, waiverText: '' };
}

function choices(rules: ActivityRules, d: OutingDraft) {
  const kind = rules.types.find((t) => t.id === d.type);
  if (!kind) return null;
  return {
    kind,
    emergencyContact: kind.required.emergencyContact || (d.emergencyContact ?? kind.defaults.emergencyContact),
    waiver: kind.required.waiver || (d.waiver ?? kind.defaults.waiver),
  };
}

/** The details to send, or the first thing still missing. WaitApp checks the same again. */
export function outingInput(
  rules: ActivityRules,
  d: OutingDraft,
  at: { lat?: number | null; lng?: number | null },
): { ok: true; input: OutingInput } | { ok: false; error: string } {
  const c = choices(rules, d);
  if (!c) return { ok: false, error: 'Choose what kind of outing this is.' };
  const { fields } = c.kind;
  if (fields.difficulty && !d.difficulty) return { ok: false, error: 'Choose how hard it is.' };
  if (fields.meetingPoint && !d.meetName.trim()) return { ok: false, error: 'Say where people should meet.' };
  const distance = d.distance.trim() === '' ? undefined : Number(d.distance.replace(',', '.'));
  if (distance !== undefined && !(distance > 0)) return { ok: false, error: 'Distance is a number of kilometres, or left blank.' };
  if (c.waiver && d.waiverText.trim().length < rules.waiver.min) {
    return { ok: false, error: 'Write what people agree to before they book (a sentence or two at least).' };
  }
  return {
    ok: true,
    input: {
      type: d.type,
      ...(fields.difficulty ? { difficulty: d.difficulty } : {}),
      ...(fields.distance && distance ? { distanceKm: distance } : {}),
      ...(fields.meetingPoint
        ? {
            meetingPoint: {
              name: d.meetName.trim(),
              ...(d.meetTime.trim() ? { time: d.meetTime.trim() } : {}),
              ...(at.lat != null && at.lng != null ? { lat: at.lat, lng: at.lng } : {}),
            },
          }
        : {}),
      requirements: { emergencyContact: c.emergencyContact, waiver: c.waiver },
      ...(c.waiver ? { waiverText: d.waiverText.trim() } : {}),
    },
  };
}

export default function OutingFields({ rules, value, onChange }: { rules: ActivityRules; value: OutingDraft; onChange: (next: OutingDraft) => void }) {
  const c = choices(rules, value);
  const set = (patch: Partial<OutingDraft>) => onChange({ ...value, ...patch });
  const kinds = rules.types.filter((t) => t.id === 'outdoor_adventure' || t.id === 'wellness');
  return (
    <>
      <label className="field">
        Kind of outing
        <select className="input" value={value.type} onChange={(e) => set({ type: e.target.value as OutingType, emergencyContact: null, waiver: null })}>
          {kinds.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      {c?.kind.fields.difficulty ? (
        <label className="field">
          How hard is it?
          <select className="input" value={value.difficulty} onChange={(e) => set({ difficulty: e.target.value })}>
            <option value="">Choose</option>
            {rules.difficulties.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {c?.kind.fields.distance ? (
        <label className="field">
          Distance in km (optional)
          <input className="input" inputMode="decimal" value={value.distance} onChange={(e) => set({ distance: e.target.value })} />
        </label>
      ) : null}
      {c?.kind.fields.meetingPoint ? (
        <>
          <label className="field">
            Where to meet
            <input className="input" value={value.meetName} maxLength={120} onChange={(e) => set({ meetName: e.target.value })} />
          </label>
          <label className="field">
            Meet at what time? (optional)
            <input className="input" type="time" value={value.meetTime} onChange={(e) => set({ meetTime: e.target.value })} />
          </label>
        </>
      ) : null}
      {c ? (
        <>
          <label className="field field-check">
            <input type="checkbox" checked={c.emergencyContact} disabled={c.kind.required.emergencyContact} onChange={(e) => set({ emergencyContact: e.target.checked })} />
            <span>Ask each person for an emergency contact</span>
          </label>
          <label className="field field-check">
            <input type="checkbox" checked={c.waiver} disabled={c.kind.required.waiver} onChange={(e) => set({ waiver: e.target.checked })} />
            <span>People must accept a waiver</span>
          </label>
          {c.waiver ? (
            <label className="field">
              The waiver
              <textarea
                className="input"
                rows={4}
                maxLength={rules.waiver.max}
                value={value.waiverText}
                onChange={(e) => set({ waiverText: e.target.value })}
                placeholder="What people agree to: the risks, being fit enough, following the leader."
              />
            </label>
          ) : null}
        </>
      ) : null}
    </>
  );
}
