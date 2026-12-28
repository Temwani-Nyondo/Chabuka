// Error reporting. Imported before anything else in main.tsx. Does nothing unless the build was given VITE_SENTRY_DSN.
import * as Sentry from '@sentry/react';
import { NOTHING_COLLECTED, scrubCrumb, scrubReport } from '@chabuka/shared';

Sentry.init({
  dsn: import.meta.env.VITE_SENTRY_DSN as string | undefined,
  enabled: import.meta.env.PROD,
  environment: 'production',
  dataCollection: NOTHING_COLLECTED,
  // A tab left open over a deploy asks for files that are gone; the app reloads itself.
  ignoreErrors: [/dynamically imported module|Importing a module script failed/i],
  beforeSend: (event) => scrubReport(event),
  beforeBreadcrumb: (crumb) => scrubCrumb(crumb),
});

export const reportError = (error: unknown) => void Sentry.captureException(error);
export const onUncaughtError = Sentry.reactErrorHandler();
