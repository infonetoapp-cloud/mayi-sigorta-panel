const dayInIstanbul = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Istanbul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const dayMs = 86_400_000;
const deadlineTones = { late: 'danger', near: 'waiting', mid: 'info', later: 'success' } as const;

export const deadlineViews = [
  { id: 'all', label: 'Tümü', start: undefined, end: undefined, tone: 'neutral' },
  { id: 'late', label: 'Vadesi geçen', start: undefined, end: -1, tone: deadlineTones.late },
  { id: 'near', label: '0–7 gün', start: 0, end: 7, tone: deadlineTones.near },
  { id: 'mid', label: '8–15 gün', start: 8, end: 15, tone: deadlineTones.mid },
  { id: 'later', label: '16+ gün', start: 16, end: undefined, tone: deadlineTones.later },
] as const;

export function istanbulDay() {
  const parts = Object.fromEntries(
    dayInIstanbul.formatToParts(new Date()).map(({ type, value }) => [type, value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function shiftDeadlineDay(day: string, amount: number | undefined) {
  return amount === undefined
    ? ''
    : new Date(Date.parse(day + 'T00:00:00Z') + amount * dayMs).toISOString().slice(0, 10);
}

export function isEarlyForRenewal(availableOn: string | undefined, today = istanbulDay()) {
  return !!availableOn && today < availableOn;
}

export function deadlinePresentation(date: string, today = istanbulDay()) {
  const value = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(value.valueOf()) || value.toISOString().slice(0, 10) !== date)
    return { text: 'Vade belirtilmedi', tone: 'neutral' } as const;
  const days = Math.round((value.valueOf() - Date.parse(today + 'T00:00:00Z')) / dayMs);
  if (days < 0) return { text: `${-days} gün gecikti`, tone: deadlineTones.late } as const;
  if (days === 0) return { text: 'Bugün doluyor', tone: deadlineTones.near } as const;
  return {
    text: `${days} gün kaldı`,
    tone: days <= 7 ? deadlineTones.near : days <= 15 ? deadlineTones.mid : deadlineTones.later,
  } as const;
}
