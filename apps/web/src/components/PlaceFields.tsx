import { COUNTRIES, countryOf } from '@chabuka/shared';
import { fieldCls } from './CompetitionForms';

// Which country someone is in (and which clock, where the country has more than one). It sets their currency, their
// times and where places are searched for.

const OTHER = 'ZZ';
const SORTED = [...COUNTRIES].sort((a, b) => a.name.localeCompare(b.name));
const city = (zone: string) => zone.split('/').pop()!.replace(/_/g, ' ');

export default function PlaceFields({ country, zone, onChange, className }: { country: string; zone: string; onChange: (country: string, zone: string) => void; className?: string }) {
  const here = countryOf(country);
  const known = here.zones.length > 0;
  return (
    <>
      <label className={className ?? 'field'}>
        Country
        <select className={className ? fieldCls : 'input'} value={known ? here.code : OTHER} onChange={(e) => onChange(e.target.value, countryOf(e.target.value).zones[0] ?? zone)}>
          {SORTED.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
          <option value={OTHER}>Another country</option>
        </select>
      </label>
      {here.zones.length > 1 ? (
        <label className={className ?? 'field'}>
          Time zone
          <select className={className ? fieldCls : 'input'} value={zone} onChange={(e) => onChange(here.code, e.target.value)}>
            {here.zones.map((z) => (
              <option key={z} value={z}>
                {city(z)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </>
  );
}
