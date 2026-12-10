import { z } from 'zod';

export const RENEWAL_ANALYSIS_PATH = '/renewals/analysis';
export const RENEWAL_ANALYSIS_API = '/api/renewals/analysis';
export const RECOVERY_TASK_TITLE = 'Geri kazanım takibi';
export const RECOVERY_TASK_ACTION = 'renewal.recovery.followup';
export function isRenewalAnalysisLocation(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (value === RENEWAL_ANALYSIS_PATH || value.startsWith(RENEWAL_ANALYSIS_PATH + '?'))
  );
}
export function isRecoveryAnalysisLocation(value: unknown): value is string {
  return (
    isRenewalAnalysisLocation(value) &&
    ['recovered', 'unrecovered'].includes(
      new URLSearchParams(value.split('?')[1]).get('metric') ?? '',
    )
  );
}
const key = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const count = z.number().int().nonnegative();
const currency = z.string().regex(/^[A-Z]{3}$/);
const date = z.iso.date();
export const analysisMetrics = [
  'total',
  'won',
  'lost',
  'open',
  'overdue',
  'voided',
  'unverified',
  'closed',
  'newPremium',
  'preservedPremium',
  'lostPremium',
  'recovered',
  'unrecovered',
] as const;
const metricSchema = z.enum(analysisMetrics);
export type AnalysisMetric = z.infer<typeof metricSchema>;
export const analysisMetricLabels: Record<AnalysisMetric, string> = {
  total: 'Dönemdeki yenilemeler',
  won: 'Yenilenen',
  lost: 'Yenilenmeyen',
  open: 'Açık',
  overdue: 'Bu dönemde vadesi geçip açık kalan yenilemeler',
  voided: 'Geçersiz',
  unverified: 'Doğrulanmamış sonuçlar',
  closed: 'Sonuçlanan işler',
  newPremium: 'Yeni dönem primi',
  preservedPremium: 'Korunan eski prim',
  lostPremium: 'Yenilenmeyen eski prim',
  recovered: 'Geri kazanılan müşteriler',
  unrecovered: 'Geri kazanılamayan müşteriler',
};
export const renewalAnalysisQuery = z
  .strictObject({
    period: z.enum(['due', 'closed']),
    from: date,
    to: date,
    branch: key.optional(),
    insurer: key.optional(),
    metric: metricSchema.optional(),
    reason: key.optional(),
    currency: currency.optional(),
    cursor: z.string().min(1).max(768).optional(),
  })
  .refine(
    (q) =>
      q.from <= q.to &&
      q.from >= '0001-01-01' &&
      q.to <= '9998-12-31' &&
      (!q.cursor || !!q.metric) &&
      (!q.reason || q.metric === 'lost') &&
      !!q.currency ===
        (q.metric === 'newPremium' ||
          q.metric === 'preservedPremium' ||
          q.metric === 'lostPremium'),
  );
export type RenewalAnalysisQuery = z.infer<typeof renewalAnalysisQuery>;
export function priorYearRange({ from, to }: Pick<RenewalAnalysisQuery, 'from' | 'to'>) {
  if (from.startsWith('0001-')) return null;
  function shift(date: string) {
    const year = Number(date.slice(0, 4)) - 1;
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return (
      String(year).padStart(4, '0') + (!leap && date.endsWith('-02-29') ? '-02-28' : date.slice(4))
    );
  }
  return { from: shift(from), to: shift(to) };
}
const counts = z.object({
  total: count,
  won: count,
  lost: count,
  open: count,
  overdue: count,
  voided: count,
  unverified: count,
});
export type RenewalAnalysisCounts = z.infer<typeof counts>;
const option = z.object({ id: key, name: z.string() });
const amount = z.object({ currency, minor: z.string().regex(/^\d+$/) });
const group = option.extend({ counts });
export const renewalAnalysisSummarySchema = z.object({
  counts,
  branches: z.array(group),
  previous: z.object({ from: date, to: date, branches: z.array(group) }).nullable(),
  recoveredCustomers: count.nullable(),
  unrecoveredCustomers: count.nullable(),
  insurers: z.array(group),
  branchOptions: z.array(option),
  insurerOptions: z.array(option),
  reasons: z.array(option.extend({ count, amounts: z.array(amount) })),
  premiums: z.object({
    newPremium: z.array(amount),
    preservedPremium: z.array(amount),
    lostPremium: z.array(amount),
  }),
  timestamp: z.iso.datetime(),
});
export const renewalAnalysisRecordsSchema = z.object({
  items: z.array(
    z.object({
      id: key,
      customer: z.string(),
      policyNumber: z.string(),
      branch: z.string(),
      insurer: z.string(),
      dueOn: date,
      closedAt: z.string().nullable(),
      result: z.enum(['OPEN', 'WON', 'LOST', 'VOIDED', 'UNVERIFIED']),
      lossReason: z.string().nullable(),
      lossNote: z.string().nullable(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export const recoveredCustomersSchema = z.object({
  items: z.array(z.object({ id: key, name: z.string(), startedOn: date })),
  nextCursor: z.string().nullable(),
});
export const unrecoveredCustomersSchema = z.object({
  items: z.array(
    z.object({
      id: key,
      name: z.string(),
      branchId: key,
      branch: z.string(),
      lostOn: date,
      canPlan: z.union([z.literal(0), z.literal(1)]),
      openTaskId: key.nullish(),
      restoreTaskId: key.nullish(),
      restoreTaskVersion: z.number().int().positive().nullish(),
      restoreDueAt: z.iso.datetime().nullish(),
      followup: z.enum(['OPEN', 'AVAILABLE', 'OPTED_OUT', 'UNAVAILABLE', 'COMPLETED', 'CANCELLED']),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export const recoveryFollowupSchema = z.strictObject({
  filters: z
    .strictObject({
      period: z.enum(['due', 'closed']),
      from: date,
      to: date,
      branch: key.optional(),
      insurer: key.optional(),
    })
    .refine((q) => renewalAnalysisQuery.safeParse(q).success),
  customerId: key,
  branchId: key,
  dueAt: z.iso.datetime({ precision: 3 }),
});
export const recoveryFollowupRestoreSchema = z.strictObject({
  filters: recoveryFollowupSchema.shape.filters,
  customerId: key,
  taskId: key,
  expectedTaskVersion: z.number().int().positive().safe(),
});
export const recoveryFollowupResultSchema = z.strictObject({
  operationId: z.uuid(),
  taskId: key,
  customerId: key,
  dueAt: z.iso.datetime({ precision: 3 }),
});
