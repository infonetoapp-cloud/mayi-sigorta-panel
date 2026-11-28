import React, { useEffect, useRef, useState } from 'react';
import type { ApiResponse, CustomerDetailDto } from '../../shared/types';
import { getCsrfToken, invalidateCsrfToken, parseAppError, type AppErrorInfo } from '../App';
import { CustomerEditDialog } from './CustomerEditDialog';
import { Button } from './ui/button';
import { RecordStatus } from './ui/record-status';

interface CustomerArchiveSectionProps {
  readonly customer: CustomerDetailDto;
  readonly onCustomerReload: () => Promise<void>;
}

interface ArchiveAttempt {
  readonly body: string;
  readonly idempotencyKey: string;
}

export const CustomerArchiveSection: React.FC<CustomerArchiveSectionProps> = ({
  customer,
  onCustomerReload,
}) => {
  const [open, setOpen] = useState(false);
  const [reasonCode, setReasonCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<AppErrorInfo | null>(null);
  const [retryAttempt, setRetryAttempt] = useState<ArchiveAttempt | null>(null);
  const archivedStatus = useRef<HTMLParagraphElement>(null);
  const focusArchivedStatus = useRef(false);

  useEffect(() => {
    setOpen(false);
    setReasonCode('');
    setError(null);
    setRetryAttempt(null);
  }, [customer.id, customer.version]);

  useEffect(() => {
    if (customer.archivedAt && focusArchivedStatus.current) {
      archivedStatus.current?.focus({ preventScroll: true });
      focusArchivedStatus.current = false;
    }
  }, [customer.archivedAt]);

  const execute = async (attempt: ArchiveAttempt) => {
    setSubmitting(true);
    setError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(`/api/customers/${customer.id}/archive`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': attempt.idempotencyKey,
          'X-CSRF-Token': csrfToken,
        },
        body: attempt.body,
      });
      let json: ApiResponse<CustomerDetailDto> | null = null;
      try {
        json = (await res.json()) as ApiResponse<CustomerDetailDto>;
      } catch {
        // Access/login HTML and malformed responses are rendered as canonical errors below.
      }
      if (!res.ok || !json?.success) {
        const serverError = json && !json.success ? json.error : null;
        if (res.status === 403) invalidateCsrfToken();
        if (serverError?.code === 'OPEN_DEPENDENCIES') {
          setError({
            message:
              'Müşteri arşivlenemiyor. Önce açık poliçe ve işleri sonuçlandırın veya ilgili kayıtları arşivleyin.',
            isRetryable: false,
            category: 'CONFLICT',
          });
          setRetryAttempt(null);
          return;
        }
        const safeError = parseAppError(res.status, serverError);
        setError(safeError);
        setRetryAttempt(safeError.isRetryable ? attempt : null);
        return;
      }
      setRetryAttempt(null);
      setOpen(false);
      setReasonCode('');
      focusArchivedStatus.current = true;
      await onCustomerReload();
    } catch (cause) {
      setError(parseAppError(undefined, undefined, cause));
      setRetryAttempt(attempt);
    } finally {
      setSubmitting(false);
    }
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const normalizedReason = reasonCode.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(normalizedReason)) {
      setError({
        message: 'Lütfen arşivleme nedenini seçin.',
        isRetryable: false,
        category: 'VALIDATION',
      });
      return;
    }
    void execute({
      body: JSON.stringify({ expectedVersion: customer.version, reasonCode: normalizedReason }),
      idempotencyKey: crypto.randomUUID(),
    });
  };

  function cancel() {
    setOpen(false);
    setReasonCode('');
    setError(null);
    setRetryAttempt(null);
  }
  if (customer.archivedAt)
    return (
      <p className="customer-archive-status" ref={archivedStatus} tabIndex={-1}>
        <RecordStatus>Arşivlenmiş</RecordStatus>
        <span>Bu müşteri arşivlenmiş. Geçmiş kayıtları korunur.</span>
      </p>
    );

  return (
    <>
      <p className="customer-archive-status">
        <RecordStatus tone="success">Aktif</RecordStatus>
      </p>
      <Button variant="danger" onClick={() => setOpen(true)}>
        Müşteriyi arşivle
      </Button>
      {open && (
        <CustomerEditDialog title="Müşteriyi arşivle" compact>
          <form onSubmit={submit} className="customer-edit-dialog-form customer-management-form">
            <p>
              Geçmiş kayıtlar korunur. Arşivlemeden önce açık poliçeleri ve işleri sonuçlandırın.
            </p>
            <label>
              Arşiv nedeni
              <select
                value={reasonCode}
                onChange={(event) => setReasonCode(event.target.value)}
                disabled={submitting || !!retryAttempt}
              >
                <option value="">Neden seçin</option>
                <option value="PORTFOLIO_CLOSED">Müşteriyle çalışma sona erdi</option>
                <option value="DUPLICATE">Mükerrer müşteri kaydı</option>
                <option value="DATA_CLEANUP">Hatalı veya deneme kaydı</option>
                <option value="OTHER">Diğer</option>
              </select>
            </label>
            {error && <p role="alert">{error.message}</p>}
            <div className="customer-edit-actions">
              {error?.isRetryable && retryAttempt ? (
                <Button disabled={submitting} onClick={() => void execute(retryAttempt)}>
                  Tekrar dene
                </Button>
              ) : (
                <Button type="submit" variant="danger" disabled={submitting || !reasonCode}>
                  {submitting ? 'Arşivleniyor…' : 'Arşivlemeyi onayla'}
                </Button>
              )}
              <Button variant="outline" disabled={submitting || !!retryAttempt} onClick={cancel}>
                Vazgeç
              </Button>
            </div>
          </form>
        </CustomerEditDialog>
      )}
    </>
  );
};
