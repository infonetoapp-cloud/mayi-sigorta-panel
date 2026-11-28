import React, { useState, useEffect, useCallback } from 'react';
import type {
  CustomerDetailDto,
  ApiResponse,
  ExternalCustomerReferenceDto,
} from '../../shared/types';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { parseAppError, getCsrfToken, type AppErrorInfo } from '../App';

interface MutationSnapshot {
  readonly url: string;
  readonly body: string;
  readonly idempotencyKey: string;
}

interface CustomerExternalReferencesSectionProps {
  readonly customer: CustomerDetailDto;
  readonly onCustomerReload: () => Promise<void>;
  readonly onLockChange?: (locked: boolean) => void;
}

export const CustomerExternalReferencesSection: React.FC<
  CustomerExternalReferencesSectionProps
> = ({ customer, onCustomerReload, onLockChange }) => {
  const [references, setReferences] = useState<ExternalCustomerReferenceDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState(false);
  const [sourceNamespace, setSourceNamespace] = useState<string>('');
  const [externalKey, setExternalKey] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [actionError, setActionError] = useState<AppErrorInfo | null>(null);
  const [retryAttempt, setRetryAttempt] = useState<MutationSnapshot | null>(null);
  const locked = submitting || !!retryAttempt;
  useEffect(() => onLockChange?.(locked), [locked, onLockChange]);

  const fetchReferences = useCallback(async () => {
    setLoading(true);
    setReadError(false);
    try {
      const res = await fetch(`/api/customers/${customer.id}/external-references`);
      if (!res.ok) throw new Error();
      const json = (await res.json()) as ApiResponse<ExternalCustomerReferenceDto[]>;
      if (!json.success || !Array.isArray(json.data)) throw new Error();
      setReferences([...json.data]);
    } catch {
      setReadError(true);
    } finally {
      setLoading(false);
    }
  }, [customer.id]);

  useEffect(() => {
    void fetchReferences();
    setActionError(null);
    setRetryAttempt(null);
    setSourceNamespace('');
    setExternalKey('');
  }, [customer.id, fetchReferences]);

  const executeCreateMutation = async (snapshot: MutationSnapshot) => {
    setSubmitting(true);
    setActionError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(snapshot.url, {
        method: 'POST',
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

      const json = (await res.json()) as ApiResponse<ExternalCustomerReferenceDto>;
      if (json.success) {
        setRetryAttempt(null);
        setActionError(null);
        setSourceNamespace('');
        setExternalKey('');
        await fetchReferences();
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

  const handleAddReference = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!sourceNamespace.trim() || !externalKey.trim()) {
      setActionError({
        message: 'Kaynak adını ve müşteri numarasını girin.',
        isRetryable: false,
        category: 'VALIDATION',
      });
      return;
    }

    const snapshot: MutationSnapshot = {
      url: `/api/customers/${customer.id}/external-references`,
      idempotencyKey: crypto.randomUUID(),
      body: JSON.stringify({
        expectedVersion: customer.version,
        sourceNamespace: sourceNamespace.trim(),
        externalKey: externalKey.trim(),
      }),
    };
    void executeCreateMutation(snapshot);
  };

  const handleRetry = () => {
    if (retryAttempt) {
      void executeCreateMutation(retryAttempt);
    }
  };

  return (
    <div className="customer-edit-dialog-form customer-management-form">
      {loading ? (
        <p role="status">Kaynak müşteri numaraları yükleniyor…</p>
      ) : readError ? (
        <div role="alert">
          <p>Kaynak müşteri numaraları yüklenemedi.</p>
          <Button variant="outline" onClick={() => void fetchReferences()}>
            Yeniden yükle
          </Button>
        </div>
      ) : references.length > 0 ? (
        <dl className="customer-profile-facts">
          {references.map((reference) => (
            <div key={reference.id}>
              <dt>{reference.sourceNamespace}</dt>
              <dd>{reference.externalKey}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>Henüz kaynak müşteri numarası eklenmedi.</p>
      )}
      <form onSubmit={handleAddReference} className="customer-management-form">
        <label>
          Kaynak adı
          <Input
            type="text"
            value={sourceNamespace}
            onChange={(event) => setSourceNamespace(event.target.value)}
            placeholder="Ör. Eski acente programı"
            disabled={submitting}
          />
        </label>
        <label>
          Müşteri numarası
          <Input
            type="text"
            value={externalKey}
            onChange={(event) => setExternalKey(event.target.value)}
            placeholder="Ör. M-12345"
            disabled={submitting}
          />
        </label>
        {actionError && <p role="alert">{actionError.message}</p>}
        <div className="customer-edit-actions">
          {actionError?.isRetryable && retryAttempt ? (
            <Button type="button" onClick={handleRetry} disabled={submitting}>
              Tekrar dene
            </Button>
          ) : (
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Kaydediliyor…' : 'Numarayı kaydet'}
            </Button>
          )}
        </div>
      </form>
    </div>
  );
};
