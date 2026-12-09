// Faz 6 / B2 — kaynak dosya okuma, sütun eşleme ve satır doğrulama.
// Excel model değildir: adaptör kaynak biçimini kanonik satıra çevirir. Ham satır DB'ye yazılmaz.
import { createHash } from 'node:crypto';
import { z } from 'zod';
// @ts-expect-error Node yerel TS çalıştırması açık uzantı ister.
import { parseMoneyInput } from '../../src/app/lib/monetary.ts';
// @ts-expect-error Node yerel TS çalıştırması açık uzantı ister.
import { normalizePolicyNumber } from '../../src/server/policies/validation.ts';

export const PARSER_VERSION = 'import-csv-1';

export const CANONICAL_FIELDS = [
  'customerType',
  'customerName',
  'firstName',
  'lastName',
  'companyTitle',
  'customerExternalNo',
  'phone',
  'email',
  'insurer',
  'branch',
  'product',
  'paymentMethod',
  'policyNumber',
  'startDate',
  'endDate',
  'grossPremium',
  'currency',
  'assigneeEmail',
  'policyStatus',
] as const;
export type CanonicalField = (typeof CANONICAL_FIELDS)[number];

const headerList = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);

export const mappingSchema = z
  .object({
    mappingVersion: z.string().min(1).max(64),
    sourceNamespace: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]{1,62}$/u, 'sourceNamespace küçük harf, rakam, nokta, tire'),
    delimiter: z.enum([',', ';', '\t']).optional(),
    columns: z.partialRecord(z.enum(CANONICAL_FIELDS), headerList),
    defaults: z
      .object({
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/u)
          .optional(),
        paymentMethod: z.string().min(1).optional(),
        product: z.string().min(1).optional(),
        branch: z.string().min(1).optional(),
        assigneeEmail: z.string().email(),
      })
      .strict(),
  })
  .strict();
export type ImportMapping = z.infer<typeof mappingSchema>;

/** RFC 4180 CSV; UTF-8 BOM, CRLF, tırnaklı alan ve gömülü satır sonu desteklenir. */
export function parseCsv(text: string, delimiter?: string): string[][] {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const firstLine = source.slice(0, source.search(/\r?\n|$/u));
  const sep =
    delimiter ??
    ([';', '\t', ','] as const)
      .map((d) => [d, firstLine.split(d).length] as const)
      .sort((a, b) => b[1] - a[1])[0]![0];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === '') quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (quoted) throw new ImportSourceError('CSV_UNTERMINATED_QUOTE');
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

export class ImportSourceError extends Error {}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Türkçe büyük/küçük harf ve aksan farkını katlar; yalnız eşleme anahtarı içindir. */
export function fold(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[İIı]/gu, 'i')
    .toLocaleLowerCase('tr-TR')
    .replace(/[çğöşü]/gu, (c) => ({ ç: 'c', ğ: 'g', ö: 'o', ş: 's', ü: 'u' })[c] ?? c)
    .replace(/\s+/gu, ' ')
    .trim();
}

export interface SourceRow {
  readonly rowNo: number;
  readonly rowSha256: string;
  readonly values: Partial<Record<CanonicalField, string>>;
}

export function mapRows(
  rows: string[][],
  mapping: ImportMapping,
): { rows: SourceRow[]; missing: string[] } {
  const [header = [], ...data] = rows;
  const index = new Map(header.map((h, i) => [fold(h), i]));
  const columnIndex: Partial<Record<CanonicalField, number>> = {};
  const missing: string[] = [];
  for (const [field, names] of Object.entries(mapping.columns) as [
    CanonicalField,
    string | string[],
  ][]) {
    const found = (Array.isArray(names) ? names : [names])
      .map((n) => index.get(fold(n)))
      .find((i) => i !== undefined);
    if (found === undefined) missing.push(field);
    else columnIndex[field] = found;
  }
  return {
    missing,
    rows: data.map((cells, i) => {
      const values: Partial<Record<CanonicalField, string>> = {};
      for (const [field, at] of Object.entries(columnIndex) as [CanonicalField, number][]) {
        const v = (cells[at] ?? '').trim();
        if (v) values[field] = v;
      }
      return {
        rowNo: i + 1,
        rowSha256: sha256Hex(JSON.stringify(cells.map((c) => c.trim()))),
        values,
      };
    }),
  };
}

export type ReasonCode = string;

export interface NormalizedRow {
  readonly rowNo: number;
  readonly rowSha256: string;
  readonly customer: {
    readonly type: 'INDIVIDUAL' | 'COMPANY';
    readonly displayName: string;
    readonly firstName: string | null;
    readonly lastName: string | null;
    readonly companyTitle: string | null;
    readonly externalNo: string | null;
    readonly phone: string | null;
    readonly email: string | null;
  };
  readonly policy: {
    readonly insurer: string;
    readonly branch: string | null;
    readonly product: string | null;
    readonly paymentMethod: string | null;
    readonly policyNumber: string;
    readonly normalizedPolicyNumber: string;
    readonly startDate: string | null;
    readonly endDate: string;
    readonly grossPremiumMinor: number;
    readonly currency: string | null;
  };
  readonly assigneeEmail: string | null;
  /** Kayıt oluşturmayı engellemeyen bilgi notları (ör. geçersiz e-posta atlandı). */
  readonly notices: ReasonCode[];
}

export type NormalizeResult =
  | { readonly ok: true; readonly row: NormalizedRow }
  | {
      readonly ok: false;
      readonly rowNo: number;
      readonly rowSha256: string;
      readonly decision: 'REJECT' | 'REVIEW';
      readonly reasons: ReasonCode[];
    };

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/u;
const TR = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/u;

export function parseDate(value: string | undefined): string | null | 'INVALID' {
  if (!value) return null;
  const v = value.trim().replace(/\s+\d{1,2}:\d{2}(:\d{2})?$/u, '');
  let y: number, m: number, d: number;
  const iso = ISO.exec(v);
  const tr = TR.exec(v);
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (tr) [d, m, y] = [Number(tr[1]), Number(tr[2]), Number(tr[3])];
  else return 'INVALID';
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d)
    return 'INVALID';
  if (y < 1990 || y > 2100) return 'INVALID';
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function customerType(value: string | undefined, hasCompany: boolean) {
  if (!value) return hasCompany ? 'COMPANY' : 'INDIVIDUAL';
  const f = fold(value);
  if (['kurumsal', 'tuzel', 'tuzel kisi', 'sirket', 'company'].includes(f)) return 'COMPANY';
  if (['bireysel', 'sahis', 'gercek', 'gercek kisi', 'individual'].includes(f)) return 'INDIVIDUAL';
  return 'UNKNOWN';
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

export function normalizeRow(source: SourceRow, mapping: ImportMapping): NormalizeResult {
  const v = source.values;
  const review: ReasonCode[] = [];
  const reject: ReasonCode[] = [];
  const notices: ReasonCode[] = [];

  const companyTitle = v.companyTitle ?? null;
  const type = customerType(v.customerType, !!companyTitle);
  if (type === 'UNKNOWN') review.push('CUSTOMER_TYPE_UNKNOWN');
  const firstName = type === 'INDIVIDUAL' ? (v.firstName ?? null) : null;
  const lastName = type === 'INDIVIDUAL' ? (v.lastName ?? null) : null;
  const displayName = (
    v.customerName ??
    (type === 'COMPANY' ? companyTitle : [firstName, lastName].filter(Boolean).join(' ')) ??
    ''
  )
    .replace(/\s+/gu, ' ')
    .trim();
  if (!displayName) reject.push('CUSTOMER_NAME_MISSING');
  if (displayName.length > 200) reject.push('CUSTOMER_NAME_TOO_LONG');

  let email: string | null = v.email ?? null;
  if (email && !EMAIL.test(email)) {
    notices.push('EMAIL_INVALID_DROPPED');
    email = null;
  }
  let phone: string | null = v.phone ? v.phone.replace(/[^\d+]/gu, '') : null;
  if (phone !== null && phone.replace(/\D/gu, '').length < 7) {
    notices.push('PHONE_INVALID_DROPPED');
    phone = null;
  }

  if (!v.insurer) reject.push('INSURER_MISSING');
  let normalizedPolicyNumber = '';
  if (!v.policyNumber) review.push('POLICY_NUMBER_MISSING');
  else
    try {
      normalizedPolicyNumber = normalizePolicyNumber(v.policyNumber);
    } catch {
      reject.push('POLICY_NUMBER_INVALID');
    }

  const startDate = parseDate(v.startDate);
  const endDate = parseDate(v.endDate);
  if (startDate === 'INVALID') reject.push('START_DATE_INVALID');
  // Başlangıç bilinmiyorsa bitişten bir yıl çıkarılmaz; satır incelemede bekler.
  else if (startDate === null) review.push('START_DATE_MISSING');
  if (endDate === 'INVALID') reject.push('END_DATE_INVALID');
  else if (endDate === null) review.push('END_DATE_MISSING');
  if (
    typeof startDate === 'string' &&
    startDate !== 'INVALID' &&
    typeof endDate === 'string' &&
    endDate !== 'INVALID' &&
    startDate > endDate
  )
    reject.push('PERIOD_REVERSED');

  let grossPremiumMinor = 0;
  if (!v.grossPremium) review.push('PREMIUM_MISSING');
  else {
    const money = parseMoneyInput(v.grossPremium);
    if (!money) {
      // "12.500" gibi binlik mi kuruş mu belirsiz yazımlar tahmin edilmez.
      review.push(
        /^\d{1,3}(\.\d{3})+$/u.test(v.grossPremium) ? 'PREMIUM_AMBIGUOUS' : 'PREMIUM_INVALID',
      );
    } else grossPremiumMinor = Number(money.minor);
  }

  const currency = (v.currency ?? mapping.defaults.currency ?? '').toUpperCase() || null;
  if (currency === null) review.push('CURRENCY_UNCONFIRMED');
  else if (!/^[A-Z]{3}$/u.test(currency)) reject.push('CURRENCY_INVALID');

  if (v.policyStatus) {
    const s = fold(v.policyStatus);
    if (!['aktif', 'yururlukte', 'active', 'gecerli'].includes(s))
      review.push('POLICY_STATUS_NOT_ACTIVE');
  }

  if (reject.length || review.length)
    return {
      ok: false,
      rowNo: source.rowNo,
      rowSha256: source.rowSha256,
      decision: reject.length ? 'REJECT' : 'REVIEW',
      reasons: [...reject, ...review],
    };

  return {
    ok: true,
    row: {
      rowNo: source.rowNo,
      rowSha256: source.rowSha256,
      customer: {
        type: type as 'INDIVIDUAL' | 'COMPANY',
        displayName,
        firstName,
        lastName,
        companyTitle: type === 'COMPANY' ? (companyTitle ?? displayName) : null,
        externalNo: v.customerExternalNo ?? null,
        phone,
        email,
      },
      policy: {
        insurer: v.insurer!,
        branch: v.branch ?? mapping.defaults.branch ?? null,
        product: v.product ?? mapping.defaults.product ?? null,
        paymentMethod: v.paymentMethod ?? mapping.defaults.paymentMethod ?? null,
        policyNumber: v.policyNumber!.trim(),
        normalizedPolicyNumber,
        startDate: startDate as string,
        endDate: endDate as string,
        grossPremiumMinor,
        currency,
      },
      assigneeEmail: v.assigneeEmail?.toLowerCase() ?? null,
      notices,
    },
  };
}
