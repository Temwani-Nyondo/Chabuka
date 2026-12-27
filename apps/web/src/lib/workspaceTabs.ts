import { Building, CalendarDays, House, Inbox, ListOrdered, Lock, MapPin, Megaphone, Menu, Newspaper, ScrollText, Settings2, Shield, Sun, Swords, TrendingUp, Trophy, UserCog, UserPlus, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Place } from './places';

export interface WorkTab { to: string; label: string; icon: LucideIcon; tab: string }
export interface WorkLink { to: string; title: string; icon: LucideIcon; tab?: string }

/** A place's own menu: its tabs, then More. `more` is null where the place's page has its own More screen. */
export interface WorkMenu { tabs: WorkTab[]; more: WorkLink[] | null }

export function workspaceMenu(p: Place): WorkMenu {
  const make = (rows: [string, string, LucideIcon][]) => rows.map(([tab, label, icon]) => ({ tab, label, icon, to: `${p.path}?tab=${tab}` }));
  const link = (tab: string, title: string, icon: LucideIcon): WorkLink => ({ tab, title, icon, to: `${p.path}?tab=${tab}` });
  const id = p.base.split('/')[2] ?? '';

  if (p.type === 'team') {
    return {
      tabs: make([['overview', 'Home', House], ['fixtures', 'Games', Swords], ['squad', 'Squad', Users]]),
      more: [...(p.leader ? [link('admin', 'Team settings', Settings2)] : []), { to: `/rules/team/${id}`, title: 'Team rules', icon: ScrollText }],
    };
  }
  if (p.type === 'org') {
    // Schools, colleges and universities open on their sport year; teams and activities are under More.
    if (p.education) return { tabs: make([['home', 'Home', House], ['sports', 'Our sports', Trophy], ['calendar', 'Calendar', CalendarDays], ['grounds', 'Grounds', MapPin], ['more', 'More', Menu]]), more: null };
    return { tabs: make([['home', 'Home', House], ['teams', 'Teams', Shield], ['events', 'Events', CalendarDays], ['more', 'More', Menu]]), more: null };
  }
  if (p.type === 'league') {
    return { tabs: make([['home', 'Home', House], ['fixtures', 'Games', Swords], ['table', 'Table', ListOrdered]]), more: [link('teams', 'Teams', Shield)] };
  }
  if (p.type === 'competition') {
    return {
      tabs: make([['overview', 'Home', House], ['fixtures', 'Games', Swords], ['table', 'Table', ListOrdered]]),
      more: [link('teams', 'Teams', Shield), link('news', 'News', Newspaper), link('manage', 'Manage', Settings2)],
    };
  }
  return {
    tabs: make([['today', 'Today', Sun], ['calendar', 'Calendar', CalendarDays], ['requests', 'Requests', Inbox]]),
    more: [link('setup', 'Setup', Settings2), link('numbers', 'Numbers', TrendingUp), { to: p.base, title: 'Public venue page', icon: Building }],
  };
}

export type WorkAction = { title: string; icon: LucideIcon } & ({ to: string } | { challenge: string });

/** What + offers inside a place: that place's own actions, each opening its form. Empty means the usual five. */
export function workspaceActions(p: Place): WorkAction[] {
  const id = p.base.split('/')[2] ?? '';
  if (p.type === 'team') {
    return p.leader
      ? [
          { title: 'Challenge a team', icon: Swords, challenge: id },
          { title: 'Invite players', icon: UserPlus, to: `${p.path}?tab=squad&do=invite` },
        ]
      : [];
  }
  if (p.type === 'org') {
    const manages = p.role === 'director' || p.role === 'admin';
    const teams = p.role === 'director' || p.role === 'coach' || p.role === 'lead';
    return [
      ...(teams && p.canStart ? [{ title: 'New team', icon: Shield, to: `${p.path}?tab=teams&do=new-team` }] : []),
      ...(manages && p.approved ? [{ title: 'New event', icon: Trophy, to: `/competitions/new?org=${id}` }] : []),
      ...(manages ? [{ title: 'New school or club activity', icon: CalendarDays, to: `${p.path}?tab=events&do=activity` }] : []),
      ...(manages && p.canStart ? [{ title: 'Add players', icon: Users, to: `${p.path}?tab=players&do=upload` }] : []),
      ...(p.role === 'director' ? [{ title: 'Invite staff', icon: UserCog, to: `${p.path}?tab=staff` }] : []),
    ];
  }
  if (p.type === 'league') {
    return [
      ...(p.organiser ? [{ title: 'Add a team', icon: Shield, to: `${p.path}?tab=teams&do=add-team` }] : []),
      { title: 'Add games or results', icon: Swords, to: `${p.path}?tab=fixtures&do=paste` },
    ];
  }
  if (p.type === 'competition') {
    return [
      { title: 'Add teams', icon: Shield, to: `${p.path}?tab=manage` },
      { title: 'Enter a result', icon: Swords, to: `${p.path}?tab=fixtures` },
      { title: 'Post news', icon: Megaphone, to: `${p.path}?tab=news` },
    ];
  }
  return [
    { title: 'Add a booking', icon: CalendarDays, to: `${p.path}?tab=calendar&do=booking` },
    { title: 'Close a time', icon: Lock, to: `${p.path}?tab=setup&do=close` },
  ];
}
