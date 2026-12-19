import type { ApiResponse } from '../../../shared/types';
import { salesResultSchema, type SalesCommandResult } from '../../../shared/sales';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { readCustomerResource } from '../customers/customer-resource';

export type SalesAttempt = { url: string; body: string; key: string; result?: SalesCommandResult };

export class SalesWriteError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }

  get definitive() {
    return (
      [400, 413, 415].includes(this.status) ||
      (this.status === 409 && this.code !== 'IDEMPOTENCY_CONFLICT')
    );
  }
}

export async function verifySalesCommand(
  a: SalesAttempt,
  onAccepted: (accepted: SalesAttempt) => void,
): Promise<SalesCommandResult> {
  let accepted = a;
  if (!a.result) {
    const csrf = await getCsrfToken();
    const response = await fetch(a.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': csrf,
        'idempotency-key': a.key,
      },
      body: a.body,
    });
    const data = (await response.json()) as ApiResponse<unknown>;
    if (!response.ok || !data.success) {
      if (response.status === 401) {
        invalidateCsrfToken();
        document.dispatchEvent(new Event('mayi-session-ended'));
      }
      if (response.status === 403) invalidateCsrfToken();
      const failure = !data.success
        ? data.error
        : { code: 'UNKNOWN', message: 'Kayıt doğrulanamadı.' };
      throw new SalesWriteError(response.status, failure.code, failure.message);
    }
    accepted = { ...a, result: salesResultSchema.parse(data.data) };
    const command = JSON.parse(a.body) as {
      context?: string;
      sharedDate?: string;
      expectedPrimaryTaskId?: string;
      expectedPrimaryTaskVersion?: number;
      followup?: { dueAt: string };
      dueAt?: string;
      expectedCaseVersion?: number;
      expectedTaskVersion?: number;
      expectedTaskId?: string;
    };
    if (
      command.context === 'RENEWAL'
        ? accepted.result!.caseVersion !== 1 ||
          accepted.result!.taskId !== command.expectedPrimaryTaskId ||
          accepted.result!.taskVersion !== command.expectedPrimaryTaskVersion
        : command.sharedDate
          ? accepted.result!.caseVersion !== (command.expectedCaseVersion ?? 0) + 1 ||
            a.url !==
              '/api/sales-cases/' + encodeURIComponent(accepted.result!.caseId) + '/followup'
          : accepted.result!.dueAt !== (command.followup?.dueAt ?? command.dueAt) ||
            accepted.result!.caseVersion !== (command.expectedCaseVersion ?? 0) + 1 ||
            accepted.result!.taskVersion !== (command.expectedTaskVersion ?? 0) + 1 ||
            (command.expectedTaskId && accepted.result!.taskId !== command.expectedTaskId)
    )
      throw Error('İşlem yanıtı gönderilen takiple eşleşmedi.');
    onAccepted(accepted);
  }
  const r = accepted.result!;
  const proof = await readCustomerResource<SalesCommandResult>(
    `/api/sales-cases/${encodeURIComponent(r.caseId)}/operations/${encodeURIComponent(r.operationId)}`,
  );
  if (JSON.stringify(salesResultSchema.parse(proof)) !== JSON.stringify(salesResultSchema.parse(r)))
    throw Error('Kayıtlı işlem yanıtı eşleşmedi.');
  return r;
}
