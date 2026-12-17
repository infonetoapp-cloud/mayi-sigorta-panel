import {
  installmentSupported,
  policyInstallmentRange,
  policyPaymentOptions,
} from '../../../shared/policy-payments';
import type { PolicyDetailDto } from '../../../shared/types';
import type { PolicyFormCatalogs } from './policy-read-schemas';
import { parseMoneyInput, moneyInputError } from '../../lib/monetary';
export type PolicyDraft = {
  insurerId: string;
  branchId: string;
  productId: string;
  paymentMethodId: string;
  policyNumber: string;
  startDate: string;
  endDate: string;
  grossPremium: string;
  currency: string;
  installmentCount: string;
  status: string;
};
export const blankPolicyDraft: PolicyDraft = {
  insurerId: '',
  branchId: '',
  productId: '',
  paymentMethodId: '',
  policyNumber: '',
  startDate: '',
  endDate: '',
  grossPremium: '',
  currency: 'TRY',
  installmentCount: '',
  status: 'ACTIVE',
};
export const NO_ACTIVE_POLICY_PRODUCT = 'Bu sigorta şirketinin bu branşta aktif ürünü yok.';

export function matchingPolicyProducts(
  catalogs: Pick<PolicyFormCatalogs, 'products'>,
  { insurerId, branchId }: Pick<PolicyDraft, 'insurerId' | 'branchId'>,
) {
  return catalogs.products.filter(
    (product) =>
      product.status === 'ACTIVE' &&
      product.insurerId === insurerId &&
      product.branchId === branchId,
  );
}

export function selectPolicyProduct(products: readonly { id: string }[], preferredId = '') {
  if (products.some((product) => product.id === preferredId)) return preferredId;
  return products.length === 1 ? (products[0]?.id ?? '') : '';
}

export function automaticPolicyProductHint(productName: string, branchName: string | undefined) {
  return productName === branchName
    ? 'Ürün otomatik seçildi.'
    : `Otomatik seçilen ürün: ${productName}`;
}

export function premiumMinor(value: string): bigint | null {
  return parseMoneyInput(value)?.minor ?? null;
}
export function premiumInput(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0) throw new Error('INVALID_PREMIUM');
  const value = BigInt(minor);
  return `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`;
}
export function policyDraft(policy: PolicyDetailDto): PolicyDraft {
  return {
    insurerId: policy.insurerId,
    branchId: policy.branchId,
    productId: policy.productId,
    paymentMethodId: policy.paymentMethodId,
    policyNumber: policy.policyNumber,
    startDate: policy.startDate,
    endDate: policy.endDate,
    grossPremium: premiumInput(policy.grossPremiumMinor),
    currency: policy.currency,
    installmentCount: policy.installmentCount?.toString() ?? '',
    status: policy.status,
  };
}
export function contractValues(
  draft: PolicyDraft,
): Record<keyof PolicyDraft, string | number | null> {
  return {
    ...draft,
    policyNumber: draft.policyNumber.trim(),
    grossPremium: parseMoneyInput(draft.grossPremium)?.canonical ?? draft.grossPremium.trim(),
    installmentCount: draft.installmentCount ? Number(draft.installmentCount) : null,
  };
}
export function policyChanges(
  draft: PolicyDraft,
  original: PolicyDetailDto,
): Record<string, string | number | null> {
  const before = contractValues(policyDraft(original)),
    after = contractValues(draft);
  const changes: Record<string, string | number | null> = {};
  for (const key of Object.keys(after) as Array<keyof PolicyDraft>)
    if (
      key === 'grossPremium'
        ? premiumMinor(String(after[key])) !== BigInt(original.grossPremiumMinor)
        : before[key] !== after[key]
    )
      changes[key] = after[key];
  return changes;
}
function dateOnly(value: string) {
  const date = new Date(value + 'T00:00:00Z');
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}
export function defaultPolicyEnd(startDate: string) {
  if (!dateOnly(startDate)) return '';
  const [year, month, day] = startDate.split('-').map(Number) as [number, number, number];
  if (year >= 9999) return '';
  const lastDay = new Date(Date.UTC(year + 1, month, 0)).getUTCDate();
  return `${String(year + 1).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}

type Payment = PolicyFormCatalogs['paymentMethods'][number];

export function policyPaymentChoices(rows: readonly Payment[], existingId?: string) {
  const active = rows.filter((row) => row.status === 'ACTIVE');
  const choices = policyPaymentOptions.flatMap((option) => {
    const match = active.find((row) => row.code === option.code);
    return match
      ? [
          {
            ...match,
            name: option.name,
            supportsInstallments: option.installments,
            maxInstallments: 9,
          },
        ]
      : [];
  });
  if (!rows.some((row) => policyPaymentOptions.some((option) => option.code === row.code)))
    return active;
  const existing = active.find((row) => row.id === existingId);
  return existing && !choices.some((row) => row.id === existing.id)
    ? [
        existing,
        ...choices.filter(
          (row) =>
            row.name.trim().toLocaleLowerCase('tr-TR') !==
            existing.name.trim().toLocaleLowerCase('tr-TR'),
        ),
      ]
    : choices;
}

const legacyPolicyPaymentCodes: Readonly<Record<string, string>> = {
  CARD: 'CRM_VIRTUAL_POS',
  VIRTUAL_POS_INSTALLMENTS: 'CRM_VIRTUAL_POS',
  VIRTUAL_POS_SINGLE: 'CRM_VIRTUAL_POS',
  MAILORDER: 'CRM_MAIL_ORDER',
  MAILORDER_INSTALLMENTS: 'CRM_MAIL_ORDER',
  CASH: 'CRM_CASH_TRANSFER',
  NAKIT: 'CRM_CASH_TRANSFER',
  TRANSFER: 'CRM_CASH_TRANSFER',
  OPEN_TERM: 'CRM_OPEN_TERM',
};

export function policyPaymentFromQuote(rows: readonly Payment[], id: string, count: number | null) {
  const choices = policyPaymentChoices(rows);
  const original = rows.find((row) => row.id === id);
  const selected =
    choices.find((row) => row.id === id) ??
    choices.find((row) => original?.code && row.code === legacyPolicyPaymentCodes[original.code]);
  if (!selected) return { paymentMethodId: '', installmentCount: '' };
  const requiredCount =
    selected.supportsInstallments && original && !original.supportsInstallments ? 1 : count;
  return {
    paymentMethodId: selected.id,
    installmentCount:
      requiredCount !== null &&
      installmentSupported(
        selected.code,
        selected.supportsInstallments,
        selected.maxInstallments,
        requiredCount,
      )
        ? String(requiredCount)
        : '',
  };
}

/** Helpful client validation only; server remains the business/permission authority. */
function formatInstallmentError(payment: Payment) {
  const { min, max } = policyInstallmentRange(payment.code, payment.maxInstallments);
  return `Taksit sayısı ${min}–${max} arasında olmalıdır.`;
}

export function validatePolicy(
  draft: PolicyDraft,
  catalogs: PolicyFormCatalogs,
  checkCatalogs: boolean,
): Partial<Record<keyof PolicyDraft, string>> {
  const errors: Partial<Record<keyof PolicyDraft, string>> = {};
  if (
    !draft.policyNumber.trim() ||
    draft.policyNumber.trim().length > 200 ||
    !/[\p{L}\p{N}]/u.test(draft.policyNumber)
  )
    errors.policyNumber = 'Poliçe numarası zorunludur (en fazla 200 karakter).';
  if (!dateOnly(draft.startDate)) errors.startDate = 'Geçerli bir başlangıç tarihi girin.';
  if (!dateOnly(draft.endDate)) errors.endDate = 'Geçerli bir bitiş tarihi girin.';
  if (!errors.startDate && !errors.endDate && draft.startDate > draft.endDate)
    errors.endDate = 'Bitiş tarihi başlangıçtan önce olamaz.';
  if (premiumMinor(draft.grossPremium.trim()) === null)
    errors.grossPremium = moneyInputError(draft.grossPremium);
  if (
    !/^[A-Z]{3}$/.test(draft.currency) ||
    !new Set(Intl.supportedValuesOf('currency')).has(draft.currency)
  )
    errors.currency = 'Listeden geçerli bir para birimi seçin.';
  if (!['ACTIVE', 'CANCELLED', 'VOIDED'].includes(draft.status))
    errors.status = 'Geçerli poliçe durumunu seçin.';
  if (checkCatalogs) {
    if (!catalogs.insurers.some((x) => x.id === draft.insurerId && x.status === 'ACTIVE'))
      errors.insurerId = 'Seçilebilir bir sigorta şirketi seçin.';
    if (!catalogs.branches.some((x) => x.id === draft.branchId && x.status === 'ACTIVE'))
      errors.branchId = 'Seçilebilir bir branş seçin.';
    if (
      !catalogs.products.some(
        (x) =>
          x.id === draft.productId &&
          x.insurerId === draft.insurerId &&
          x.branchId === draft.branchId &&
          x.status === 'ACTIVE',
      )
    )
      errors.productId = 'Seçilen sigortacı ve branşa bağlı aktif ürünü seçin.';
    const payment = catalogs.paymentMethods.find(
      (x) => x.id === draft.paymentMethodId && x.status === 'ACTIVE',
    );
    if (!payment) errors.paymentMethodId = 'Seçilebilir bir ödeme yöntemi seçin.';
    else if (
      payment.supportsInstallments &&
      (!/^\d+$/.test(draft.installmentCount) ||
        !installmentSupported(
          payment.code,
          true,
          payment.maxInstallments,
          Number(draft.installmentCount),
        ))
    )
      errors.installmentCount = formatInstallmentError(payment);
    else if (!payment.supportsInstallments && draft.installmentCount !== '')
      errors.installmentCount = 'Bu ödeme yöntemi taksit desteklemiyor.';
  }
  return errors;
}
