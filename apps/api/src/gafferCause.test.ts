import { describe, expect, it } from 'vitest';
import { DOMAINS, DOMAIN_TOOL_DEFS, domainAction } from './gafferDomains.js';

describe('Gaffer: events for a cause', () => {
  it('reads run straight away; anything that changes or sells needs a yes first', () => {
    for (const a of ['impact', 'fundraising', 'sponsorship', 'ticket_sales', 'org_page', 'draft_match_report']) expect(domainAction('cause_events', a).spec.read).toBe(true);
    for (const a of ['set_visibility', 'open_spectator_tickets', 'open_donations', 'sponsor_package', 'open_sponsor_sales', 'set_impact_numbers', 'book_venue']) expect(domainAction('cause_events', a).spec.read).toBeFalsy();
    expect(domainAction('tournaments', 'post_update').spec.read).toBeFalsy();
  });

  it('has no action that pays out or moves money', () => {
    const names = Object.keys(DOMAINS['cause_events']!.actions).join(' ');
    expect(names).not.toMatch(/payout|withdraw|refund|transfer|stake/);
    expect(DOMAIN_TOOL_DEFS.some((t) => t.type === 'function' && t.function.name === 'cause_events')).toBe(true);
  });
});
