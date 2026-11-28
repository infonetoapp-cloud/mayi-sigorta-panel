import { z } from 'zod';

const common = {
  id: z.string().min(1),
  occurredAt: z.iso.datetime(),
};
const money = {
  amountMinor: z.number().int(),
  currency: z.string().regex(/^[A-Z]{3}$/),
};
const policy = { policyId: z.string().min(1), policyNumber: z.string().min(1) };
const planSource = z.object({
  renewalId: z.string().min(1),
  taskId: z.string().min(1),
  taskVersion: z.number().int().positive(),
  renewalVersion: z.number().int().positive(),
  dueAt: z.iso.datetime(),
});
const followup = z.object({
  dueAt: z.iso.datetime(),
  taskId: z.string().min(1).nullable(),
  status: z.enum(['OPEN', 'COMPLETED', 'CANCELLED']),
  cancelledTaskId: z.string().min(1).nullable().optional(),
  edit: planSource.nullable().optional(),
  restore: planSource.nullable().optional(),
});
export const customerHistoryEntry = z.discriminatedUnion('kind', [
  z.object({
    ...common,
    kind: z.literal('NOTE'),
    content: z.string(),
    label: z.string().nullable(),
  }),
  z.object({
    ...common,
    kind: z.literal('INTERACTION'),
    outcome: z.enum(['CONTACT_CONFIRMED', 'ATTEMPT_NO_RESPONSE', 'WHATSAPP_OPENED', 'NOTE']),
    contactName: z.string().min(1).nullable(),
    content: z.string().nullable(),
    followup: followup
      .extend({
        planned: followup.nullable().optional(),
        planFrom: planSource.nullable().optional(),
      })
      .nullable()
      .default(null),
  }),
  z.object({
    ...common,
    ...money,
    kind: z.literal('PRICE'),
    label: z.string(),
    caseId: z.string().min(1),
  }),
  z.object({
    ...common,
    ...money,
    kind: z.literal('QUOTE'),
    label: z.string(),
    renewalId: z.string().min(1),
  }),
  z.object({
    ...common,
    ...policy,
    ...money,
    kind: z.literal('POLICY'),
    label: z.string(),
    status: z.enum(['ACTIVE', 'CANCELLED', 'VOIDED']),
    archived: z.boolean(),
  }),
  z.object({
    ...common,
    ...policy,
    kind: z.literal('AMENDMENT'),
    label: z.string(),
    content: z.string(),
    effectiveDate: z.iso.date(),
    amountMinor: money.amountMinor.nullable(),
    currency: money.currency.nullable(),
  }),
]);
export const customerHistoryPage = z.object({
  items: z.array(customerHistoryEntry).max(20),
  nextCursor: z.string().max(1200).nullable(),
});
export type CustomerHistoryEntry = z.infer<typeof customerHistoryEntry>;
export type CustomerHistoryPlanSource = z.infer<typeof planSource>;
