/**
 * A light check for typed phone numbers. Accepts Turkish numbers with or without a leading 0, 90 or
 * +90 (0532 123 45 67, 532 123 45 67, +90 532 123 45 67) and foreign numbers written with a leading +.
 * Returns a short Turkish message when the number cannot be dialled, otherwise null.
 */
export const PHONE_HINT = 'Telefonu 0532 123 45 67 biçiminde yazın.';

export function phoneProblem(value: string): string | null {
  const compact = value.trim().replace(/[\s().-]/g, '');
  if (!compact) return null;
  if (!/^\+?\d+$/.test(compact)) return PHONE_HINT;
  const digits = compact.replace('+', '');
  const valid = compact.startsWith('+')
    ? digits.startsWith('90')
      ? digits.length === 12
      : digits.length >= 8 && digits.length <= 15
    : digits.startsWith('90')
      ? digits.length === 12
      : digits.startsWith('0')
        ? digits.length === 11
        : digits.length === 10;
  return valid ? null : PHONE_HINT;
}
