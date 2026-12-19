import { vehicleIssues } from '../../../shared/vehicle-review';
import { z } from 'zod';
import { renewalStateLabels } from '../../../shared/renewal-browsing';
import type { RenewalStateCode } from '../../../shared/types';
import { renewalFollowupContextFor } from '../today-work/task-queue-read-schema';
import type { InteractionHistory } from '../today-work/interaction-model';

const text = z.string().min(1);
const version = z.number().int().positive();
const nullableText = z.string().nullable();
const item = z.object({
  id: text,
  state: z.enum(Object.keys(renewalStateLabels) as RenewalStateCode[]),
  version,
  closedAt: nullableText,
  customer: z.object({ id: text, displayName: text }),
  policy: z.object({
    id: text,
    number: text,
    vehicleLabel: text.optional(),
    vehicleIssue: z.enum(vehicleIssues).optional(),
    startDate: z.string(),
    endDate: z.string(),
    insurerName: text,
    branchName: text,
    grossPremiumMinor: z.number().int(),
    currency: text,
    status: z.enum(['ACTIVE', 'CANCELLED', 'VOIDED']),
  }),
  isOpen: z.boolean(),
  parentArchived: z.boolean(),
  renewalAvailableOn: z.iso.date().optional(),
  opportunity: z
    .strictObject({
      caseId: text,
      cycleDate: z.iso.date().nullable(),
      dateBasis: z.enum(['KNOWN_END_DATE', 'MANUAL']),
    })
    .optional(),
  nextFollowup: z
    .object({
      dueAt: z.iso.datetime(),
      caseId: text,
      cycleDate: z.iso.date().nullable().default(null),
      dateBasis: z.enum(['KNOWN_END_DATE', 'MANUAL']).default('MANUAL'),
    })
    .optional(),
  followupDueAt: z.iso.datetime().optional(),
  followupKnown: z.boolean().default(false),
});

export const renewalBrowsePageSchema = z.object({
  items: z.array(item),
  tracking: z
    .array(
      z.object({
        id: text,
        caseVersion: version.nullable().optional(),
        canResolve: z.union([z.literal(0), z.literal(1)]).optional(),
        canCorrectDate: z.union([z.literal(0), z.literal(1)]).optional(),
        customerId: text,
        customerName: text,
        branchName: text,
        branchId: text,
        cycleDate: nullableText,
        dateBasis: z.enum(['KNOWN_END_DATE', 'MANUAL']),
        trackingLabel: nullableText,
        plate: nullableText,
        insurerName: nullableText,
        policyNumber: nullableText,
        external: z.number(),
        origin: z.enum(['EXTERNAL', 'RENEWAL', 'LEGACY', 'REVIEW', 'CASE']),
        vehicleId: nullableText,
        manualDay: z.number(),
      }),
    )
    .optional(),
  nextCursor: text.nullable(),
});

export const renewalInboxSchema = renewalBrowsePageSchema.required({ tracking: true }).extend({
  previews: z
    .array(item.pick({ customer: true, policy: true, renewalAvailableOn: true }))
    .default([]),
});
const detail = item.extend({
  issuedPolicyId: text.optional(),
  phone: nullableText,
  email: nullableText,
  referenceName: nullableText,
  insurerCustomerNumber: nullableText,
  closure: z
    .object({ reason: nullableText, note: nullableText, closedByName: nullableText })
    .optional(),
  vehicle: z
    .object({
      vehicleId: text,
      vehicleVersion: version,
      details: z.object({
        plate: nullableText,
        brand: nullableText,
        model: nullableText,
        modelYear: z.number().int().nullable(),
        vin: nullableText,
        engineNumber: nullableText,
        registrationSerial: nullableText,
      }),
    })
    .nullable(),
});

export function renewalDetailFor(id: string) {
  return detail.refine(
    (record) =>
      record.id === id &&
      (!record.isOpen ||
        (!record.parentArchived &&
          record.policy.status === 'ACTIVE' &&
          !['WON', 'LOST', 'VOIDED'].includes(record.state))),
  );
}

const interactionHistory = z.object({
  interactions: z.array(
    z.object({
      id: text,
      outcome: nullableText.optional(),
      channel: nullableText.optional(),
      occurred_at: nullableText.optional(),
      note: nullableText.optional(),
      author_name: nullableText.optional(),
      company_contact_id: nullableText.optional(),
      company_contact_name: nullableText.optional(),
    }),
  ),
  lastContactAt: nullableText,
  lastAttemptAt: nullableText,
  customerType: z.enum(['INDIVIDUAL', 'COMPANY']),
  companyContacts: z.array(
    z.object({
      id: text,
      displayName: z.string(),
      role: nullableText,
      isPrimary: z.boolean().optional(),
    }),
  ),
}) satisfies z.ZodType<InteractionHistory>;

export function renewalConversationFor(id: string) {
  return z.object({
    renewal: renewalDetailFor(id),
    branches: z
      .object({
        available: z.boolean(),
        types: z.array(z.object({ label: z.string(), count: z.number().int().nonnegative() })),
      })
      .nullable(),
    followup: renewalFollowupContextFor(id),
    followupUnavailable: z.boolean(),
    history: interactionHistory.nullable(),
  });
}
