import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import AuthForm from './AuthForm';
import { clearPendingNext, stashPendingNext } from '../lib/pendingInvite';
import { Card, ErrorNote, Skeleton, Wordmark } from './ui';

// Links that organisations and families send (staff invite, parent link, guardian link) open signed out too. Signed
// out, the page says what the link is for and offers sign-up right there; the page is remembered (in this browser and
// on the new account) so setup, or a confirmation email opened elsewhere, comes straight back to it. Signed in, the
// link's own page shows.

export default function JoinGate({
  title,
  details,
  closed,
  loading,
  children,
}: {
  /** "Kabulonga Primary invited you to join its staff". */
  title: string;
  /** A short card of what joining means. */
  details?: ReactNode;
  /** The link can't be used: why. */
  closed?: string | null;
  /** Still fetching what the link is for. */
  loading?: boolean;
  /** The signed-in page. */
  children: ReactNode;
}) {
  const { loading: authLoading, user, needsOnboarding } = useAuth();
  const { pathname } = useLocation();

  useEffect(() => {
    if (!user) stashPendingNext(pathname);
    else if (!needsOnboarding) clearPendingNext(pathname);
  }, [user, needsOnboarding, pathname]);

  if (authLoading) return <div className="mx-auto max-w-md px-4 py-8"><Skeleton className="h-40" /></div>;
  if (user && needsOnboarding) return <Navigate to="/onboarding" replace />;
  if (user) return <>{children}</>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-5 px-4 py-8">
      <Link to="/" className="self-start no-underline">
        <Wordmark />
      </Link>
      {loading ? <Skeleton className="h-32" /> : null}
      {closed ? <ErrorNote>{closed}</ErrorNote> : null}
      {!loading && !closed ? (
        <>
          <h1 className="m-0 text-[22px] font-extrabold leading-tight tracking-[-0.02em]">{title}</h1>
          {details ? <Card className="flex flex-col gap-2 p-4 text-[14px]">{details}</Card> : null}
          <div className="flex flex-col gap-2">
            <p className="m-0 text-[13px] text-muted">
              Create your account to continue. It takes a minute, and you come straight back here. Already on Chabuka? Choose Log in.
            </p>
            <AuthForm key={pathname} invited initialMode="signup" from={pathname} />
          </div>
        </>
      ) : null}
    </div>
  );
}
