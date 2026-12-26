import { CalendarDays, House, Inbox, ListOrdered, Menu, Settings2, Shield, Sun, Swords, UserCog, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Place } from './places';

export interface WorkTab { to: string; label: string; icon: LucideIcon; tab: string }

/** The bottom bar inside a school, league or venue. The first tab is the one the page opens on. */
export function workspaceTabs(p: Place): WorkTab[] {
  const make = (base: string, rows: [string, string, LucideIcon][]) => rows.map(([tab, label, icon]) => ({ tab, label, icon, to: `${base}?tab=${tab}` }));
  if (p.type === 'league') return make(p.path, [['home', 'Home', House], ['fixtures', 'Fixtures', Swords], ['table', 'Table', ListOrdered], ['teams', 'Teams', Shield]]);
  if (p.type === 'org') return make(p.path, [['home', 'Home', House], ['events', 'Activities', CalendarDays], ['teams', 'Teams', Shield], ['more', 'More', Menu]]);
  return make(p.path, [['today', 'Today', Sun], ['calendar', 'Calendar', CalendarDays], ['requests', 'Requests', Inbox], ['setup', 'Setup', Settings2]]);
}

/** What + offers inside a workspace, above the usual choices. */
export function workspaceActions(p: Place): { to: string; title: string; icon: LucideIcon }[] {
  if (p.type === 'league') {
    return [
      { to: `${p.path}?tab=teams&do=add-team`, title: 'Add a team', icon: Shield },
      { to: `${p.path}?tab=fixtures&do=paste`, title: 'Add fixtures or results', icon: Swords },
    ];
  }
  if (p.type === 'org') {
    return [
      { to: `${p.path}?tab=events`, title: 'Activities', icon: CalendarDays },
      { to: `${p.path}?tab=teams`, title: 'Teams', icon: Shield },
      ...(p.director ? [{ to: `${p.path}?tab=staff`, title: 'Invite staff', icon: UserCog }] : []),
      { to: `${p.path}?tab=groups`, title: 'Houses and classes', icon: Users },
    ];
  }
  return [
    { to: `${p.path}?tab=calendar`, title: 'Add a booking', icon: CalendarDays },
    { to: `${p.path}?tab=setup`, title: 'Close a time', icon: Settings2 },
  ];
}
