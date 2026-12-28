// Error reporting. Imported before anything else in index.ts. Does nothing until SENTRY_DSN is set.
import * as Sentry from '@sentry/node';
import { NOTHING_COLLECTED, scrubCrumb, scrubReport } from '@chabuka/shared';
import { loadServerEnv } from './env.js';

loadServerEnv();

Sentry.init({
  dsn: process.env['SENTRY_DSN'],
  environment: process.env['K_SERVICE'] ? 'production' : 'development',
  release: process.env['K_REVISION'],
  dataCollection: NOTHING_COLLECTED,
  integrations: [
    // Most failures here are caught and written to the log, so the log's errors are reports too.
    Sentry.captureConsoleIntegration({ levels: ['error'] }),
    // Node's own behaviour on a rejection nobody handled is to stop; keep it.
    Sentry.onUnhandledRejectionIntegration({ mode: 'strict' }),
  ],
  beforeSend: (event) => scrubReport(event),
  beforeBreadcrumb: (crumb) => scrubCrumb(crumb),
});
