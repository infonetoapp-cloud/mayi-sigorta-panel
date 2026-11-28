import { z } from 'zod';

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
export function priceMinor(value: string): number | null {
  let amount = value.trim();
  if (amount.length > 24) return null;
  if (amount.includes(',')) {
    if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{1,2}$/.test(amount)) return null;
    amount = amount.replaceAll('.', '').replace(',', '.');
  } else if (/^\d{1,3}(?:\.\d{3})+$/.test(amount)) amount = amount.replaceAll('.', '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(amount)) return null;
  const [whole, decimal = ''] = amount.split('.');
  const minor = BigInt(whole!) * 100n + BigInt(decimal.padEnd(2, '0'));
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(minor) : null;
}
