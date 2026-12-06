export const policyPaymentOptions = [
  { code: 'CRM_VIRTUAL_POS', name: 'Sanal POS', installments: true },
  { code: 'CRM_MAIL_ORDER', name: 'Mail Order', installments: true },
  { code: 'CRM_CASH_TRANSFER', name: 'Havale / Nakit', installments: false },
  { code: 'CRM_OPEN_TERM', name: 'Açık vade', installments: false },
] as const;

export function policyInstallmentRange(code: string | undefined, max: number) {
  const standard = policyPaymentOptions.find((option) => option.code === code);
  return standard ? { min: 1, max: 9 } : { min: 2, max: Math.min(36, max) };
}

export function installmentSupported(
  code: string | undefined,
  supportsInstallments: boolean,
  maxInstallments: number,
  count: number | null,
) {
  const standard = policyPaymentOptions.find((option) => option.code === code);
  if (!(standard?.installments ?? supportsInstallments)) return count === null;
  const range = policyInstallmentRange(code, maxInstallments);
  return count !== null && Number.isInteger(count) && count >= range.min && count <= range.max;
}
