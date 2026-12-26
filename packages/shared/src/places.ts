// Countries and time (plan Part B, phase 5). One place for currency, time zone, dial code and grade names, so nothing
// else assumes Lusaka or Kwacha. Anything stored before countries existed is Zambia.

export const DEFAULT_COUNTRY = 'ZM';
export const DEFAULT_ZONE = 'Africa/Lusaka';

export interface Country {
  code: string;
  name: string;
  currency: string;
  dial: string;
  /** The first is the usual one. */
  zones: string[];
  /** Whether WaitApp can take mobile money there (its pawaPay and Lenco markets). Bookings and tickets can be paid online only here; cards (Dodo) are for subscription fees alone. */
  mobileMoney: boolean;
  grades: string[];
}

const numbered = (word: string, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `${word} ${from + i}`);
const GRADES = numbered('Grade', 1, 12);
const FRENCH = ['CP', 'CE1', 'CE2', 'CM1', 'CM2', '6e', '5e', '4e', '3e', '2nde', '1ere', 'Terminale'];

const c = (code: string, name: string, currency: string, dial: string, zones: string[], extra: Partial<Country> = {}): Country => ({ code, name, currency, dial, zones, mobileMoney: false, grades: GRADES, ...extra });
const paid = { mobileMoney: true };

export const COUNTRIES: Country[] = [
  c('ZM', 'Zambia', 'ZMW', '260', ['Africa/Lusaka'], paid),
  c('MW', 'Malawi', 'MWK', '265', ['Africa/Blantyre'], { ...paid, grades: [...numbered('Standard', 1, 8), ...numbered('Form', 1, 4)] }),
  c('UG', 'Uganda', 'UGX', '256', ['Africa/Kampala'], { ...paid, grades: [...numbered('P', 1, 7), ...numbered('S', 1, 6)] }),
  c('KE', 'Kenya', 'KES', '254', ['Africa/Nairobi'], { ...paid, grades: numbered('Grade', 1, 12) }),
  c('CD', 'DR Congo', 'CDF', '243', ['Africa/Kinshasa', 'Africa/Lubumbashi'], { ...paid, grades: FRENCH }),
  c('CM', 'Cameroon', 'XAF', '237', ['Africa/Douala'], { ...paid, grades: FRENCH }),
  c('CI', 'Ivory Coast', 'XOF', '225', ['Africa/Abidjan'], { ...paid, grades: FRENCH }),
  c('SN', 'Senegal', 'XOF', '221', ['Africa/Dakar'], { ...paid, grades: FRENCH }),
  c('SL', 'Sierra Leone', 'SLE', '232', ['Africa/Freetown'], { ...paid, grades: [...numbered('Class', 1, 6), ...numbered('JSS', 1, 3), ...numbered('SSS', 1, 3)] }),
  c('TZ', 'Tanzania', 'TZS', '255', ['Africa/Dar_es_Salaam']),
  c('RW', 'Rwanda', 'RWF', '250', ['Africa/Kigali']),
  c('BI', 'Burundi', 'BIF', '257', ['Africa/Bujumbura']),
  c('ZW', 'Zimbabwe', 'USD', '263', ['Africa/Harare']),
  c('BW', 'Botswana', 'BWP', '267', ['Africa/Gaborone'], { grades: [...numbered('Standard', 1, 7), ...numbered('Form', 1, 5)] }),
  c('NA', 'Namibia', 'NAD', '264', ['Africa/Windhoek']),
  c('ZA', 'South Africa', 'ZAR', '27', ['Africa/Johannesburg']),
  c('LS', 'Lesotho', 'LSL', '266', ['Africa/Maseru']),
  c('SZ', 'Eswatini', 'SZL', '268', ['Africa/Mbabane']),
  c('MZ', 'Mozambique', 'MZN', '258', ['Africa/Maputo']),
  c('AO', 'Angola', 'AOA', '244', ['Africa/Luanda']),
  c('NG', 'Nigeria', 'NGN', '234', ['Africa/Lagos'], { grades: [...numbered('Primary', 1, 6), ...numbered('JSS', 1, 3), ...numbered('SSS', 1, 3)] }),
  c('GH', 'Ghana', 'GHS', '233', ['Africa/Accra'], { grades: [...numbered('Class', 1, 6), ...numbered('JHS', 1, 3), ...numbered('SHS', 1, 3)] }),
  c('ET', 'Ethiopia', 'ETB', '251', ['Africa/Addis_Ababa']),
  c('EG', 'Egypt', 'EGP', '20', ['Africa/Cairo']),
  c('MA', 'Morocco', 'MAD', '212', ['Africa/Casablanca']),
  c('GB', 'United Kingdom', 'GBP', '44', ['Europe/London'], { grades: numbered('Year', 1, 13) }),
  c('IE', 'Ireland', 'EUR', '353', ['Europe/Dublin']),
  c('FR', 'France', 'EUR', '33', ['Europe/Paris'], { grades: FRENCH }),
  c('US', 'United States', 'USD', '1', ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles']),
  c('CA', 'Canada', 'CAD', '1', ['America/Toronto', 'America/Winnipeg', 'America/Edmonton', 'America/Vancouver']),
  c('AE', 'United Arab Emirates', 'AED', '971', ['Asia/Dubai']),
  c('IN', 'India', 'INR', '91', ['Asia/Kolkata'], { grades: numbered('Class', 1, 12) }),
  c('AU', 'Australia', 'AUD', '61', ['Australia/Sydney', 'Australia/Brisbane', 'Australia/Adelaide', 'Australia/Perth']),
];

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** A country we have no details for still works: dollars, no mobile money, and whatever zone the device says. */
export function countryOf(code?: string | null): Country {
  const wanted = (code ?? '').trim().toUpperCase() || DEFAULT_COUNTRY;
  return COUNTRIES.find((x) => x.code === wanted) ?? { code: wanted, name: wanted, currency: 'USD', dial: '', zones: [], mobileMoney: false, grades: GRADES };
}

export const currencyFor = (code?: string | null): string => countryOf(code).currency;
export const canPayOnline = (code?: string | null): boolean => countryOf(code).mobileMoney;
export const zoneOr = (zone?: string | null): string => (zone && isTimeZone(zone) ? zone : DEFAULT_ZONE);
/** Which country a device's zone most likely means, for a first guess the person can change. */
export const countryForZone = (zone?: string | null): string => COUNTRIES.find((x) => zone && x.zones.includes(zone))?.code ?? DEFAULT_COUNTRY;

/** Minutes ahead of UTC in this zone at this moment. */
export function zoneOffsetMinutes(at: Date, zone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: zoneOr(zone), hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(at)
      .map((p) => [p.type, Number(p.value)]),
  ) as Record<string, number>;
  return Math.round((Date.UTC(parts['year']!, parts['month']! - 1, parts['day']!, parts['hour']!, parts['minute']!, parts['second']!) - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** The instant of a date and time as a clock in that zone shows it. */
export function instantIn(ymd: string, time: string, zone: string): Date {
  const [y, mo, d] = ymd.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const first = wall - zoneOffsetMinutes(new Date(wall), zone) * 60_000;
  // Once more, for the hours either side of a clock change.
  return new Date(wall - zoneOffsetMinutes(new Date(first), zone) * 60_000);
}

const two = (n: number) => String(n).padStart(2, '0');
/** "2026-11-07T16:00:00+02:00": a moment written with that zone's clock and offset. */
export function isoIn(at: Date, zone: string): string {
  const offset = zoneOffsetMinutes(at, zone);
  const clock = new Date(at.getTime() + offset * 60_000).toISOString().slice(0, 19);
  return `${clock}${offset < 0 ? '-' : '+'}${two(Math.floor(Math.abs(offset) / 60))}:${two(Math.abs(offset) % 60)}`;
}
export const dayIn = (at: Date | string, zone: string): string => isoIn(new Date(at), zone).slice(0, 10);
export const clockIn = (at: Date | string, zone: string): string => isoIn(new Date(at), zone).slice(11, 16);
