import { useState } from 'react';
import type { ComponentProps } from 'react';
import { Button } from './ui';

/** A button for something that cannot be taken back: the first tap asks, the second does it. */
export default function ConfirmButton({
  question,
  confirmLabel,
  onConfirm,
  children,
  ...button
}: Omit<ComponentProps<typeof Button>, 'onClick'> & { question: string; confirmLabel: string; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button {...button} onClick={() => setAsking(true)}>
        {children}
      </Button>
    );
  }
  return (
    <span className="flex w-full flex-wrap items-center gap-2">
      <span className="text-[13px] font-semibold">{question}</span>
      <Button
        size="sm"
        variant="danger"
        disabled={button.disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
        Keep
      </Button>
    </span>
  );
}
