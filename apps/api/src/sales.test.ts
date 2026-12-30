import { describe, expect, it } from 'vitest';
import { saleEnd, salesOf } from './sales.js';

describe('when selling ends', () => {
  it('runs to the end of the last day, and never before the date it is listed under', () => {
    expect(saleEnd('2027-02-03', '2027-02-01T08:00:00+02:00', 'Africa/Lusaka')).toContain('2027-02-03T23:59');
    expect(saleEnd(null, '2027-02-01T08:00:00+02:00', 'Africa/Lusaka')).toContain('2027-02-01T23:59');
    expect(saleEnd('2027-01-01', '2027-02-01T08:00:00+02:00', 'Africa/Lusaka')).toContain('2027-02-01T23:59');
  });
});

describe('everything a competition has on sale', () => {
  it('lists each sale that reached WaitApp', () => {
    const sales = salesOf({ id: 'c', org_id: 'o', waitapp_event_id: 'e1', spectator_sale_id: 's', spectator_event_id: 'e2', donation_sale_id: null, sponsor_event_id: null });
    expect(sales.map((s) => [s.saleId, s.eventId])).toEqual([['c', 'e1'], ['s', 'e2']]);
  });
});
