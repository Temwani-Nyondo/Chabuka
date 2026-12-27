/** Every sport a circle does, the main one first. */
export const circleSports = (c: { sport_id?: string | null; also_sport_ids?: string[] }): string[] => [...(c.sport_id ? [c.sport_id] : []), ...(c.also_sport_ids ?? [])];
