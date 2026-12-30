import { useEffect, useRef, useState } from 'react';
import { Field, fieldCls } from '../CompetitionForms';

export { Field, fieldCls };

/** A number that may be left empty. What is typed is only pulled into range when the box is left, so "12" can be typed. */
export function Num({ label, hint, value, min, max, onChange }: { label: string; hint?: string; value: number | null; min: number; max: number; onChange: (n: number | null) => void }) {
  const [text, setText] = useState(value === null ? '' : String(value));
  const typing = useRef(false);
  useEffect(() => {
    // While it is being typed in, an emptied box stays empty.
    if (!typing.current) setText(value === null ? '' : String(value));
  }, [value]);
  return (
    <Field label={label} hint={hint}>
      <input
        className={fieldCls}
        inputMode="numeric"
        value={text}
        onFocus={() => (typing.current = true)}
        onChange={(e) => {
          const t = e.target.value.replace(/\D/g, '').slice(0, 3);
          setText(t);
          const n = Number(t);
          if (t === '') onChange(null);
          else if (n >= min && n <= max) onChange(n);
        }}
        onBlur={() => {
          typing.current = false;
          if (text === '') setText(value === null ? '' : String(value));
          else {
            const n = Math.max(min, Math.min(max, Number(text)));
            setText(String(n));
            onChange(n);
          }
        }}
      />
    </Field>
  );
}

export function Check({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 text-[15px]">
      <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        {hint ? <span className="block text-[13px] text-muted">{hint}</span> : null}
      </span>
    </label>
  );
}
