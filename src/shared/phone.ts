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

/** Shows a Turkish number in the familiar 0532 123 45 67 grouping; other numbers stay as typed. */
export function formatPhone(value: string): string {
  const compact = value.trim().replace(/[\s().-]/g, '');
  const digits = compact.replace(/^\+/, '');
  const group = (ten: string) =>
    `${ten.slice(0, 3)} ${ten.slice(3, 6)} ${ten.slice(6, 8)} ${ten.slice(8)}`;
  if (/^\d+$/.test(digits)) {
    if (digits.length === 12 && digits.startsWith('90'))
      return (compact.startsWith('+') ? '+90 ' : '0') + group(digits.slice(2));
    if (!compact.startsWith('+') && digits.length === 11 && digits.startsWith('0'))
      return '0' + group(digits.slice(1));
    if (!compact.startsWith('+') && digits.length === 10 && !digits.startsWith('0'))
      return '0' + group(digits);
  }
  return value.trim();
}
