import { z } from 'zod';
import type { Decision } from './evidence';

const timestamp = z.number().int().nonnegative();
const storedObservation = z
  .object({
    status: z.enum(['HEALTHY', 'BACKUP_STALE', 'QUERY_OR_PROVIDER_FAILURE']),
    checkedAt: timestamp,
    reason: z.string().regex(/^[A-Z0-9_]{1,64}$/),
    exportAt: timestamp.optional(),
    completeAt: timestamp.optional(),
  })
  .superRefine((value, context) => {
    const { status, checkedAt, exportAt, completeAt } = value;
    if (
      (status === 'HEALTHY' && (exportAt === undefined || completeAt === undefined)) ||
      (exportAt !== undefined &&
        (completeAt === undefined || exportAt > completeAt || completeAt > checkedAt)) ||
      (completeAt !== undefined && exportAt === undefined)
    )
      context.addIssue({ code: 'custom', message: 'INVALID_OBSERVATION_TIMESTAMPS' });
  });

export interface BackupStatusBinding {
  latest(): Promise<unknown>;
}

/** Only the private service can provide evidence, and the caller validates its reply. */
export async function readPublishedBackupObservation(
  service: BackupStatusBinding | undefined,
): Promise<Decision | null> {
  if (!service) return null;
  return storedObservation.parse(await service.latest());
}
