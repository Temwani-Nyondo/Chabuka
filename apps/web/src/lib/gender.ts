/** The two answers women's and men's games go by; anything else reads as not said. */
export const genderValue = (g: string | null | undefined): '' | 'female' | 'male' => {
  const v = (g ?? '').trim().toLowerCase();
  return v.startsWith('f') || v.startsWith('w') ? 'female' : v.startsWith('m') ? 'male' : '';
};
export const GENDER_OPTIONS = [
  { value: '', label: 'Prefer not to say' },
  { value: 'female', label: 'Woman' },
  { value: 'male', label: 'Man' },
] as const;
