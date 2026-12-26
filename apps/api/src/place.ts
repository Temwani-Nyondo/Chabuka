import type { SupabaseClient } from '@supabase/supabase-js';
import { countryOf, DEFAULT_COUNTRY, zoneOr } from '@chabuka/shared';

// Where a record is (plan Part B, phase 5): its country, clock and money. Nothing stored means Zambia.

export interface Place { countryCode: string; zone: string; currency: string }

export type PlaceTable = 'profiles' | 'organisations' | 'venues' | 'competitions' | 'matches' | 'leagues';

export async function placeOf(svc: SupabaseClient, table: PlaceTable, id: string | null | undefined): Promise<Place> {
  const { data } = id ? await svc.from(table).select('country_code,time_zone').eq('id', id).maybeSingle() : { data: null };
  const row = data as { country_code?: string | null; time_zone?: string | null } | null;
  const countryCode = row?.country_code ?? DEFAULT_COUNTRY;
  return { countryCode, zone: zoneOr(row?.time_zone), currency: countryOf(countryCode).currency };
}
