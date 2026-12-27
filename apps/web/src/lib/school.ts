import { call } from './orgs';

// The school sport year, sports days, grounds and former students (schoolLife.ts, grounds.ts and alumni.ts on the API).

export const schoolGet = <T>(path: string, token: string | null) => call<T>(path, token, {}, 'Could not load.');
export const schoolPost = <T = unknown>(path: string, token: string, body: unknown) => call<T>(path, token, { method: 'POST', body }, 'That did not work.');

export interface CalendarView { today: string; items: { kind: 'game' | 'activity' | 'duty'; id: string; date: string; time: string | null; title: string; detail: string | null }[] }
export interface TimetableView { canManage: boolean; spaces: { id: string; name: string }[]; lessons: { id: string; weekday: number; starts: string; ends: string; className: string; spaceId: string | null; space: string | null; teacher: string | null }[] }
export interface DutiesView { canManage: boolean; staff: { userId: string; name: string }[]; duties: { id: string; userId: string; name: string; date: string; time: string | null; what: string; place: string | null; mine: boolean }[] }
export interface AwardsView { canManage: boolean; mySports: string[] | null; awards: { id: string; name: string; term: string | null; sportId: string | null; sport: string | null; to: string }[] }
export interface GroundsView {
  canManage: boolean;
  level: 'primary' | 'secondary' | null;
  place: { location: string; lat: number | null; lng: number | null };
  hasAccount: boolean;
  /** The school's teams this person may book a space for. */
  teams: { id: string; name: string }[];
  spaces: { id: string; name: string; days: number[]; from: string | null; to: string | null; audiences: string[]; price: number | null; currency: string | null }[];
  requests: { id: string; forWhom: string | null; amount: number | null; paid: number; currency: string | null; space: string; date: string; from: string; to: string; by: string; responsible: string; note: string | null; status: string }[];
}
export interface OpenSpaces { place?: { location: string; lat: number | null; lng: number | null }; spaces: { id: string; name: string; days: number[]; from: string; to: string; audiences: string[]; price: number | null; currency: string | null; taken: { date: string; from: string; to: string }[] }[] }
export interface FormerStudents { alumni: { userId: string; nameAtSchool: string; yearLeft: number; note: string | null; status: string }[] }
export interface RunSheetView {
  name: string;
  date: string | null;
  canManage: boolean;
  orgIds: string[];
  roster: { playerId: string; orgId: string; name: string }[];
  events: { id: string; name: string; bornFrom: number | null; bornTo: number | null; sex: string | null; startsAt: string | null; place: string | null; inCharge: string | null; entries: { playerId: string; orgId: string; name: string }[] }[];
}
export interface MyEntries { entries: { activity: string; date: string; event: string; time: string | null; place: string | null; child: string | null }[] }

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** Monday first, as a school week reads. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0];
export const AUDIENCE_LABEL: Record<string, string> = { former_students: 'Former students', parents: 'Parents', clubs: 'Club captains', anyone: 'Anyone' };
export interface MySpaceRequests { requests: { id: string; space: string; date: string; from: string; to: string; status: string; amount: number | null; paid: number; currency: string | null; payUrl: string | null }[] }
export interface TeamPitchesView { orgId: string | null; spaces: { id: string; name: string }[]; bookings: { id: string; space: string; date: string; from: string; to: string }[] }
