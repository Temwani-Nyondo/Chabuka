import { API_BASE } from './api';

// Organisations: schools, clubs and academies (orgs.ts on the API).

export type OrgKind = 'school' | 'club' | 'academy' | 'association' | 'ngo' | 'corporate' | 'faith' | 'community' | 'college' | 'university';

/** Schools, colleges and universities get the sport-year screens: our sports, calendar, grounds. */
export const isEducation = (kind: string) => kind === 'school' || kind === 'college' || kind === 'university';
export type CharityStatus = 'none' | 'submitted' | 'verified' | 'rejected';
export type StaffRole = 'director' | 'coach' | 'admin' | 'lead';

export interface MyOrg {
  id: string;
  kind: OrgKind;
  name: string;
  area: string | null;
  logo_url: string | null;
  verified: boolean;
  review_status: 'pending' | 'approved' | 'rejected';
  role: StaffRole;
}

export interface OrgPlayer {
  playerId: string;
  name: string;
  birthDate: string | null;
  age: number | null;
  sex: string | null;
  grade: string | null;
  ref: string | null;
  status: string;
  /** Null when a sport lead is looking at a player outside their sports. */
  guardians: number | null;
  claimUrl: string | null;
  teams: string[];
}

export interface OrgTeam {
  id: string;
  name: string;
  sport: string;
  sportId: string;
  category: string | null;
  squad: string[];
  coaches: string[];
  captainId?: string | null;
  patronId?: string | null;
}

export interface OrgView {
  org: { id: string; kind: OrgKind; name: string; area: string | null; city: string | null; logo_url: string | null; verified: boolean; review_status: 'pending' | 'approved' | 'rejected'; review_note: string | null;
    about?: string | null; website?: string | null; charity_status?: CharityStatus; charity_note?: string | null;
  };
  role: StaffRole;
  events: { id: string; name: string; kind: string; status: string; startsOn: string | null; visibility: string; category: string | null }[];
  staff: { userId: string; name: string; role: StaffRole; title: string | null; sportIds?: string[]; checked?: boolean }[];
  /** A school's staff see no pupils until the director confirms they were checked. */
  awaitingCheck?: boolean;
  players: OrgPlayer[];
  teams: OrgTeam[];
  /** Official circles, one per sport. */
  circles?: { id: string; name: string; sportId: string | null; sport: string }[];
  /** Adults asking to join (clubs and academies). */
  joinRequests?: { userId: string; name: string; photo: string | null; at: string }[];
  canTakeMembers?: boolean;
}

export interface RosterRow {
  name: string;
  birthDate: string;
  sex: 'male' | 'female';
  grade?: string;
  ref?: string;
  /** The signed consent form the school holds. */
  formDate: string;
  formNumber: string;
  publicName?: boolean;
  photos?: boolean;
  publicResults?: boolean;
  liveStream?: boolean;
}

export async function call<T>(path: string, token: string | null, init: { method?: string; body?: unknown } = {}, fallback = 'Something went wrong.'): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init.method ?? 'GET',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.body ? { 'content-type': 'application/json' } : {}) },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch {
    throw new Error('Could not reach the Chabuka server.');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? fallback);
  return data as T;
}

const post = <T>(path: string, token: string, body: unknown, fallback: string) => call<T>(path, token, { method: 'POST', body }, fallback);

export const fetchMyOrgs = (token: string) => call<{ orgs: MyOrg[] }>('/api/orgs/mine', token, {}, 'Could not load your organisations.');
export const fetchOrg = (token: string, orgId: string) => call<OrgView>(`/api/orgs/${orgId}`, token, {}, 'Could not load the organisation.');
export const createOrg = (token: string, body: { kind: OrgKind; name: string; area?: string; safeguardingAccepted?: boolean }) => post<{ orgId: string }>('/api/orgs', token, body, 'Could not create it.');
export const inviteStaff = (token: string, orgId: string, role: StaffRole) => post<{ url: string }>('/api/orgs/staff/invite', token, { orgId, role }, 'Could not make the link.');
export const claimStaffInvite = (token: string, code: string) => post<{ orgId: string }>('/api/orgs/staff/claim', token, { code }, 'Could not join.');
export const updateOrgDetails = (token: string, body: { orgId: string; about?: string; website?: string; area?: string; logoUrl?: string }) => post('/api/orgs/update', token, body, 'Could not save.');
export const submitCharity = (token: string, body: { orgId: string; registrar: string; registrationNumber: string; documentUrl: string }) => post('/api/orgs/charity', token, body, 'Could not send it.');
export const transferDirector = (token: string, orgId: string, toUserId: string) => post('/api/orgs/transfer-director', token, { orgId, toUserId }, 'Could not hand over.');
export const removeStaff = (token: string, orgId: string, staffUserId: string) => post('/api/orgs/staff/remove', token, { orgId, staffUserId }, 'Could not remove.');
export const importRoster = (token: string, orgId: string, rows: RosterRow[]) =>
  post<{ added: { playerId: string; name: string; claimUrl: string }[]; skipped: { row: number; name: string; reason: string }[] }>('/api/orgs/roster/import', token, { orgId, rows }, 'Could not upload the roster.');
export const updateMember = (token: string, body: { orgId: string; playerId: string; grade?: string; status?: 'active' | 'left' }) => post('/api/orgs/roster/update', token, body, 'Could not save.');
export const renewClaim = (token: string, orgId: string, playerId: string) => post<{ claimUrl: string }>('/api/orgs/roster/renew-claim', token, { orgId, playerId }, 'Could not make a new link.');
export const claimRoster = (token: string, code: string, birthDate: string) => post<{ childId: string }>('/api/orgs/roster/claim', token, { code, birthDate }, 'Could not link your child.');
export const createOrgCircle = (token: string, body: { orgId: string; sportId: string }) => post<{ circleId: string }>('/api/orgs/circles', token, body, 'Could not start the circle.');
export const askToJoinOrg = (token: string, orgId: string) => post<{ state: 'requested' | 'member' }>('/api/orgs/join-request', token, { orgId }, 'Could not send your request.');
export const decideOrgJoin = (token: string, body: { orgId: string; userId: string; approve: boolean }) => post<{ state: string }>('/api/orgs/join-request/decide', token, body, 'Could not answer the request.');
export const fetchOrgStanding = (token: string, orgId: string) => call<{ member: boolean; requested: boolean; staff: StaffRole | null }>(`/api/orgs/${orgId}/standing`, token, {}, 'Could not load.');
export const createOrgTeam = (token: string, body: { orgId: string; name: string; sportId: string; categoryLabel?: string; groupId?: string }) => post<{ teamId: string }>('/api/orgs/teams', token, body, 'Could not create the team.');
export const setSquad = (token: string, teamId: string, add: string[], remove: string[]) => post('/api/orgs/teams/squad', token, { teamId, add, remove }, 'Could not update the squad.');
export const addTeamCoach = (token: string, teamId: string, staffUserId: string) => post('/api/orgs/teams/coach', token, { teamId, staffUserId }, 'Could not add the coach.');
export const staffInvitePreview = (code: string) =>
  call<{ state: 'open' | 'used' | 'expired' | 'not_found'; orgName?: string; kind?: string; role?: string }>(`/api/orgs/join/${encodeURIComponent(code)}`, null);
/** The child's first name comes back only when signed in (pass the token). */
export const rosterClaimPreview = (code: string, token: string | null = null) =>
  call<{ state: 'open' | 'used' | 'expired' | 'not_found'; orgName?: string; kind?: string; childFirstName?: string }>(`/api/orgs/roster-claim/${encodeURIComponent(code)}`, token);

export const ORG_KIND_LABEL: Record<OrgKind, string> = {
  school: 'School',
  club: 'Club',
  academy: 'Academy',
  association: 'Association',
  ngo: 'NGO or charity',
  corporate: 'Company',
  faith: 'Church or faith group',
  community: 'Community group',
  college: 'College',
  university: 'University',
};
export const ORG_KINDS: OrgKind[] = ['school', 'college', 'university', 'club', 'academy', 'association', 'ngo', 'corporate', 'faith', 'community'];
export const ROLE_LABEL: Record<StaffRole, string> = { director: 'Director', coach: 'Coach', admin: 'Admin', lead: 'Sport lead' };

export const setSportLead = (token: string, orgId: string, staffUserId: string, sportIds: string[]) => post<{ role: StaffRole }>('/api/orgs/staff/sports', token, { orgId, staffUserId, sportIds }, 'Could not save their sports.');

export const setClubCaptain = (token: string, teamId: string, playerId: string | null) => post('/api/orgs/teams/captain', token, { teamId, playerId }, 'Could not set the captain.');
export const setPatron = (token: string, orgId: string, teamId: string, staffUserId: string | null) => post('/api/orgs/patron', token, { orgId, teamId, staffUserId }, 'Could not set the patron.');

export async function fetchRunsTeam(token: string, teamId: string): Promise<boolean> {
  return (await call<{ runs: boolean }>(`/api/teams/${teamId}/runs`, token, {}, 'Could not load.')).runs;
}

// --- roster spreadsheet (CSV; Excel and Google Sheets save as CSV) -------------------------------------------------
export const ROSTER_TEMPLATE = 'Name,Date of birth,Sex,Grade,Ref,Form date,Form number,Show full name,Show photos,Show results,Show on stream\nChipo Banda,2014-05-01,F,Grade 6,KP-0142,2027-01-12,C-001,N,N,N,N\n';

function splitCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',' || ch === ';' || ch === '\t') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

/** 2014-05-01, 01/05/2014 or 1-5-2014 (day first, as written in Zambia) to YYYY-MM-DD; '' if it can't be read. */
export function normaliseDate(v: string): string {
  const s = v.trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  return '';
}

function normaliseSex(v: string): 'male' | 'female' | '' {
  const s = v.trim().toLowerCase();
  if (['m', 'male', 'boy', 'b'].includes(s)) return 'male';
  if (['f', 'female', 'girl', 'g'].includes(s)) return 'female';
  return '';
}

/** Reads the roster file: finds the columns by their headings, and reports rows it cannot read. */
export function parseRoster(text: string): { rows: RosterRow[]; problems: string[] } {
  const all = splitCsv(text);
  if (all.length < 2) return { rows: [], problems: ['The file needs a heading row and at least one player.'] };
  const head = all[0]!.map((h) => h.trim().toLowerCase());
  // Each column is taken once, the consent columns first: "Form number" must not be read as the class or the ref.
  const taken = new Set<number>();
  const col = (...names: string[]) => {
    const i = head.findIndex((h, at) => !taken.has(at) && names.some((n) => h === n || h.includes(n)));
    if (i >= 0) taken.add(i);
    return i;
  };
  const iFormDate = col('form date');
  const iFormNumber = col('form number', 'form no');
  const consent = { publicName: col('show full name'), photos: col('show photos'), publicResults: col('show results'), liveStream: col('show on stream') };
  const iName = col('name', 'full name', 'pupil');
  const iDob = col('date of birth', 'dob', 'birth');
  const iSex = col('sex', 'gender');
  const iGrade = col('grade', 'class', 'form');
  const iRef = col('ref', 'number', 'id');
  const problems: string[] = [];
  if (iName < 0 || iDob < 0 || iSex < 0 || iFormDate < 0 || iFormNumber < 0) return { rows: [], problems: ['Headings needed: Name, Date of birth, Sex, Form date, Form number. Use the template.'] };
  const rows: RosterRow[] = [];
  all.slice(1).forEach((r, i) => {
    const name = (r[iName] ?? '').trim();
    const birthDate = normaliseDate(r[iDob] ?? '');
    const sex = normaliseSex(r[iSex] ?? '');
    const formDate = normaliseDate(r[iFormDate] ?? '');
    const formNumber = (r[iFormNumber] ?? '').trim();
    if (!name || !birthDate || !sex || !formDate || !formNumber) {
      const why = !name ? 'no name' : !birthDate ? 'date of birth not readable' : !sex ? 'sex should be M or F' : 'no signed form date and number';
      problems.push(`Line ${i + 2}${name ? ` (${name})` : ''}: ${why}.`);
      return;
    }
    rows.push({
      name,
      birthDate,
      sex,
      formDate,
      formNumber,
      // Off unless the form says yes.
      ...Object.fromEntries(Object.entries(consent).map(([key, at]) => [key, at >= 0 && ['y', 'yes'].includes((r[at] ?? '').trim().toLowerCase())])),
      ...(iGrade >= 0 && r[iGrade]?.trim() ? { grade: r[iGrade]!.trim() } : {}),
      ...(iRef >= 0 && r[iRef]?.trim() ? { ref: r[iRef]!.trim() } : {}),
    });
  });
  return { rows, problems };
}

// --- groups, school home, and asking to help run one (orgGroups.ts on the API) --------------------------------------
export type GroupKind = 'houses' | 'grades' | 'classes' | 'other';
export interface OrgGroup { id: string; name: string; colour: string | null; headCount: number | null; playerIds: string[]; teams: number }
export interface GroupsView {
  role: StaffRole;
  title: string | null;
  childrenAllowed: boolean;
  sportIds: string[];
  sets: { id: string; name: string; kind: GroupKind; groups: OrgGroup[] }[];
}
export interface HomeGame { id: string; home: string; away: string; homeScore: number | null; awayScore: number | null; status: string; startsAt: string | null }
export interface OrgHomeView {
  role: StaffRole;
  teams: number;
  joinRequests: number;
  staffRequests: { userId: string; name: string; message: string | null }[];
  today: HomeGame[];
  coming: HomeGame[];
  results: HomeGame[];
}
export const fetchGroups = (token: string, orgId: string) => call<GroupsView>(`/api/orgs/${orgId}/groups`, token, {}, 'Could not load the groups.');
export const fetchOrgHome = (token: string, orgId: string) => call<OrgHomeView>(`/api/orgs/${orgId}/home`, token, {}, 'Could not load.');
/** Every groups and set-up write: /api/orgs/<path>. */
export const orgAction = <T = unknown>(token: string, path: string, body: unknown) => post<T>(`/api/orgs/${path}`, token, body, 'Could not save.');
export const findOrgs = (token: string, search: string) =>
  call<{ orgs: { id: string; name: string; kind: OrgKind; area: string | null; mine: boolean }[] }>(`/api/orgs-find?search=${encodeURIComponent(search)}`, token);
