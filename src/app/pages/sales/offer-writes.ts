import {
  salesPriceCreateSchema,
  salesPricePageSchema,
  salesPriceReviseSchema,
  type SalesPriceRow,
} from '../../../shared/sales-prices';
import {
  salesPriceEventCommandSchema,
  salesPriceEventContextSchema,
  salesPriceEventResultSchema,
  type SalesPriceEventCode,
} from '../../../shared/sales-price-events';
import type { ApiResponse } from '../../../shared/types';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { CustomerReadError, readCustomerResource } from '../customers/customer-resource';
import type { PriceAttempt } from './sales-price-write';
import { SalesWriteError } from './sales-write';

const caseBase = (caseId: string) => `/api/sales-cases/${encodeURIComponent(caseId)}`;

/** Every recorded offer of a renewal case (all pages; a renewal has a handful). */
export async function readOfferRows(caseId: string, signal?: AbortSignal) {
  const base = `${caseBase(caseId)}/prices?limit=50`;
  const items: SalesPriceRow[] = [];
  let canManage = true,
    cursor: string | null = null;
  do {
    const page: ReturnType<typeof salesPricePageSchema.parse> = await readCustomerResource(
      cursor ? base + '&cursor=' + encodeURIComponent(cursor) : base,
      signal,
      salesPricePageSchema,
    );
    canManage &&= page.canManage;
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor && items.length < 500);
  return { canManage, items };
}

/** The write for one company's amount: revises its current price, or creates the first one. */
export async function planCompanyPrice(
  work: { id: string; version: number },
  insurerId: string,
  amountMinor: number,
): Promise<{ caseId: string; command: PriceAttempt }> {
  const { canManage, items } = await readOfferRows(work.id);
  if (!canManage) throw new SalesWriteError(400, 'READ_ONLY', 'Teklif burada düzenlenemiyor.');
  const previous = items.find(
    (item) => item.source === 'PRICE_REVISION' && item.insurerId === insurerId,
  );
  if (previous?.source === 'PRICE_REVISION' && previous.currency !== 'TRY')
    throw new SalesWriteError(
      400,
      'CURRENCY_MISMATCH',
      `Bu teklif ${previous.currency} cinsinden kayıtlı. Tutarı ayrıntılı kayıttan güncelleyin.`,
    );
  const prior = previous?.source === 'PRICE_REVISION' ? previous : undefined;
  const common = {
    expectedCaseVersion: work.version,
    amountMinor,
    currency: 'TRY',
    termsNote: prior?.termsNote ?? null,
    offeredPeriod: prior?.offeredPeriod ?? null,
  };
  const body = prior
    ? salesPriceReviseSchema.parse({ ...common, expectedPriceVersion: prior.priceVersion })
    : salesPriceCreateSchema.parse({ ...common, insurerId });
  return {
    caseId: work.id,
    command: {
      body: JSON.stringify(body),
      key: crypto.randomUUID(),
      priceId: prior?.priceId ?? null,
    },
  };
}

async function postEvent(caseId: string, body: string, key: string) {
  const csrf = await getCsrfToken();
  const response = await fetch(`${caseBase(caseId)}/price-events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': csrf, 'idempotency-key': key },
    body,
  });
  const json = (await response.json()) as ApiResponse<unknown>;
  if (!response.ok || !json.success) {
    if (response.status === 401) {
      invalidateCsrfToken();
      document.dispatchEvent(new Event('mayi-session-ended'));
    }
    if (response.status === 403) invalidateCsrfToken();
    throw new SalesWriteError(
      response.status,
      !json.success ? json.error.code : 'UNKNOWN',
      !json.success ? json.error.message : 'Kayıt doğrulanamadı.',
    );
  }
  const result = salesPriceEventResultSchema.parse(json.data);
  const proof = salesPriceEventResultSchema.parse(
    await readCustomerResource(
      `${caseBase(caseId)}/price-event-operations/${encodeURIComponent(result.operationId)}`,
    ),
  );
  if (JSON.stringify(proof) !== JSON.stringify(result))
    throw Error('Kayıtlı müşteri seçimi doğrulanamadı.');
  return result;
}

/**
 * "Müşteri bunu seçti" in one step: records "iletildi" first when it is missing, then the choice.
 * Each step re-reads the allowed next step, so retrying after a lost answer never writes twice.
 */
export async function recordCustomerChoice(
  caseId: string,
  revisionId: string,
  goal: 'CHOSEN' | 'REVOKED',
) {
  const target: SalesPriceEventCode =
    goal === 'CHOSEN' ? 'CUSTOMER_ACCEPTED' : 'ACCEPTANCE_REVOKED';
  // Slightly in the past so a client clock a few seconds ahead of the server is not rejected.
  const occurredAt = new Date(Date.now() - 30_000).toISOString();
  for (let step = 0; step < 3; step++) {
    let context;
    try {
      context = salesPriceEventContextSchema.parse(
        await readCustomerResource(
          `${caseBase(caseId)}/price-event-context/${encodeURIComponent(revisionId)}`,
        ),
      );
    } catch (cause) {
      if (cause instanceof CustomerReadError && [403, 404].includes(cause.status))
        throw Error('Müşteri seçimini kaydetmek için bu yenilemenin açık takibi gerekiyor.', {
          cause,
        });
      if (cause instanceof CustomerReadError && cause.status === 409)
        throw Error('Bu tutar az önce güncellendi. Tabloyu yenileyip tekrar seçin.', { cause });
      throw cause;
    }
    if (context.revisionId !== revisionId) throw Error('Seçilen tutar doğrulanamadı.');
    const allowed = context.allowedEvents;
    const event: SalesPriceEventCode | undefined = allowed.includes(target)
      ? target
      : goal === 'CHOSEN' && allowed.includes('SHARED')
        ? 'SHARED'
        : undefined;
    if (!event) {
      // Already in the wanted state (for example after a retry): nothing left to write.
      if (goal === 'CHOSEN' && allowed.includes('ACCEPTANCE_REVOKED')) return;
      if (goal === 'REVOKED' && allowed.includes('CUSTOMER_ACCEPTED')) return;
      throw Error('Bu işlem için yetkiniz yok.');
    }
    const command = salesPriceEventCommandSchema.parse({
      expectedCaseVersion: context.caseVersion,
      revisionId,
      event,
      occurredAt,
      expectedTaskId: context.taskId,
      expectedTaskVersion: context.taskVersion,
    });
    await postEvent(caseId, JSON.stringify(command), crypto.randomUUID());
    if (event === target) return;
  }
  throw Error('Müşteri seçimi tamamlanamadı. Tabloyu yenileyip tekrar deneyin.');
}
