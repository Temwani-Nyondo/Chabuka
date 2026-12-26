import { describe, expect, it } from 'vitest';
import { COUNTRIES, canPayOnline, countryForZone, countryOf, currencyFor, dayIn, instantIn, isTimeZone, isoIn } from './places.js';

describe('countries and time', () => {
  it('takes mobile money in exactly the WaitApp markets', () => {
    expect(COUNTRIES.filter((c) => c.mobileMoney).map((c) => c.code).sort()).toEqual(['CD', 'CI', 'CM', 'KE', 'MW', 'SL', 'SN', 'UG', 'ZM']);
    expect([canPayOnline('TZ'), canPayOnline('zm'), canPayOnline(null)]).toEqual([false, true, true]);
    expect([currencyFor('MW'), currencyFor('XX'), countryOf('XX').dial]).toEqual(['MWK', 'USD', '']);
    for (const c of COUNTRIES) for (const z of c.zones) expect(isTimeZone(z), z).toBe(true);
  });

  it('reads and writes a clock in any zone, through a summer time change', () => {
    expect(instantIn('2026-11-07', '16:00', 'Africa/Lusaka').toISOString()).toBe('2026-11-07T14:00:00.000Z');
    expect(isoIn(new Date('2026-11-07T14:00:00Z'), 'Africa/Nairobi')).toBe('2026-11-07T17:00:00+03:00');
    expect(instantIn('2027-07-01', '12:00', 'Europe/London').toISOString()).toBe('2027-07-01T11:00:00.000Z');
    expect(instantIn('2027-01-01', '12:00', 'America/New_York').toISOString()).toBe('2027-01-01T17:00:00.000Z');
    expect(dayIn('2026-11-07T23:00:00Z', 'Africa/Lusaka')).toBe('2026-11-08');
    expect(countryForZone('Africa/Kampala')).toBe('UG');
  });
});
