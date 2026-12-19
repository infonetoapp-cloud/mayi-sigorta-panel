import { Button } from './ui/button';
import { Input } from './ui/input';
import React, { useState, useEffect, useCallback, useId } from 'react';
import type { AgencySettingsDto, SelectableCatalogsDto, ApiResponse } from '../../shared/types';
import { parseAppError, getCsrfToken, type AppErrorInfo } from '../App';
import { useCan } from '../access';

interface MutationSnapshot {
  readonly url: string;
  readonly body: string;
  readonly idempotencyKey: string;
}

function isValidIanaTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const AgencySettingsPanel: React.FC = () => {
  const canManage = useCan('agency.settings.manage');
  const formId = useId();
  const [invalidField, setInvalidField] = useState<'days' | 'timezone' | null>(null);
  const [settings, setSettings] = useState<AgencySettingsDto | null>(null);
  const [selectable, setSelectable] = useState<SelectableCatalogsDto | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [fetchError, setFetchError] = useState<AppErrorInfo | null>(null);

  // Form alanları
  const [defaultInsurerId, setDefaultInsurerId] = useState<string>('');
  const [timezone, setTimezone] = useState<string>('Europe/Istanbul');
  const [renewalWindowDays, setRenewalWindowDays] = useState<string>('30');

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [mutationError, setMutationError] = useState<AppErrorInfo | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [retryAttempt, setRetryAttempt] = useState<MutationSnapshot | null>(null);

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    setFetchError(null);
    try {
      const [settingsRes, selectableRes] = await Promise.all([
        fetch('/api/agency/settings'),
        fetch('/api/catalogs/selectable'),
      ]);

      if (!settingsRes.ok) {
        let errPayload: { error?: { code?: string; message?: string } } | null = null;
        try {
          errPayload = await settingsRes.json();
        } catch {
          // ignore
        }
        setFetchError(parseAppError(settingsRes.status, errPayload?.error));
        return;
      }

      const settingsJson = (await settingsRes.json()) as ApiResponse<AgencySettingsDto>;
      if (settingsJson.success && settingsJson.data) {
        setSettings(settingsJson.data);
        setDefaultInsurerId(settingsJson.data.defaultInsurerId || '');
        setTimezone(settingsJson.data.timezone || 'Europe/Istanbul');
        setRenewalWindowDays(String(settingsJson.data.renewalWindowDays ?? 30));
      } else {
        setFetchError(
          parseAppError(
            settingsRes.status,
            settingsJson.success === false ? settingsJson.error : null,
          ),
        );
      }

      if (selectableRes.ok) {
        const selectableJson = (await selectableRes.json()) as ApiResponse<SelectableCatalogsDto>;
        if (selectableJson.success && selectableJson.data) {
          setSelectable(selectableJson.data);
        }
      }
    } catch (err) {
      setFetchError(parseAppError(undefined, undefined, err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  const executeSettingsMutation = async (snapshot: MutationSnapshot) => {
    setSubmitting(true);
    setMutationError(null);
    setSuccessMessage(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(snapshot.url, {
        method: 'PATCH',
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
        setMutationError(appErr);
        if (appErr.isRetryable) {
          setRetryAttempt(snapshot);
        } else {
          setRetryAttempt(null);
        }
        return;
      }

      const json = (await res.json()) as ApiResponse<AgencySettingsDto>;
      if (json.success && json.data) {
        setSettings(json.data);
        setDefaultInsurerId(json.data.defaultInsurerId || '');
        setTimezone(json.data.timezone);
        setRenewalWindowDays(String(json.data.renewalWindowDays));
        setRetryAttempt(null);
        setMutationError(null);
        setSuccessMessage('Acente ayarları başarıyla kaydedildi.');
      } else {
        const appErr = parseAppError(res.status, json.success === false ? json.error : null);
        setMutationError(appErr);
        if (appErr.isRetryable) {
          setRetryAttempt(snapshot);
        } else {
          setRetryAttempt(null);
        }
      }
    } catch (err) {
      const appErr = parseAppError(undefined, undefined, err);
      setMutationError(appErr);
      setRetryAttempt(snapshot);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSave = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!settings) return;
    setInvalidField(null);

    const days = parseInt(renewalWindowDays, 10);
    if (isNaN(days) || days < 1 || days > 120) {
      setInvalidField('days');
      setMutationError({
        message: 'Yenileme aralığı 1 ile 120 gün arasında olmalı.',
        isRetryable: false,
        category: 'VALIDATION',
      });
      return;
    }

    if (!timezone.trim() || !isValidIanaTimezone(timezone.trim())) {
      setInvalidField('timezone');
      setMutationError({
        message: 'Geçerli bir saat dilimi girin. İstanbul için Europe/Istanbul yazın.',
        isRetryable: false,
        category: 'VALIDATION',
      });
      return;
    }

    const snapshot: MutationSnapshot = {
      url: '/api/agency/settings',
      idempotencyKey: crypto.randomUUID(),
      body: JSON.stringify({
        expectedVersion: settings.version,
        defaultInsurerId: defaultInsurerId.trim() ? defaultInsurerId.trim() : null,
        timezone: timezone.trim(),
        renewalWindowDays: days,
      }),
    };
    void executeSettingsMutation(snapshot);
  };

  const handleRetry = () => {
    if (retryAttempt) {
      void executeSettingsMutation(retryAttempt);
    }
  };

  if (loading) {
    return (
      <p className="agency-settings-message" role="status">
        Acente ayarları yükleniyor…
      </p>
    );
  }

  if (fetchError) {
    return (
      <p className="agency-settings-message" role="alert">
        {fetchError.message}
      </p>
    );
  }

  return (
    <section className="agency-settings-card" aria-labelledby={`${formId}-title`}>
      <h2 id={`${formId}-title`}>Çalışma ayarları</h2>
      <form noValidate onSubmit={handleSave}>
        {successMessage && (
          <p className="agency-settings-message" role="status">
            {successMessage}
          </p>
        )}
        {mutationError && (
          <div className="agency-settings-message" id={`${formId}-error`} role="alert">
            <span>{mutationError.message}</span>
            {mutationError.isRetryable && (
              <Button variant="outline" type="button" onClick={handleRetry}>
                Tekrar Dene
              </Button>
            )}
          </div>
        )}

        {!canManage && (
          <p className="agency-settings-message" role="note">
            Bu ayarları yalnız acente sahibi ya da ayar izni olan kişi değiştirebilir.
          </p>
        )}
        <fieldset className="agency-settings-fields" disabled={!canManage}>
          <div className="agency-settings-field">
            <label htmlFor={`${formId}-insurer`}>Varsayılan sigorta şirketi</label>
            <select
              id={`${formId}-insurer`}
              aria-describedby={`${formId}-insurer-hint`}
              value={defaultInsurerId}
              onChange={(event) => setDefaultInsurerId(event.target.value)}
            >
              <option value="">Varsayılan şirket yok</option>
              {selectable?.insurers.map((insurer) => (
                <option key={insurer.id} value={insurer.id}>
                  {insurer.name}
                </option>
              ))}
            </select>
            <p id={`${formId}-insurer-hint`}>Yeni poliçelerde ilk seçili gelen şirket.</p>
          </div>

          <fieldset className="agency-settings-renewal">
            <legend>Yenileme takibi</legend>
            <div className="agency-settings-field">
              <label htmlFor={`${formId}-days`}>Vade öncesi takip (gün)</label>
              <Input
                type="number"
                id={`${formId}-days`}
                required
                aria-invalid={invalidField === 'days'}
                aria-describedby={
                  invalidField === 'days' ? `${formId}-error` : `${formId}-days-hint`
                }
                min={1}
                max={120}
                value={renewalWindowDays}
                onChange={(event) => setRenewalWindowDays(event.target.value)}
              />
              <p id={`${formId}-days-hint`}>
                Takip kaydının kaç gün önce hazırlanacağını belirler (1–120 gün). Yenilemeler ekranı
                her zaman gecikenleri ve önümüzdeki 15 günü gösterir.
              </p>
            </div>
            <div className="agency-settings-field">
              <label htmlFor={`${formId}-timezone`}>Saat dilimi</label>
              <select
                id={`${formId}-timezone`}
                required
                aria-invalid={invalidField === 'timezone'}
                aria-describedby={
                  invalidField === 'timezone' ? `${formId}-error` : `${formId}-timezone-hint`
                }
                value={timezone}
                onChange={(event) => setTimezone(event.target.value)}
              >
                <option value="Europe/Istanbul">Türkiye saati (İstanbul)</option>
                {timezone !== 'Europe/Istanbul' && <option value={timezone}>{timezone}</option>}
              </select>
              <p id={`${formId}-timezone-hint`}>
                Takip tarihleri bu saat dilimine göre gösterilir.
              </p>
            </div>
          </fieldset>
        </fieldset>
        {canManage && (
          <div className="agency-settings-actions">
            <Button type="submit" disabled={submitting || !settings}>
              {submitting ? 'Kaydediliyor…' : 'Ayarları Kaydet'}
            </Button>
          </div>
        )}
      </form>
    </section>
  );
};
