import { z } from 'zod';
import { SalesWriteError, verifySalesCommand, type SalesAttempt } from '../sales/sales-write';
import { CustomerReadError, readCustomerResource } from '../customers/customer-resource';
import { istanbulToday, validBirthDate } from '../../../shared/customer-profile';
import { shiftDeadlineDay } from '../renewals/renewal-deadline';
import { canonicalOccurrence, localOccurrence } from './interaction-model';

const id = z.string().min(1).max(128);
const version = z.number().int().positive().safe();
const base = z.object({ renewalId: id, renewalVersion: version, taskId: id, taskVersion: version });
const cycle = z.object({ caseId: id, expectedCaseVersion: version });
export const closeContextSchema = base.extend({
  renewalWindowDays: z.number().int().min(1).max(120).default(30),
  lossReasons: z.array(
    z.object({
      id,
      code: z.string().min(1),
      name: z.string().min(1),
      status: z.literal('ACTIVE'),
      version,
    }),
  ),
  salesCycle: cycle.extend({ canCreateFollowup: z.boolean() }).nullable(),
});

export function estimateNextRenewalDate(endDate: string, now = new Date()) {
  if (!validBirthDate(endDate)) return '';
  const today = istanbulToday(now);
  const [year, month, day] = endDate.split('-').map(Number) as [number, number, number];
  const anniversary = (nextYear: number) => {
    const lastDay = new Date(Date.UTC(nextYear, month, 0)).getUTCDate();
    return new Date(Date.UTC(nextYear, month - 1, Math.min(day, lastDay)))
      .toISOString()
      .slice(0, 10);
  };
  const nextYear = Math.max(year + 1, Number(today.slice(0, 4)));
  const estimate = anniversary(nextYear);
  return estimate > today ? estimate : anniversary(nextYear + 1);
}

export function suggestRenewalReminder(cycleDate: string, windowDays: number, now = new Date()) {
  if (!validBirthDate(cycleDate)) return '';
  const proposed = shiftDeadlineDay(cycleDate, -windowDays) + 'T09:00';
  const utc = canonicalOccurrence(proposed);
  if (utc && Date.parse(utc) > now.getTime()) return proposed;
  const soon = localOccurrence(
    new Date((Math.floor(now.getTime() / 60000) + 1) * 60000).toISOString(),
  );
  return soon.slice(0, 10) < cycleDate ? soon.slice(0, 16) : '';
}
export const reopenContextSchema = base.extend({
  salesCycle: cycle
    .extend({
      resultRevisionId: id,
      successorCaseId: id.nullable(),
      successorDueAt: z.string().datetime().nullable(),
      canRecall: z.boolean(),
    })
    .nullable(),
});
export async function readCloseCycle(id: string, signal: AbortSignal) {
  return closeContextSchema.parse(
    await readCustomerResource(
      `/api/renewals/${encodeURIComponent(id)}/cycle-context?mode=close`,
      signal,
    ),
  );
}
export const renewalReopenResultSchema = z.object({
  renewalId: id,
  renewalVersion: version,
  primaryTaskId: id,
  taskVersion: z.literal(1),
  closedTaskId: id,
  closedTaskVersion: version,
  salesCycle: cycle
    .extend({
      resultRevisionId: id,
      successorCaseId: id.nullable(),
      successorTaskId: id.nullable(),
    })
    .optional(),
});

/** A renewal can have a sales case before any prices have been entered. */
export async function prepareCloseCycle(
  customerId: string,
  current: z.infer<typeof closeContextSchema>,
  dueAt: string,
  admission: { current: SalesAttempt | null },
  signal: AbortSignal,
) {
  admission.current ??= {
    url: `/api/customers/${encodeURIComponent(customerId)}/sales-cases`,
    body: JSON.stringify({
      context: 'RENEWAL',
      renewalId: current.renewalId,
      expectedVersion: current.renewalVersion,
      expectedPrimaryTaskId: current.taskId,
      expectedPrimaryTaskVersion: current.taskVersion,
    }),
    key: crypto.randomUUID(),
  };
  let result;
  try {
    result = await verifySalesCommand(admission.current, (attempt) => {
      admission.current = attempt;
    });
  } catch (error) {
    if (!(error instanceof SalesWriteError) || !error.definitive) throw error;
    admission.current = null;
    // Another employee may have opened the same renewal case while this form was open.
    if (error.status !== 409) throw error;
    const latest = await readCloseCycle(current.renewalId, signal).catch((cause: unknown) => {
      // A closed renewal no longer has an open cycle. Preserve the definitive conflict.
      if (cause instanceof CustomerReadError && [404, 409].includes(cause.status)) throw error;
      throw cause;
    });
    if (
      latest.salesCycle &&
      latest.taskId === current.taskId &&
      latest.taskVersion === current.taskVersion &&
      latest.renewalVersion === current.renewalVersion
    )
      return latest;
    throw error;
  }
  const prepared = await readCloseCycle(current.renewalId, signal);
  if (
    result.taskId !== current.taskId ||
    result.taskVersion !== current.taskVersion ||
    result.dueAt !== dueAt ||
    prepared.taskId !== current.taskId ||
    prepared.taskVersion !== current.taskVersion ||
    prepared.renewalVersion !== current.renewalVersion ||
    prepared.salesCycle?.caseId !== result.caseId
  )
    throw new Error('Yenileme takip bilgisi değişti. Güncel kaydı karşılaştırın.');
  admission.current = null;
  return prepared;
}
