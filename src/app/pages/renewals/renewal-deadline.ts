const dayInIstanbul = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Istanbul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const dayMs = 86_400_000;

export const deadlineViews = [
  { id: 'all', label: 'Tümü', start: undefined, end: undefined },
  { id: 'late', label: 'Geciken', start: undefined, end: -1 },
  { id: 'near', label: '0–7 gün', start: 0, end: 7 },
  { id: 'mid', label: '8–15 gün', start: 8, end: 15 },
  { id: 'later', label: '16+ gün', start: 16, end: undefined },
] as const;

export function istanbulDay() {
  const parts = Object.fromEntries(
    dayInIstanbul.formatToParts().map(({ type, value }) => [type, value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function shiftDeadlineDay(day: string, amount: number | undefined) {
  return amount === undefined
    ? ''
    : new Date(Date.parse(day + 'T00:00:00Z') + amount * dayMs).toISOString().slice(0, 10);
}

export function deadlinePresentation(date: string, today = istanbulDay()) {
  const value = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(value.valueOf()) || value.toISOString().slice(0, 10) !== date)
    return { text: 'Vade belirtilmedi', tone: 'neutral' } as const;
  const days = Math.round((value.valueOf() - Date.parse(today + 'T00:00:00Z')) / dayMs);
  if (days < 0) return { text: `${-days} gün gecikti`, tone: 'danger' } as const;
  if (days === 0) return { text: 'Bugün doluyor', tone: 'danger' } as const;
  return {
    text: `${days} gün kaldı`,
    tone: days <= 7 ? 'danger' : days <= 15 ? 'waiting' : 'success',
  } as const;
}
