import {
  salesPriceResultSchema,
  salesPriceRevisionSchema,
  type SalesPriceCommandResult,
} from '../../../shared/sales-prices';
import type { ApiResponse } from '../../../shared/types';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { readCustomerResource } from '../customers/customer-resource';
import { SalesWriteError } from './sales-write';

export type PriceAttempt = {
  body: string;
  key: string;
  priceId: string | null;
  result?: SalesPriceCommandResult;
};

export async function verifyPriceCommand(
  caseId: string,
  a: PriceAttempt,
  onAccepted: (accepted: PriceAttempt) => void,
) {
  const base = `/api/sales-cases/${encodeURIComponent(caseId)}`;
  let accepted = a;
  if (!a.result) {
    const csrf = await getCsrfToken();
    const response = await fetch(
      a.priceId ? `${base}/prices/${encodeURIComponent(a.priceId)}/revisions` : `${base}/prices`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-csrf-token': csrf,
          'idempotency-key': a.key,
        },
        body: a.body,
      },
    );
    const json = (await response.json()) as ApiResponse<unknown>;
    if (!response.ok || !json.success) {
      if (response.status === 401) {
        invalidateCsrfToken();
        document.dispatchEvent(new Event('mayi-session-ended'));
      }
      if (response.status === 403) invalidateCsrfToken();
      const code = !json.success ? json.error.code : 'UNKNOWN';
      throw new SalesWriteError(
        response.status,
        code,
        !json.success ? json.error.message : 'Teklif tutarı doğrulanamadı.',
      );
    }
    const result = salesPriceResultSchema.parse(json.data),
      command = JSON.parse(a.body) as {
        expectedCaseVersion: number;
        expectedPriceVersion?: number;
      };
    if (
      result.caseId !== caseId ||
      result.caseVersion !== command.expectedCaseVersion + 1 ||
      result.priceVersion !== (command.expectedPriceVersion ?? 0) + 1 ||
      result.revisionNumber !== result.priceVersion ||
      (a.priceId && result.priceId !== a.priceId)
    )
      throw Error('Kayıt sonucu seçilen fiyatla eşleşmedi.');
    accepted = { ...a, result };
    onAccepted(accepted);
  }
  const result = accepted.result!;
  const proof = salesPriceResultSchema.parse(
    await readCustomerResource(
      `${base}/price-operations/${encodeURIComponent(result.operationId)}`,
    ),
  );
  if (JSON.stringify(proof) !== JSON.stringify(result))
    throw Error('Kayıtlı fiyat işlemi doğrulanamadı.');
  const revision = salesPriceRevisionSchema.parse(
    await readCustomerResource(
      `${base}/prices/${encodeURIComponent(result.priceId)}/revisions/${encodeURIComponent(result.revisionId)}`,
    ),
  );
  const command = JSON.parse(a.body) as {
    amountMinor: number;
    currency: string;
    termsNote: string | null;
    offeredPeriod: unknown;
    insurerId?: string;
  };
  if (
    revision.priceId !== result.priceId ||
    revision.revisionId !== result.revisionId ||
    revision.priceVersion !== result.priceVersion ||
    revision.revisionNumber !== result.revisionNumber ||
    revision.amountMinor !== command.amountMinor ||
    revision.currency !== command.currency ||
    revision.termsNote !== command.termsNote ||
    JSON.stringify(revision.offeredPeriod) !== JSON.stringify(command.offeredPeriod) ||
    (command.insurerId && revision.insurerId !== command.insurerId)
  )
    throw Error('Kaydedilen fiyat bilgileri eşleşmedi.');
  return revision;
}
