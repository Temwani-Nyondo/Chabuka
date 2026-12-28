// What leaves Chabuka in an error report. Chabuka holds children's details and many links that are keys in themselves
// (a child's pass, a guest's booking, join codes), so a report carries what broke and where, never who or which link.

// The part of a path that follows one of these is the key.
const SECRET_AFTER = /\/(i|invite|s|c|r|pass|join|claim|booking|guest-bookings|venue-join|roster-claim|scoreboard)\/(?!(?:join|claim)(?:\/|$))[^/\s?#"']+/g;
// A signed link's "id.signature", or any other long key.
const SIGNED = /\b[0-9a-f-]{36}\.[A-Za-z0-9_-]{16,}/gi;
const JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /(?<![\w-])\+?\d[\d ]{7,}\d(?![\w-])/g;
// Query strings and fragments carry sign-in tokens and search words.
const AFTER_PATH = /((?:https?:\/\/|\/)[^\s?#"']*)[?#][^\s"']*/g;

export function scrubText(text: string): string {
  return text
    .replace(AFTER_PATH, '$1')
    .replace(JWT, '[token]')
    .replace(SIGNED, '[token]')
    .replace(SECRET_AFTER, '/$1/[code]')
    .replace(EMAIL, '[email]')
    .replace(PHONE, '[number]');
}

interface Crumb {
  message?: string;
  data?: Record<string, unknown>;
}

/** The parts of a report that can hold personal details. */
export interface Report {
  message?: string;
  transaction?: string;
  logentry?: unknown;
  extra?: unknown;
  user?: unknown;
  server_name?: string;
  request?: { url?: string; method?: string };
  exception?: { values?: { value?: string }[] };
  breadcrumbs?: Crumb[];
}

export function scrubCrumb<T extends Crumb>(crumb: T): T {
  if (crumb.message) crumb.message = scrubText(crumb.message);
  if (crumb.data) {
    const data = crumb.data;
    // Console arguments are whole objects: a row from the database as likely as not.
    delete data['arguments'];
    for (const [key, value] of Object.entries(data)) if (typeof value === 'string') data[key] = scrubText(value);
  }
  return crumb;
}

export function scrubReport<T extends Report>(report: T): T {
  delete report.user;
  delete report.extra;
  delete report.logentry;
  delete report.server_name;
  if (report.request) report.request = { method: report.request.method, url: report.request.url && scrubText(report.request.url) };
  if (report.message) report.message = scrubText(report.message);
  if (report.transaction) report.transaction = scrubText(report.transaction);
  for (const e of report.exception?.values ?? []) if (e.value) e.value = scrubText(e.value);
  report.breadcrumbs?.forEach(scrubCrumb);
  return report;
}

/** The SDK's own collection, all off. */
export const NOTHING_COLLECTED = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  stackFrameVariables: false,
};
