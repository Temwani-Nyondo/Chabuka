import { useEffect, useState } from 'react';
import { formatMoney, INCLUDED_PLACES } from '@chabuka/shared';
import { fetchFeeQuote } from '../lib/fees';
import { isNativeApp } from '../native/platform';

/** The yearly price, said before someone sets up a team or school. Nothing while there is no fee, or in the Android app. */
export default function FeeNote({ token, kind, noun = kind }: { token: string; kind: 'team' | 'organisation' | 'school'; noun?: string }) {
  const [quote, setQuote] = useState<Awaited<ReturnType<typeof fetchFeeQuote>> | null>(null);
  useEffect(() => {
    if (isNativeApp()) return;
    let live = true;
    fetchFeeQuote(token, kind)
      .then((q) => live && setQuote(q))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [token, kind]);
  if (!quote?.on || !quote.price) return null;
  return (
    <p className="m-0 rounded-xl bg-surface-2 p-3 text-[13px]">
      A {noun} costs <strong>{formatMoney(quote.price.amount, quote.price.currency)} a year</strong>
      {kind === 'team' ? '' : `, which covers up to ${INCLUDED_PLACES[kind]} teams of its own`}. The first {quote.trialDays} days are free. <a href="/plans" className="font-semibold text-ink underline">See plans</a>
    </p>
  );
}
