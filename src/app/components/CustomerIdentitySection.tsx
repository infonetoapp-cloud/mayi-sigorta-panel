import React, { useState, useEffect, useId, useRef } from 'react';
import type { CustomerDetailDto, ApiResponse, CustomerIdentityRevealDto } from '../../shared/types';
import { parseAppError, getCsrfToken, type AppErrorInfo } from '../App';
import { Button } from './ui/button';
import { Input } from './ui/input';

interface MutationSnapshot {
  readonly url: string;
  readonly body: string;
  readonly idempotencyKey: string;
}

interface CustomerIdentitySectionProps {
  readonly customer: CustomerDetailDto;
  readonly onCustomerReload: () => Promise<void>;
  readonly onLockChange?: (locked: boolean) => void;
  readonly styles: Record<string, unknown>;
}

export const CustomerIdentitySection: React.FC<CustomerIdentitySectionProps> = ({
  customer,
  onCustomerReload,
  onLockChange,
}) => {
  const [revealedIdentity, setRevealedIdentity] = useState<string | null>(null);
  const [revealLoading, setRevealLoading] = useState<boolean>(false);
  const [revealError, setRevealError] = useState<AppErrorInfo | null>(null);

  const [showEdit, setShowEdit] = useState<boolean>(false);
  const [identityType, setIdentityType] = useState<'TCKN' | 'VKN'>(
    customer.type === 'COMPANY' ? 'VKN' : 'TCKN',
  );
  const [identityValue, setIdentityValue] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [actionError, setActionError] = useState<AppErrorInfo | null>(null);
  const [retryAttempt, setRetryAttempt] = useState<MutationSnapshot | null>(null);
  const locked = submitting || !!retryAttempt;
  useEffect(() => onLockChange?.(locked), [locked, onLockChange]);
  const formId = useId();
  const previousCustomerId = useRef(customer.id);

  // Müşteri değiştiğinde veya bileşen unmount olduğunda açık kimliği bellekten temizle
  useEffect(() => {
    if (previousCustomerId.current === customer.id) return;
    previousCustomerId.current = customer.id;
    setRevealedIdentity(null);
    setRevealError(null);
    setShowEdit(false);
    setIdentityType(customer.type === 'COMPANY' ? 'VKN' : 'TCKN');
    setIdentityValue('');
    setActionError(null);
    setRetryAttempt(null);
  }, [customer.id, customer.type]);

  const handleReveal = async () => {
    setRevealLoading(true);
    setRevealError(null);
    try {
      const res = await fetch(`/api/customers/${customer.id}/identity`);
      if (!res.ok) {
        let errPayload: { error?: { code?: string; message?: string } } | null = null;
        try {
          errPayload = await res.json();
        } catch {
          // ignore
        }
        setRevealError(parseAppError(res.status, errPayload?.error));
        return;
      }
      const json = (await res.json()) as ApiResponse<CustomerIdentityRevealDto>;
      if (json.success && json.data) {
        setRevealedIdentity(json.data.identityValue);
      } else {
        setRevealError(parseAppError(res.status, json.success === false ? json.error : null));
      }
    } catch (err) {
      setRevealError(parseAppError(undefined, undefined, err));
    } finally {
      setRevealLoading(false);
    }
  };

  const handleHide = () => {
    setRevealedIdentity(null);
    setRevealError(null);
  };

  const executeIdentityMutation = async (snapshot: MutationSnapshot) => {
    setSubmitting(true);
    setActionError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(snapshot.url, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          'Idempotency-Key': snapshot.idempotencyKey,
        },
        body: snapshot.body,
      });

      if (!res.ok) {
        let errPayload: { error?: { code?: string; message?: string } } | null = null;
        try {
          errPayload = await res.json();
        } catch {
          // ignore
        }
        const appErr = parseAppError(res.status, errPayload?.error);
        setActionError(appErr);
        if (appErr.isRetryable) {
          setRetryAttempt(snapshot);
        } else {
          setRetryAttempt(null);
        }
        return;
      }

      const json = (await res.json()) as ApiResponse<unknown>;
      if (json.success) {
        setRetryAttempt(null);
        setActionError(null);
        setRevealedIdentity(null);
        setIdentityValue('');
        setShowEdit(false);
        await onCustomerReload();
      } else {
        const appErr = parseAppError(res.status, json.error);
        setActionError(appErr);
        if (appErr.isRetryable) {
          setRetryAttempt(snapshot);
        } else {
          setRetryAttempt(null);
        }
      }
    } catch (err) {
      const appErr = parseAppError(undefined, undefined, err);
      setActionError(appErr);
      setRetryAttempt(snapshot);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveIdentity = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!identityValue.trim()) {
      setActionError({
        message: 'Girdi doğrulama hatası: Kimlik numarası boş olamaz.',
        isRetryable: false,
        category: 'VALIDATION',
      });
      return;
    }
    const snapshot: MutationSnapshot = {
      url: `/api/customers/${customer.id}/identity`,
      idempotencyKey: crypto.randomUUID(),
      body: JSON.stringify({
        expectedVersion: customer.version,
        identityType: customer.type === 'COMPANY' ? 'VKN' : identityType,
        identityValue: identityValue.trim(),
      }),
    };
    void executeIdentityMutation(snapshot);
  };

  const handleClearIdentity = () => {
    if (customer.type === 'COMPANY') return;
    const snapshot: MutationSnapshot = {
      url: `/api/customers/${customer.id}/identity`,
      idempotencyKey: crypto.randomUUID(),
      body: JSON.stringify({
        expectedVersion: customer.version,
        clear: true,
      }),
    };
    void executeIdentityMutation(snapshot);
  };

  const handleRetry = () => {
    if (retryAttempt) {
      void executeIdentityMutation(retryAttempt);
    }
  };

  return (
    <div className="customer-edit-dialog-form customer-management-form">
      <div className="customer-management-identity">
        <span id={formId}>
          {customer.type === 'COMPANY' ? 'Vergi kimlik numarası (VKN)' : 'Kayıtlı kimlik numarası'}
        </span>
        <strong>
          {revealedIdentity ??
            (customer.hasIdentity && customer.identityMasked
              ? customer.identityMasked
              : 'Numara kayıtlı değil')}
        </strong>
        {customer.hasIdentity && (
          <Button
            variant="outline"
            onClick={revealedIdentity ? handleHide : () => void handleReveal()}
            disabled={revealLoading}
          >
            {revealedIdentity ? 'Kimliği Gizle' : revealLoading ? 'Yükleniyor…' : 'Kimliği Göster'}
          </Button>
        )}
      </div>
      {revealError && <p role="alert">{revealError.message}</p>}
      {!showEdit ? (
        <Button
          className="justify-self-start"
          variant="outline"
          onClick={() => {
            setShowEdit(true);
            setActionError(null);
            setRetryAttempt(null);
          }}
        >
          {customer.type === 'COMPANY' && !customer.hasIdentity
            ? 'Vergi numarası ekle'
            : 'Kimlik Bilgisini Güncelle'}
        </Button>
      ) : (
        <form
          aria-labelledby={formId}
          method="post"
          onSubmit={handleSaveIdentity}
          className="customer-management-form"
        >
          {customer.type !== 'COMPANY' && (
            <label>
              Kimlik türü
              <select
                value={identityType}
                disabled={submitting}
                onChange={(event) => setIdentityType(event.target.value as 'TCKN' | 'VKN')}
              >
                <option value="TCKN">TCKN</option>
                <option value="VKN">VKN</option>
              </select>
            </label>
          )}
          <label>
            {customer.type === 'COMPANY' ? 'Vergi numarası (10 hane)' : identityType + ' numarası'}
            <Input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              required
              value={identityValue}
              disabled={submitting}
              onChange={(event) => setIdentityValue(event.target.value)}
              maxLength={customer.type === 'COMPANY' || identityType === 'VKN' ? 10 : 11}
            />
          </label>
          {actionError && <p role="alert">{actionError.message}</p>}
          <div className="customer-edit-actions">
            {actionError?.isRetryable && retryAttempt ? (
              <Button disabled={submitting} onClick={handleRetry}>
                Tekrar Dene
              </Button>
            ) : (
              <Button type="submit" disabled={submitting}>
                {submitting ? 'Kaydediliyor…' : 'Kimliği Kaydet'}
              </Button>
            )}
            <Button
              variant="outline"
              disabled={submitting || !!retryAttempt}
              onClick={() => {
                setShowEdit(false);
                setIdentityValue('');
                setActionError(null);
              }}
            >
              Vazgeç
            </Button>
          </div>
          {customer.hasIdentity && customer.type !== 'COMPANY' && (
            <Button
              variant="danger"
              className="justify-self-start"
              onClick={handleClearIdentity}
              disabled={submitting || !!retryAttempt}
            >
              Kimliği Kaldır
            </Button>
          )}
        </form>
      )}
    </div>
  );
};
