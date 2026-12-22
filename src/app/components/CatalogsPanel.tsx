import { searchText } from '../search-text';
import { policyPaymentOptions } from '../../shared/policy-payments';
import { CatalogPaymentFields } from './CatalogPaymentFields';
import { Button } from './ui/button';
import { Plus } from 'lucide-react';
import React, { useState, useEffect, useCallback, useId, useRef, useLayoutEffect } from 'react';
import type { SelectableCatalogsDto, ApiResponse } from '../../shared/types';
import { BRANCH_CLASSIFICATION_CORRECTION_REASONS } from '../../shared/constants';
import { parseAppError, getCsrfToken, type AppErrorInfo } from '../App';
import { ReturnToRecords } from './layout/OperationalNavigation';
import { usePanelReturn } from './layout/use-panel-return';
import { PageHeader } from './layout/PageContainer';
import { scrollWorkspace } from './layout/workspace-scroll';
import { Link, useInRouterContext } from 'react-router';
import { CustomerNumberGuard } from '../pages/customers/CustomerNumberGuard';
import { useCan } from '../access';

type CatalogType = 'insurers' | 'branches' | 'products' | 'payment-methods' | 'loss-reasons';
const catalogLabels: Record<CatalogType, [list: string, record: string]> = {
  insurers: ['Sigorta Şirketleri', 'Sigorta şirketi'],
  branches: ['Branşlar', 'Branş'],
  products: ['Ürünler', 'Ürün'],
  'payment-methods': ['Ödeme Yöntemleri', 'Ödeme yöntemi'],
  'loss-reasons': ['Olumsuz sonuç nedenleri', 'Olumsuz sonuç nedeni'],
};
const CORRECTION_REASON_LABELS: Record<
  (typeof BRANCH_CLASSIFICATION_CORRECTION_REASONS)[number],
  string
> = {
  WRONG_INITIAL_CLASSIFICATION: 'İlk kayıtta yanlış sınıf seçildi',
  LEGACY_IMPORT_CLASSIFICATION: 'Eski veri aktarımında yanlış sınıf geldi',
};

function suggestCode(name: string) {
  return name
    .toLocaleUpperCase('tr-TR')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^A-Z0-9]+/g, '_')
    .slice(0, 50)
    .replace(/^_+|_+$/g, '');
}

interface GenericCatalogItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: 'ACTIVE' | 'INACTIVE';
  readonly version: number;
  readonly isDefault?: boolean;
  readonly insurerId?: string;
  readonly branchId?: string;
  readonly supportsInstallments?: boolean;
  readonly maxInstallments?: number;
  readonly dataClassification?: 'GENERAL' | 'HEALTH';
  readonly canCorrectClassification?: boolean;
  readonly supportsVehicleDetails?: boolean;
}

interface MutationSnapshot {
  readonly url: string;
  readonly method: 'POST' | 'PATCH';
  readonly body: string;
  readonly idempotencyKey: string;
}

function CatalogEditor({
  id,
  title,
  subtitle,
  locked,
  onDismiss,
  children,
}: {
  id: string;
  title: string;
  subtitle?: string;
  locked: boolean;
  onDismiss: () => void;
  children: React.ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    scrollWorkspace(0);
  }, [title]);
  return (
    <section className="catalog-editor" aria-labelledby={id}>
      <ReturnToRecords disabled={locked} onClick={onDismiss}>
        Katalog listesine dön
      </ReturnToRecords>
      <header>
        <h1 id={id} ref={heading} tabIndex={-1} data-page-title>
          {title}
        </h1>
        {subtitle && <p>{subtitle}</p>}
      </header>
      <div className="catalog-editor-surface">
        <div className="catalog-editor-card">{children}</div>
      </div>
    </section>
  );
}

export const CatalogsPanel: React.FC = () => {
  const formId = useId();
  const isRouted = useInRouterContext();
  const [moreCatalogs, setMoreCatalogs] = useState(false);
  const [activeCatalog, setActiveCatalog] = useState<CatalogType>('insurers');
  const [includeInactive, setIncludeInactive] = useState<boolean>(false);
  const [productCompany, setProductCompany] = useState('');
  const [showLegacy, setShowLegacy] = useState(false);
  const [items, setItems] = useState<GenericCatalogItem[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<AppErrorInfo | null>(null);

  // Selectable listeler (özellikle ürün oluşturma için)
  const [selectable, setSelectable] = useState<SelectableCatalogsDto | null>(null);

  // Açık katalog formu
  const [creating, setCreating] = useState<boolean>(false);
  const [createCode, setCreateCode] = useState<string>('');
  const [createName, setCreateName] = useState<string>('');
  const [createInsurerId, setCreateInsurerId] = useState<string>('');
  const [createBranchId, setCreateBranchId] = useState<string>('');

  const [editingItem, setEditingItem] = useState<GenericCatalogItem | null>(null);
  const [deactivatingItem, setDeactivatingItem] = useState<GenericCatalogItem | null>(null);
  const [editName, setEditName] = useState<string>('');
  const [editBranchId, setEditBranchId] = useState<string>('');
  const [correctionReason, setCorrectionReason] = useState<string | null>(null);

  const [vehicleDetails, setVehicleDetails] = useState(false);
  const [classification, setClassification] = useState<'' | 'GENERAL' | 'HEALTH'>('');
  const [installments, setInstallments] = useState(false);
  const [maximum, setMaximum] = useState('9');

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [mutationError, setMutationError] = useState<AppErrorInfo | null>(null);
  const [retryAttempt, setRetryAttempt] = useState<MutationSnapshot | null>(null);

  const mutationLocked = submitting || retryAttempt !== null;
  const canManage = useCan('catalog.manage');
  const selected = creating ? 'new' : (editingItem?.id ?? deactivatingItem?.id ?? null);
  const listUrl = `/api/catalogs/${activeCatalog}${includeInactive ? '?include_inactive=true' : ''}`;
  const panel = usePanelReturn(selected, listUrl, !loading);
  const requests = useRef(0);

  const fetchItems = useCallback(async () => {
    const request = ++requests.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(listUrl);
      if (!res.ok) {
        let errPayload: { error?: { code?: string; message?: string } } | null = null;
        try {
          errPayload = await res.json();
        } catch {
          // ignore
        }
        if (request !== requests.current) return;
        setError(parseAppError(res.status, errPayload?.error));
        setItems([]);
        return;
      }
      const json = (await res.json()) as ApiResponse<GenericCatalogItem[]>;
      if (request !== requests.current) return;
      if (json.success && json.data) {
        setItems([...json.data]);
      } else {
        setError(parseAppError(res.status, json.success === false ? json.error : null));
        setItems([]);
      }
    } catch (err) {
      if (request !== requests.current) return;
      setError(parseAppError(undefined, undefined, err));
      setItems([]);
    } finally {
      if (request === requests.current) setLoading(false);
    }
  }, [listUrl]);

  const fetchSelectable = useCallback(async () => {
    try {
      const res = await fetch('/api/catalogs/selectable');
      if (!res.ok) return;
      const json = (await res.json()) as ApiResponse<SelectableCatalogsDto>;
      if (json.success && json.data) {
        setSelectable(json.data);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void fetchItems();
    return () => {
      requests.current++;
    };
  }, [fetchItems]);

  useEffect(() => {
    if (activeCatalog === 'products' || creating) {
      void fetchSelectable();
    }
  }, [activeCatalog, creating, fetchSelectable]);

  const executeMutation = async (snapshot: MutationSnapshot) => {
    setSubmitting(true);
    setMutationError(null);
    try {
      const csrfToken = await getCsrfToken();
      const res = await fetch(snapshot.url, {
        method: snapshot.method,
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
        setMutationError(
          res.status === 409 && creating && activeCatalog === 'insurers'
            ? {
                ...appErr,
                message:
                  'Bu kod daha önce kullanılmış olabilir. Pasif kayıtları gösterip şirketi yeniden açabilir veya kodu değiştirebilirsiniz.',
              }
            : appErr,
        );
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
        setMutationError(null);
        if (creating || editingItem) setTerm('');
        await fetchItems();
        setCreating(false);
        setEditingItem(null);
        setDeactivatingItem(null);
      } else {
        const appErr = parseAppError(res.status, json.error);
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

  const handleCreate = (e?: React.FormEvent<HTMLFormElement>) => {
    if (e) e.preventDefault();
    if (mutationLocked) return;
    if (!createCode.trim() || !createName.trim()) {
      e?.currentTarget
        .querySelector<HTMLElement>('input:invalid, select:invalid, textarea:invalid')
        ?.focus();
      setMutationError({
        message: 'Kod ve ad alanlarını doldurun.',
        isRetryable: false,
        category: 'VALIDATION',
      });
      return;
    }

    if (e && !e.currentTarget.checkValidity()) {
      setMutationError({
        message: 'Zorunlu alanları ve taksit sınırını kontrol edin.',
        isRetryable: false,
        category: 'VALIDATION',
      });
      e.currentTarget
        .querySelector<HTMLElement>('input:invalid, select:invalid, textarea:invalid')
        ?.focus();
      return;
    }

    const payload: Record<string, unknown> = {
      code: createCode.trim(),
      name: createName.trim(),
    };

    if (activeCatalog === 'branches') {
      payload.dataClassification = classification;
      payload.supportsVehicleDetails = vehicleDetails;
    }
    if (activeCatalog === 'payment-methods') {
      payload.supportsInstallments = installments;
      if (installments) payload.maxInstallments = Number(maximum);
    }

    if (activeCatalog === 'products') {
      if (!createInsurerId.trim() || !createBranchId.trim()) {
        setMutationError({
          message: 'Sigorta şirketi ve branş seçin.',
          isRetryable: false,
          category: 'VALIDATION',
        });
        return;
      }
      payload.insurerId = createInsurerId.trim();
      payload.branchId = createBranchId.trim();
    }

    const snapshot: MutationSnapshot = {
      url: `/api/catalogs/${activeCatalog}`,
      method: 'POST',
      idempotencyKey: crypto.randomUUID(),
      body: JSON.stringify(payload),
    };
    void executeMutation(snapshot);
  };

  const handleUpdate = (e?: React.FormEvent<HTMLFormElement>) => {
    if (e) e.preventDefault();
    if (mutationLocked) return;
    if (!editingItem) return;
    if (correctionReason !== null) {
      if (!correctionReason) {
        setMutationError({
          message: 'Düzeltme gerekçesini seçin.',
          isRetryable: false,
          category: 'VALIDATION',
        });
        e?.currentTarget.querySelector('select')?.focus();
        return;
      }
      void executeMutation({
        url: `/api/catalogs/branches/${encodeURIComponent(editingItem.id)}/correct-classification`,
        method: 'POST',
        body: JSON.stringify({
          expectedVersion: editingItem.version,
          reasonCode: correctionReason,
        }),
        idempotencyKey: crypto.randomUUID(),
      });
      return;
    }
    if (!editName.trim()) {
      e?.currentTarget
        .querySelector<HTMLElement>('input:invalid, select:invalid, textarea:invalid')
        ?.focus();
      setMutationError({
        message: 'Ad alanını doldurun.',
        isRetryable: false,
        category: 'VALIDATION',
      });
      return;
    }

    if (e && !e.currentTarget.checkValidity()) {
      setMutationError({
        message: 'Zorunlu alanları ve taksit sınırını kontrol edin.',
        isRetryable: false,
        category: 'VALIDATION',
      });
      e.currentTarget
        .querySelector<HTMLElement>('input:invalid, select:invalid, textarea:invalid')
        ?.focus();
      return;
    }

    const payload: Record<string, unknown> = {
      expectedVersion: editingItem.version,
      name: editName.trim(),
    };

    if (
      activeCatalog === 'branches' &&
      vehicleDetails !== (editingItem.supportsVehicleDetails ?? false)
    )
      payload.supportsVehicleDetails = vehicleDetails;

    if (activeCatalog === 'payment-methods') {
      if (installments !== editingItem.supportsInstallments)
        payload.supportsInstallments = installments;
      if (installments && Number(maximum) !== editingItem.maxInstallments)
        payload.maxInstallments = Number(maximum);
    }

    if (activeCatalog === 'products' && editBranchId) {
      payload.branchId = editBranchId;
    }

    const snapshot: MutationSnapshot = {
      url: `/api/catalogs/${activeCatalog}/${editingItem.id}`,
      method: 'PATCH',
      idempotencyKey: crypto.randomUUID(),
      body: JSON.stringify(payload),
    };
    void executeMutation(snapshot);
  };

  const reopening = activeCatalog === 'insurers' && deactivatingItem?.status === 'INACTIVE';
  const handleDeactivate = (item: GenericCatalogItem) => {
    if (mutationLocked) return;
    const snapshot: MutationSnapshot = {
      url: `/api/catalogs/${activeCatalog}/${item.id}${reopening ? '' : '/deactivate'}`,
      method: reopening ? 'PATCH' : 'POST',
      idempotencyKey: crypto.randomUUID(),
      body: JSON.stringify({
        expectedVersion: item.version,
        ...(reopening ? { reactivate: true, name: item.name } : {}),
      }),
    };
    void executeMutation(snapshot);
  };

  const handleRetry = () => {
    if (retryAttempt) {
      void executeMutation(retryAttempt);
    }
  };

  const standardPayments =
    activeCatalog === 'payment-methods'
      ? policyPaymentOptions.flatMap((option) => items.filter((item) => item.code === option.code))
      : [];
  const legacyCount = standardPayments.length ? items.length - standardPayments.length : 0;
  const [term, setTerm] = useState('');
  const scopedItems =
    activeCatalog === 'products' && productCompany
      ? items.filter((i) => i.insurerId === productCompany)
      : standardPayments.length
        ? showLegacy
          ? [...standardPayments, ...items.filter((i) => !standardPayments.includes(i))]
          : standardPayments
        : items;
  const needle = searchText(term);
  const visibleItems = needle
    ? scopedItems.filter(
        (item) => searchText(item.name).includes(needle) || searchText(item.code).includes(needle),
      )
    : scopedItems;
  const showActions = canManage && (!standardPayments.length || showLegacy);
  const [catalogName, recordName] = catalogLabels[activeCatalog];

  const manualCode = useRef(false);
  const openCreateEditor = () => {
    manualCode.current = false;
    setCreateCode('');
    setCreateName('');
    setClassification('');
    setVehicleDetails(false);
    setInstallments(false);
    setMaximum('9');
    if (selectable?.insurers && selectable.insurers.length > 0) {
      setCreateInsurerId(selectable.insurers[0]!.id);
    } else {
      setCreateInsurerId('');
    }
    if (selectable?.branches && selectable.branches.length > 0) {
      setCreateBranchId(selectable.branches[0]!.id);
    } else {
      setCreateBranchId('');
    }
    setMutationError(null);
    setRetryAttempt(null);
    setCreating(true);
  };

  const openEditEditor = (item: GenericCatalogItem) => {
    setEditingItem(item);
    setCorrectionReason(null);
    setEditName(item.name);
    setVehicleDetails(item.supportsVehicleDetails ?? false);
    setInstallments(item.supportsInstallments ?? false);
    setMaximum(String(item.maxInstallments ?? 12));
    setEditBranchId(item.branchId || '');
    setMutationError(null);
    setRetryAttempt(null);
  };

  const vehicleDetailsOption = (
    <div className="catalog-classification">
      <div className="flex items-center gap-2">
        <input
          id={`${formId}-vehicles`}
          name="supportsVehicleDetails"
          type="checkbox"
          checked={vehicleDetails}
          aria-describedby={`${formId}-vehicles-hint`}
          onChange={(event) => setVehicleDetails(event.target.checked)}
        />
        <label htmlFor={`${formId}-vehicles`}>Poliçede araç bilgisi kullanılabilir</label>
      </div>
      <p id={`${formId}-vehicles-hint`} className="catalog-hint">
        Kapatıldığında poliçedeki mevcut araç bilgileri geçmiş olarak görüntülenir.
      </p>
    </div>
  );
  const mutationFeedback = mutationError && (
    <div id={`${formId}-error`} role="alert" className="catalog-error">
      <span>{mutationError.message}</span>
      {mutationError.isRetryable && (
        <Button variant="outline" type="button" disabled={submitting} onClick={handleRetry}>
          Tekrar dene
        </Button>
      )}
    </div>
  );

  return (
    <div ref={panel.page} className="catalog-page">
      {isRouted && (
        <CustomerNumberGuard label="Katalog" dirty={false} unresolved={mutationLocked} />
      )}
      <div className="catalog-list" hidden={selected !== null}>
        <PageHeader title="Kataloglar" />
        <div className="workspace-tabs" role="group" aria-label="Katalog bölümleri">
          {(['insurers', 'branches', 'payment-methods', 'products', 'loss-reasons'] as const)
            .filter(
              (key) =>
                moreCatalogs ||
                key === activeCatalog ||
                (key !== 'products' && key !== 'loss-reasons'),
            )
            .map((key) => (
              <Button
                variant="ghost"
                aria-pressed={activeCatalog === key}
                disabled={mutationLocked}
                key={key}
                type="button"
                onClick={() => {
                  setTerm('');
                  setProductCompany('');
                  setShowLegacy(false);
                  setActiveCatalog(key);
                  setMutationError(null);
                  setRetryAttempt(null);
                }}
              >
                {catalogLabels[key][0]}
              </Button>
            ))}
          <Button
            type="button"
            variant="ghost"
            aria-expanded={moreCatalogs}
            onClick={() => setMoreCatalogs((value) => !value)}
          >
            {moreCatalogs ? 'Daha az' : 'Diğer kataloglar'}
          </Button>
        </div>

        {/* Katalog Başlık & Eylemler */}
        <div className="catalog-toolbar">
          <div className="catalog-toolbar-title">
            <h2>{catalogName}</h2>
            <label>
              <input
                type="checkbox"
                checked={includeInactive}
                onChange={(e) => setIncludeInactive(e.target.checked)}
              />
              Pasif kayıtları göster
            </label>
          </div>

          {showActions && (
            <Button
              variant="default"
              type="button"
              disabled={mutationLocked}
              data-panel-trigger="new"
              onClick={(event) => {
                panel.remember(event);
                openCreateEditor();
              }}
            >
              <Plus aria-hidden="true" size={16} /> Yeni kayıt ekle
            </Button>
          )}
        </div>

        {error && (
          <div role="alert" className="catalog-error">
            {error.message}
          </div>
        )}
        {!selected && mutationFeedback}
        {(scopedItems.length > 5 || term) && (
          <input
            type="search"
            className="catalog-search"
            value={term}
            placeholder={recordName + ' ara'}
            aria-label={recordName + ' ara'}
            onChange={(event) => setTerm(event.target.value)}
          />
        )}

        {activeCatalog === 'branches' && (
          <p className="catalog-row-detail">
            Yeni branşlar bu acentedeki tüm etkin şirketlere otomatik eklenir.
          </p>
        )}
        {activeCatalog === 'branches' &&
          isRouted &&
          !loading &&
          items.some(
            (i) =>
              i.status === 'ACTIVE' &&
              ['KASKO', 'TRAFIK'].includes(i.code) &&
              i.supportsVehicleDetails === false,
          ) && (
            <p className="vehicle-review-help">
              Bazı araç branşlarında plaka bağlantısı kapalı.{' '}
              <Link to="/policies?status=VEHICLE_REVIEW">Araç kontrolünü aç</Link>
            </p>
          )}
        {activeCatalog === 'products' && selectable && (
          <div className="catalog-toolbar">
            <label>
              Sigorta şirketine göre göster{' '}
              <select value={productCompany} onChange={(e) => setProductCompany(e.target.value)}>
                <option value="">Tüm şirketler</option>
                {selectable.insurers.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        {standardPayments.length > 0 && !loading && (
          <div className="catalog-toolbar">
            <p>
              Yeni poliçe ve yenilemelerde etkin standart yöntemler kullanılır.
              {showLegacy &&
                ' Katalogdaki ad ve taksit değişiklikleri standart seçenekleri değiştirmez.'}
            </p>
            <Button
              type="button"
              variant="outline"
              aria-expanded={showLegacy}
              onClick={() => setShowLegacy(!showLegacy)}
            >
              {showLegacy
                ? 'Yalnız poliçe yöntemlerini göster'
                : legacyCount
                  ? `Eski yöntemleri de göster (${legacyCount})`
                  : 'Katalog ayrıntılarını göster'}
            </Button>
          </div>
        )}
        {/* Tablo */}
        <div
          ref={panel.table}
          className="catalog-table"
          role="region"
          aria-label="Katalog kayıtları"
          tabIndex={0}
        >
          {loading ? (
            <div className="catalog-feedback" role="status">
              Katalog verileri yükleniyor…
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="catalog-feedback">Kayıt bulunamadı.</div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th scope="col">Ad</th>
                  <th scope="col">Kod</th>
                  <th scope="col">Durum</th>
                  {showActions && <th scope="col">İşlemler</th>}
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((item) => {
                  const standard =
                    activeCatalog === 'payment-methods' && !showLegacy
                      ? policyPaymentOptions.find((o) => o.code === item.code)
                      : undefined;
                  return (
                    <tr key={item.id}>
                      <th scope="row">
                        {standard?.name ?? item.name}
                        {activeCatalog === 'products' && (
                          <small className="catalog-row-detail">
                            {selectable?.insurers.find((i) => i.id === item.insurerId)?.name ??
                              'Şirket bilgisi yok'}
                          </small>
                        )}
                        {legacyCount > 0 && !standardPayments.includes(item) && (
                          <small className="catalog-row-detail">Eski yöntem</small>
                        )}
                        {activeCatalog === 'insurers' && item.isDefault && (
                          <small className="catalog-row-detail">
                            Varsayılan
                            {canManage &&
                              ' · Pasifleştirmek için önce Acente Ayarları’ndan başka bir şirket seçin.'}
                          </small>
                        )}
                        {activeCatalog === 'payment-methods' && (
                          <small className="catalog-row-detail">
                            {(standard?.installments ?? item.supportsInstallments)
                              ? `En fazla ${standard ? 9 : item.maxInstallments} taksit`
                              : 'Tek çekim / taksitsiz'}
                          </small>
                        )}
                        {activeCatalog === 'branches' && (
                          <small className="catalog-row-detail">
                            {item.dataClassification === 'HEALTH'
                              ? 'Sağlık sigortası'
                              : item.dataClassification === 'GENERAL'
                                ? 'Genel sigorta'
                                : 'Veri sınıfı kullanılamıyor'}
                          </small>
                        )}
                      </th>
                      <td data-label="Kod">{item.code}</td>
                      <td data-label="Durum">
                        <span className="catalog-state" data-active={item.status === 'ACTIVE'}>
                          {item.status === 'ACTIVE' ? 'Etkin' : 'Pasif'}
                        </span>
                      </td>
                      {showActions && (
                        <td className="catalog-table-action">
                          <div className="catalog-actions">
                            <Button
                              variant="outline"
                              type="button"
                              disabled={mutationLocked}
                              data-panel-trigger={`${item.id}:edit`}
                              onClick={(event) => {
                                panel.remember(event);
                                openEditEditor(item);
                              }}
                            >
                              Düzenle
                            </Button>
                            {(item.status === 'ACTIVE' || activeCatalog === 'insurers') &&
                              !(activeCatalog === 'insurers' && item.isDefault) && (
                                <Button
                                  variant="outline"
                                  type="button"
                                  disabled={mutationLocked}
                                  data-panel-trigger={`${item.id}:deactivate`}
                                  onClick={(event) => {
                                    panel.remember(event);
                                    setMutationError(null);
                                    setDeactivatingItem(item);
                                  }}
                                >
                                  {item.status === 'ACTIVE' ? 'Pasifleştir' : 'Yeniden aç'}
                                </Button>
                              )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {creating && (
        <CatalogEditor
          id={`${formId}-create-heading`}
          title={`${recordName} ekle`}
          locked={mutationLocked}
          onDismiss={() => setCreating(false)}
        >
          <form noValidate aria-labelledby={`${formId}-create-heading`} onSubmit={handleCreate}>
            <fieldset className="catalog-fields" disabled={mutationLocked}>
              <legend className="sr-only">Yeni katalog bilgileri</legend>
              {activeCatalog === 'products' && (
                <>
                  <div>
                    <label htmlFor={`${formId}-create-insurer`}>Sigorta Şirketi</label>
                    <select
                      data-testid="product-insurer-select"
                      id={`${formId}-create-insurer`}
                      required
                      aria-describedby={mutationError ? `${formId}-error` : undefined}
                      value={createInsurerId}
                      onChange={(e) => setCreateInsurerId(e.target.value)}
                    >
                      <option value="">Sigorta şirketi seçin</option>
                      {selectable?.insurers.map((ins) => (
                        <option key={ins.id} value={ins.id}>
                          {ins.name} ({ins.code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor={`${formId}-create-branch`}>Sigorta Branşı</label>
                    <select
                      data-testid="product-branch-select"
                      id={`${formId}-create-branch`}
                      required
                      aria-describedby={mutationError ? `${formId}-error` : undefined}
                      value={createBranchId}
                      onChange={(e) => setCreateBranchId(e.target.value)}
                    >
                      <option value="">Sigorta branşı seçin</option>
                      {selectable?.branches.map((br) => (
                        <option key={br.id} value={br.id}>
                          {br.name} ({br.code})
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}

              <div>
                <label htmlFor={`${formId}-create-name`}>Kayıt adı</label>
                <input
                  type="text"
                  id={`${formId}-create-name`}
                  required
                  aria-invalid={mutationError?.category === 'VALIDATION' && !createName.trim()}
                  aria-describedby={mutationError ? `${formId}-error` : undefined}
                  value={createName}
                  onChange={(e) => {
                    setCreateName(e.target.value);
                    if (
                      !manualCode.current &&
                      (activeCatalog === 'branches' || activeCatalog === 'insurers')
                    )
                      setCreateCode(suggestCode(e.target.value));
                  }}
                />
              </div>
              <div>
                <label htmlFor={`${formId}-create-code`}>Kayıt kodu</label>
                <input
                  type="text"
                  id={`${formId}-create-code`}
                  required
                  aria-invalid={mutationError?.category === 'VALIDATION' && !createCode.trim()}
                  aria-describedby={mutationError ? `${formId}-error` : `${formId}-code-hint`}
                  value={createCode}
                  onChange={(e) => {
                    manualCode.current = true;
                    setCreateCode(e.target.value.toUpperCase());
                  }}
                />
                <p id={`${formId}-code-hint`} className="catalog-hint">
                  Kaydettikten sonra kod değiştirilemez.
                </p>
              </div>

              {activeCatalog === 'payment-methods' && (
                <CatalogPaymentFields
                  id={`${formId}-payment`}
                  enabled={installments}
                  maximum={maximum}
                  onEnabled={setInstallments}
                  onMaximum={setMaximum}
                />
              )}
              {activeCatalog === 'branches' && (
                <div className="catalog-classification">
                  <label htmlFor={`${formId}-classification`}>Branş veri sınıfı</label>
                  <select
                    id={`${formId}-classification`}
                    required
                    value={classification}
                    onChange={(event) =>
                      setClassification(event.target.value as typeof classification)
                    }
                  >
                    <option value="">Seçiniz</option>
                    <option value="GENERAL">Genel sigorta</option>
                    <option value="HEALTH">Sağlık sigortası</option>
                  </select>
                  <p className="catalog-hint">
                    Sağlık kayıtlarına yalnız sağlık verisi yetkisi olan çalışanlar erişir. Bu seçim
                    sonradan bu ekrandan değiştirilemez.
                  </p>
                </div>
              )}
              {activeCatalog === 'branches' && vehicleDetailsOption}
            </fieldset>

            {mutationFeedback}

            <div className="catalog-dialog-actions">
              <Button
                variant="outline"
                type="button"
                disabled={mutationLocked}
                onClick={() => setCreating(false)}
              >
                Vazgeç
              </Button>
              <Button variant="default" type="submit" disabled={mutationLocked}>
                {submitting ? 'Kaydediliyor...' : 'Kaydet'}
              </Button>
            </div>
          </form>
        </CatalogEditor>
      )}

      {editingItem && (
        <CatalogEditor
          id={`${formId}-edit-heading`}
          title={correctionReason === null ? `${recordName} düzenle` : 'Branş veri sınıfını düzelt'}
          subtitle={editingItem.name}
          locked={mutationLocked}
          onDismiss={() => setEditingItem(null)}
        >
          <form noValidate aria-labelledby={`${formId}-edit-heading`} onSubmit={handleUpdate}>
            {correctionReason !== null ? (
              <fieldset className="catalog-fields" disabled={mutationLocked}>
                <legend className="sr-only">Branş sınıfını düzelt</legend>
                <p className="catalog-hint">
                  Genel sigorta → Sağlık sigortası. Bu branşa bağlı işlemler sağlık veri izinlerine
                  tabi olur.
                </p>
                <div className="catalog-classification">
                  <label htmlFor={`${formId}-classification-reason`}>Düzeltme gerekçesi</label>
                  <select
                    id={`${formId}-classification-reason`}
                    name="reasonCode"
                    aria-describedby={mutationError ? `${formId}-error` : undefined}
                    aria-invalid={mutationError?.category === 'VALIDATION'}
                    value={correctionReason}
                    onChange={(event) => {
                      setCorrectionReason(event.target.value);
                      setMutationError(null);
                    }}
                    required
                  >
                    <option value="">Gerekçe seçin</option>
                    {BRANCH_CLASSIFICATION_CORRECTION_REASONS.map((reason) => (
                      <option key={reason} value={reason}>
                        {CORRECTION_REASON_LABELS[reason]}
                      </option>
                    ))}
                  </select>
                </div>
              </fieldset>
            ) : (
              <fieldset className="catalog-fields" disabled={mutationLocked}>
                <legend className="sr-only">Katalog bilgilerini düzenle</legend>
                <div>
                  <label htmlFor={`${formId}-edit-code`}>Sabit kayıt kodu</label>
                  <input
                    type="text"
                    id={`${formId}-edit-code`}
                    value={editingItem.code}
                    readOnly
                    disabled
                  />
                </div>

                <div>
                  <label htmlFor={`${formId}-edit-name`}>Kayıt adı</label>
                  <input
                    type="text"
                    id={`${formId}-edit-name`}
                    required
                    aria-invalid={mutationError?.category === 'VALIDATION' && !editName.trim()}
                    aria-describedby={mutationError ? `${formId}-error` : undefined}
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                  />
                </div>

                {activeCatalog === 'products' && (
                  <div>
                    <label htmlFor={`${formId}-edit-branch`}>Sigorta Branşı</label>
                    <select
                      id={`${formId}-edit-branch`}
                      value={editBranchId}
                      onChange={(e) => setEditBranchId(e.target.value)}
                    >
                      {selectable?.branches.map((br) => (
                        <option key={br.id} value={br.id}>
                          {br.name} ({br.code})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {activeCatalog === 'payment-methods' && (
                  <CatalogPaymentFields
                    id={`${formId}-payment`}
                    enabled={installments}
                    maximum={maximum}
                    onEnabled={setInstallments}
                    onMaximum={setMaximum}
                  />
                )}
                {activeCatalog === 'branches' && (
                  <p className="catalog-hint">
                    Veri sınıfı:{' '}
                    {editingItem.dataClassification === 'HEALTH'
                      ? 'Sağlık sigortası'
                      : editingItem.dataClassification === 'GENERAL'
                        ? 'Genel sigorta'
                        : 'Bilgi kullanılamıyor'}
                    .
                  </p>
                )}
                {activeCatalog === 'branches' && editingItem.canCorrectClassification && (
                  <Button
                    type="button"
                    variant="outline"
                    className="self-start"
                    onClick={() => {
                      setCorrectionReason('');
                      setMutationError(null);
                    }}
                  >
                    Veri sınıfını düzelt
                  </Button>
                )}
                {activeCatalog === 'branches' && vehicleDetailsOption}
              </fieldset>
            )}

            {mutationFeedback}

            <div className="catalog-dialog-actions">
              <Button
                variant="outline"
                type="button"
                disabled={mutationLocked}
                onClick={() => setEditingItem(null)}
              >
                Vazgeç
              </Button>
              <Button variant="default" type="submit" disabled={mutationLocked}>
                {submitting
                  ? 'Güncelleniyor...'
                  : correctionReason === null
                    ? 'Güncelle'
                    : 'Sağlık sigortası olarak kaydet'}
              </Button>
            </div>
          </form>
        </CatalogEditor>
      )}
      {deactivatingItem && (
        <CatalogEditor
          id={`${formId}-deactivate-heading`}
          title={reopening ? 'Şirketi yeniden aç' : 'Katalog kaydını pasifleştir'}
          subtitle={deactivatingItem.name}
          locked={mutationLocked}
          onDismiss={() => setDeactivatingItem(null)}
        >
          <form
            aria-labelledby={`${formId}-deactivate-heading`}
            onSubmit={(event) => {
              event.preventDefault();
              handleDeactivate(deactivatingItem);
            }}
          >
            <p>
              {reopening
                ? 'Şirket yeniden seçilebilir. Daha önce kapattığınız ürünler kapalı kalır.'
                : 'Bu kayıt yeni işlemlerde seçilemez. Bağlı kayıtların geçmişi korunur.'}
            </p>
            {mutationFeedback}
            <div className="catalog-dialog-actions">
              <Button
                type="button"
                variant="outline"
                disabled={mutationLocked}
                onClick={() => setDeactivatingItem(null)}
              >
                Vazgeç
              </Button>
              <Button
                type="submit"
                variant={reopening ? 'default' : 'danger'}
                disabled={mutationLocked}
              >
                {submitting ? 'Kaydediliyor…' : reopening ? 'Yeniden aç' : 'Pasifleştir'}
              </Button>
            </div>
          </form>
        </CatalogEditor>
      )}
    </div>
  );
};
