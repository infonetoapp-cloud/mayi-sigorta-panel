import { z } from 'zod';
import {
  financeMethodLabels,
  financeReasons,
  type FinanceDetail,
  type FinancePage,
} from '../../../shared/finance';

const id = z.string().min(1);
const minor = z.number().int().nonnegative();
const date = z.iso.date();
const version = z.number().int().positive();
const status = z.enum(['ACTIVE', 'VOIDED']);
const reason = z.enum(Object.keys(financeReasons) as (keyof typeof financeReasons)[]).nullable();
const amounts = {
  currency: z.string().regex(/^[A-Z]{3}$/),
  amountMinor: minor,
  collectedMinor: minor,
  remainingMinor: minor,
};

const receivable = z
  .object({
    ...amounts,
    id,
    policyId: id,
    customerId: id,
    customerName: id,
    policyNumber: id,
    branchName: id,
    startDate: date.optional(),
    endDate: date.optional(),
    policyVersion: version.optional(),
    review: z.enum(['PREMIUM', 'INACTIVE', 'BLOCKED', 'CREDIT']).nullish(),
    premiumMinor: minor.optional(),
    creditMinor: minor.optional(),
    plate: z.string().nullish(),
    dueDate: date.or(z.literal('')),
    method: z.enum(Object.keys(financeMethodLabels) as (keyof typeof financeMethodLabels)[]),
    status,
    version,
    createdAt: id,
    state: z.enum(['OPEN', 'PARTIAL', 'COLLECTED', 'OVERDUE', 'VOIDED']),
  })
  .refine(
    (row) =>
      (row.creditMinor ?? 0) === Math.max(0, row.collectedMinor - row.amountMinor) &&
      (row.status === 'VOIDED'
        ? row.state === 'VOIDED' && row.remainingMinor === 0
        : row.state !== 'VOIDED' &&
          row.remainingMinor === Math.max(0, row.amountMinor - row.collectedMinor)),
  );

const entry = z.object({
  actorName: z.string().nullish(),
  id,
  kind: z.enum(['PAYMENT', 'REVERSAL']),
  amountMinor: minor,
  receivedDate: date,
  method: z.enum(['CASH', 'BANK', 'CARD']),
  reversesId: id.nullable(),
  reasonCode: reason,
  createdAt: id,
  reversed: z.boolean().optional(),
});

const revision = z.object({
  actorName: id.optional(),
  version,
  amountMinor: minor,
  dueDate: date.or(z.literal('')),
  status,
  reasonCode: reason,
  createdAt: id,
});

const summary = {
  canManage: z.boolean(),
  canCorrect: z.boolean().optional(),
  today: date,
};

const party = {
  customerName: id,
  customerId: id,
  policyNumber: id,
  branchName: id,
  plate: z.string().nullish(),
  currency: amounts.currency,
};
const policyMatch = z.object({
  ...party,
  policyId: id,
  premiumMinor: minor,
  startDate: date,
  endDate: date.optional(),
});
export const financePageSchema = z.object({
  matches: z
    .object({
      policies: z.array(
        policyMatch
          .extend({
            receivableId: id.nullable(),
            state: z.enum(['NEW', 'PAID', 'REVIEW']),
          })
          .refine((p) => (p.state === 'NEW') === (p.receivableId === null)),
      ),
      customers: z.array(z.object({ customerId: id, customerName: id })),
      more: z.boolean(),
    })
    .optional(),
  hasPending: z.boolean().optional(),
  ...summary,
  items: z.array(receivable),
  nextCursor: id.nullable(),
  totals: z.array(
    z
      .object({
        ...amounts,
        overdueMinor: minor.optional(),
        todayMinor: minor.optional(),
        undatedMinor: minor.optional(),
      })
      .refine((total) => total.remainingMinor === total.amountMinor - total.collectedMinor),
  ),
}) satisfies z.ZodType<FinancePage>;

const detail = z.object({
  ...summary,
  receivable,
  entries: z.array(entry),
  revisions: z.array(revision),
  entriesNextCursor: id.nullish(),
  revisionsNextCursor: version.nullish(),
  verifiedEntry: entry.nullish(),
  verifiedRevision: revision.nullish(),
}) satisfies z.ZodType<FinanceDetail>;

export const activityRead = z.object({
  items: z.array(entry.extend({ ...party, receivableId: id, originalDate: date.nullable() })),
  more: z.boolean(),
  totals: z.array(
    z.object({
      method: entry.shape.method,
      currency: amounts.currency,
      paid: minor,
      reversed: minor,
    }),
  ),
});
export const pendingRead = z.object({
  items: z.array(policyMatch),
  more: z.boolean(),
});
export function financeDetailFor(receivableId: string) {
  return detail.refine((value) => value.receivable.id === receivableId);
}
