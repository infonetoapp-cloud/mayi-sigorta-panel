/** Date-only customer data: never convert birthdays to an instant or store age. */
export function istanbulToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function validBirthDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01') return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function referenceSearchKey(value: string): string {
  return value.normalize('NFC').trim().toLocaleLowerCase('tr-TR').replace(/\s+/gu, ' ');
}

export const MAX_CUSTOMER_OCCUPATION_LENGTH = 80;
export const MAX_CUSTOMER_AGE_FILTER = 9999;

export function occupationSearchKey(value: string): string {
  return referenceSearchKey(value);
}

export function birthDateCutoffForAge(today: string, age: number): string {
  const year = Number(today.slice(0, 4)) - age;
  if (year < 1) return '0000-12-31';
  const candidate = String(year).padStart(4, '0') + today.slice(4);
  return validBirthDate(candidate) ? candidate : candidate.slice(0, 8) + '28';
}

export interface CustomerReferenceOption {
  membershipId: string;
  displayName: string;
}
export interface CustomerReferenceOptions {
  items: CustomerReferenceOption[];
  nextCursor: string | null;
}
