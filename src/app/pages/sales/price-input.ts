import { z } from 'zod';
import { parseMoneyInput } from '../../lib/monetary';

export const priceInsurersSchema = z
  .array(
    z
      .object({
        id: z.string().min(1),
        name: z.string().min(1),
        code: z.string().optional(),
        isDefault: z.boolean().optional(),
        status: z.enum(['ACTIVE', 'INACTIVE']),
      })
      .passthrough(),
  )
  .max(1000);
/** Offer amounts use the same reading as every other money field (no guessing 12.500). */
export function priceMinor(value: string): number | null {
  const parsed = parseMoneyInput(value);
  return parsed ? Number(parsed.minor) : null;
}
