import { policyInstallmentRange } from '../../../shared/policy-payments';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  customerPoliciesReturn,
  customerPoliciesUrl,
} from '../customers/customer-history-navigation';
import { CustomerFormContext } from '../customers/CustomerFormContext';
import type { ApiResponse, PolicyDetailDto } from '../../../shared/types';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { parseAppError } from '../../App';
import { CustomerReadError, readCustomerResource } from '../customers/customer-resource';
import {
  policyFormCatalogsSchema,
  policyFormReceiptSchema,
  readPolicyDetail,
  type PolicyFormCatalogs,
} from './policy-read-schemas';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { policyMoney, policyStatusLabel } from './policy-display';
import { MONEY_INPUT_HELP } from '../../lib/monetary';
import {
  automaticPolicyProductHint,
  blankPolicyDraft,
  contractValues,
  matchingPolicyProducts,
  defaultPolicyEnd,
  policyPaymentChoices,
  NO_ACTIVE_POLICY_PRODUCT,
  policyChanges,
  policyDraft,
  premiumMinor,
  selectPolicyProduct,
  validatePolicy,
  type PolicyDraft,
} from './policy-form-model';
interface Attempt {
  url: string;
  method: 'POST' | 'PATCH';
  body: string;
  key: string;
}
export function PolicyForm({
  customer,
  policy,
  catalogs: initialCatalogs,
  onLockChange,
}: {
  customer: { id: string; displayName: string };
  policy?: PolicyDetailDto;
  catalogs: PolicyFormCatalogs;
  onLockChange?: (locked: boolean) => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const profileReturn = customerPoliciesReturn(location.state, customer.id);
  const openedForCustomer =
    !policy && new URLSearchParams(location.search).get('customerId') === customer.id;
  const profileUrl =
    profileReturn?.to ?? (openedForCustomer ? customerPoliciesUrl(customer.id) : undefined);
  const [draft, setDraft] = useState<PolicyDraft>(() => {
    if (policy) return policyDraft(policy);
    const next: PolicyDraft = {
      ...blankPolicyDraft,
      insurerId:
        initialCatalogs.insurers.find(
          (insurer) =>
            insurer.id === initialCatalogs.defaultInsurerId && insurer.status === 'ACTIVE',
        )?.id ?? '',
    };
    // A list with a single choice is no choice: fill it so nobody has to pick the only option.
    const branches = initialCatalogs.branches.filter((item) => item.status === 'ACTIVE');
    if (branches.length === 1) next.branchId = branches[0]!.id;
    if (next.insurerId && next.branchId)
      next.productId = selectPolicyProduct(matchingPolicyProducts(initialCatalogs, next));
    const methods = policyPaymentChoices(initialCatalogs.paymentMethods);
    if (methods.length === 1) next.paymentMethodId = methods[0]!.id;
    return next;
  });
  const [catalogs, setCatalogs] = useState(initialCatalogs);
  const [errors, setErrors] = useState<Partial<Record<keyof PolicyDraft, string>>>({});
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [blocked, setBlocked] = useState(false);
  const [pending, setPending] = useState<Attempt | null>(null),
    [needsRead, setNeedsRead] = useState(false),
    [needsComparison, setNeedsComparison] = useState(false);
  const [comparison, setComparison] = useState<PolicyDetailDto | null>(null);
  const generation = useRef(0),
    saving = useRef(false),
    confirmed = useRef<{ id: string; version: number; renewalPending: boolean } | null>(null);
  const readers = useRef(new Set<AbortController>());
  const locked = busy || blocked || !!pending || needsRead || needsComparison;
  useEffect(() => {
    onLockChange?.(locked);
  }, [locked, onLockChange]);
  useEffect(
    () => () => {
      generation.current++;
      for (const reader of readers.current) reader.abort();
      readers.current.clear();
    },
    [],
  );
  const endEdited = useRef(false);
  const payments = policyPaymentChoices(catalogs.paymentMethods, policy?.paymentMethodId);
  const method = payments.find((item) => item.id === draft.paymentMethodId);
  const range = method ? policyInstallmentRange(method.code, method.maxInstallments) : null;
  const branch = catalogs.branches.find((item) => item.id === draft.branchId);
  const products = matchingPolicyProducts(catalogs, draft);
  const automaticProduct =
    products.length === 1 ? products.find((product) => product.id === draft.productId) : undefined;
  const noProducts = !!draft.insurerId && !!draft.branchId && products.length === 0;
  const showProductSelect = !automaticProduct && (products.length > 0 || !!draft.productId);
  const productError = !showProductSelect ? errors.productId : undefined;
  const automaticHint = automaticProduct
    ? automaticPolicyProductHint(automaticProduct.name, branch?.name)
    : '';
  const productHint = noProducts ? NO_ACTIVE_POLICY_PRODUCT : (productError ?? automaticHint);
  const changed = policy ? policyChanges(draft, policy) : {};
  const catalogChanged = [
    'insurerId',
    'branchId',
    'productId',
    'paymentMethodId',
    'installmentCount',
  ].some((key) => key in changed);
  async function scopedRead<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    readers.current.add(controller);
    try {
      return await operation(controller.signal);
    } finally {
      readers.current.delete(controller);
    }
  }
  async function readback() {
    const target = confirmed.current;
    if (!target) return;
    const epoch = generation.current;
    setBusy(true);
    setError('');
    try {
      const current = await scopedRead((signal) => readPolicyDetail(target.id, signal));
      if (epoch !== generation.current) return;
      if (current.customerId !== customer.id || current.version < target.version)
        throw new CustomerReadError(502, 'INVALID_RESPONSE');
      void navigate(`/policies/${encodeURIComponent(current.id)}`, {
        replace: true,
        state: {
          ...location.state,
          policySaved: current.id,
          ...(openedForCustomer ? { policyCreated: current.id } : {}),
          renewalPending: target.renewalPending,
        },
      });
    } catch (cause) {
      if (epoch !== generation.current) return;
      const status =
        cause && typeof cause === 'object' && 'status' in cause ? cause.status : undefined;
      if (status === 401 || status === 403 || status === 404) setBlocked(true);
      setNeedsRead(true);
      setError(
        cause instanceof CustomerReadError && cause.code === 'INVALID_RESPONSE'
          ? 'Poliçe kaydedildi. Gelen detay doğrulanamadı. Kaydedilen poliçeyi yeniden okuyun.'
          : 'Poliçe kaydedildi. Yetkili detay okunamadı. Kaydedilen poliçeyi yeniden okuyun.',
      );
    } finally {
      if (epoch === generation.current) setBusy(false);
    }
  }
  async function send(attempt: Attempt) {
    if (saving.current || blocked || needsRead) return;
    saving.current = true;
    setBusy(true);
    setError('');
    const epoch = generation.current;
    try {
      const csrf = await scopedRead((signal) => getCsrfToken(signal));
      if (epoch !== generation.current) return;
      const result = await fetch(attempt.url, {
        method: attempt.method,
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'Idempotency-Key': attempt.key,
        },
        body: attempt.body,
      });
      if (epoch !== generation.current) return;
      if (result.status === 401) {
        parseAppError(401);
        setBlocked(true);
        setError('Oturum sona erdi. Yeniden giriş yapın.');
        return;
      }
      const envelope = (await result.json().catch(() => null)) as
        (ApiResponse<unknown> & { renewalPending?: boolean }) | null;
      if (epoch !== generation.current) return;
      if (!result.ok) {
        if (result.status === 403) invalidateCsrfToken();
        const info = parseAppError(
          result.status,
          envelope && !envelope.success ? envelope.error : null,
        );
        if (info.isRetryable || result.status === 429) throw new Error('UNCERTAIN');
        setPending(null);
        if (result.status === 409) {
          if (policy) {
            setNeedsComparison(true);
            setComparison(null);
            setError(
              'Poliçe değişti. Taslağınız korundu; güncel sözleşmeyi yükleyip karşılaştırın ve yeniden onaylayın.',
            );
          } else {
            setBlocked(true);
            setError(
              'Aynı sözleşme mevcut olabilir. Yeni kayıt gönderimi durduruldu; poliçe listesini kontrol edin.',
            );
          }
        } else {
          setError(info.message);
          if ([403, 404].includes(result.status)) setBlocked(true);
        }
        return;
      }
      const receipt = policyFormReceiptSchema.safeParse(
        envelope?.success === true ? envelope.data : undefined,
      );
      if (
        !receipt.success ||
        (policy && receipt.data.id !== policy.id) ||
        receipt.data.customerId !== customer.id
      )
        throw new Error('UNCERTAIN');
      setPending(null);
      confirmed.current = {
        id: receipt.data.id,
        version: receipt.data.version,
        renewalPending: envelope?.renewalPending === true,
      };
      setNeedsRead(true);
      await readback();
    } catch {
      if (epoch === generation.current) {
        setPending(attempt);
        setError('Poliçe kaydını doğrulayamadık. Sayfayı yenilemeden aynı kaydı yeniden deneyin.');
      }
    } finally {
      saving.current = false;
      if (epoch === generation.current) setBusy(false);
    }
  }
  async function compare() {
    if (!policy || busy) return;
    const epoch = generation.current;
    setBusy(true);
    try {
      const [fresh, choices] = await Promise.all([
        scopedRead((signal) => readPolicyDetail(policy.id, signal)),
        scopedRead((signal) =>
          readCustomerResource('/api/catalogs/selectable', signal, policyFormCatalogsSchema),
        ),
      ]);
      if (epoch !== generation.current) return;
      if (fresh.customerId !== customer.id || fresh.version < (comparison ?? policy).version)
        throw new Error('INVALID_COMPARISON');
      if (fresh.archivedAt || fresh.status !== 'ACTIVE') {
        setBlocked(true);
        setError(
          fresh.archivedAt
            ? 'Bu poliçe yalnız görüntülenebilir.'
            : 'Bu durumdaki poliçe düzenlenemez.',
        );
        return;
      }
      setComparison(fresh);
      setCatalogs(choices);
      setNeedsComparison(false);
      setErrors({});
      setError('');
    } catch (cause) {
      if (epoch === generation.current) {
        setError('Güncel sözleşme okunamadı veya erişim izniniz değişti. Yeni yazım yapılmadı.');
        const status =
          cause && typeof cause === 'object' && 'status' in cause ? cause.status : undefined;
        if ([401, 403, 404].includes(Number(status))) setBlocked(true);
      }
    } finally {
      if (epoch === generation.current) setBusy(false);
    }
  }
  const effective =
    policy && comparison
      ? ({
          ...policyDraft(comparison),
          ...Object.fromEntries(
            Object.entries(changed).map(([key, value]) => [
              key,
              key === 'installmentCount' ? (value?.toString() ?? '') : value,
            ]),
          ),
        } as PolicyDraft)
      : draft;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (locked || saving.current) return;
    const invalid = validatePolicy(effective, catalogs, !policy || catalogChanged);
    setErrors(invalid);
    setError('');
    if (Object.keys(invalid).length) return;
    if (policy && !Object.keys(changed).length) {
      setError('En az bir sözleşme bilgisini değiştirin.');
      return;
    }
    const body = policy
      ? { ...changed, expectedVersion: (comparison ?? policy).version }
      : { ...contractValues(draft), customerId: customer.id };
    void send({
      url: policy ? `/api/policies/${encodeURIComponent(policy.id)}` : '/api/policies',
      method: policy ? 'PATCH' : 'POST',
      key: crypto.randomUUID(),
      body: JSON.stringify(body),
    });
  }
  function change(key: keyof PolicyDraft, value: string) {
    if (key === 'endDate' && !policy) endEdited.current = !!value;
    const suggestEnd = key === 'startDate' && !policy && !endEdited.current;
    setDraft((previous) => {
      if (previous[key] === value) return previous;
      const next = { ...previous, [key]: value };
      if (suggestEnd) next.endDate = defaultPolicyEnd(value);
      if (key === 'insurerId' || key === 'branchId') {
        if (policy && policy.insurerId === next.insurerId && policy.branchId === next.branchId)
          next.productId = policy.productId;
        else next.productId = selectPolicyProduct(matchingPolicyProducts(catalogs, next));
      }
      if (
        key === 'paymentMethodId' &&
        (range?.min === 1 ||
          payments.some(
            (p) =>
              p.id === value &&
              (!p.supportsInstallments ||
                policyInstallmentRange(p.code, p.maxInstallments).min === 1),
          ))
      )
        next.installmentCount = '';
      return next;
    });
    if (key === 'insurerId' || key === 'branchId' || key === 'productId')
      setErrors((previous) => ({ ...previous, [key]: undefined, productId: undefined }));
  }
  const field = (key: keyof PolicyDraft, label: string, type = 'text', maxLength?: number) => (
    <div>
      <label htmlFor={`contract-${key}`}>{label}</label>
      <Input
        id={`contract-${key}`}
        type={type}
        inputMode={key === 'grossPremium' ? 'decimal' : undefined}
        value={draft[key]}
        maxLength={maxLength}
        aria-invalid={!!errors[key]}
        aria-describedby={
          errors[key]
            ? `contract-error-${key}`
            : key === 'grossPremium'
              ? 'contract-premium-help'
              : undefined
        }
        onChange={(event) => change(key, event.target.value)}
        onInput={type === 'date' ? (event) => change(key, event.currentTarget.value) : undefined}
      />
      {errors[key] && (
        <p id={`contract-error-${key}`} className="customer-field-error">
          {errors[key]}
        </p>
      )}
    </div>
  );
  function select(
    key: 'insurerId' | 'branchId' | 'productId' | 'paymentMethodId',
    label: string,
    options: ReadonlyArray<{ id: string; name: string; isDefault?: boolean }>,
  ) {
    const previous =
      key === 'insurerId'
        ? policy?.insurer
        : key === 'branchId'
          ? policy?.branch
          : key === 'productId'
            ? policy?.product
            : policy?.paymentMethod;
    const remembered = initialCatalogs[
      key === 'insurerId'
        ? 'insurers'
        : key === 'branchId'
          ? 'branches'
          : key === 'productId'
            ? 'products'
            : 'paymentMethods'
    ].find((x) => x.id === draft[key]);
    const showProductHint = key === 'branchId' && !!productHint;
    const description = [
      errors[key] && `contract-error-${key}`,
      showProductHint && 'contract-product-hint',
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <div>
        <label htmlFor={`contract-${key}`}>{label}</label>
        <select
          id={`contract-${key}`}
          value={draft[key]}
          aria-invalid={!!errors[key]}
          aria-describedby={description || undefined}
          onChange={(event) => change(key, event.target.value)}
        >
          <option value="">Seçin</option>
          {draft[key] && !options.some((x) => x.id === draft[key]) && (
            <option value={draft[key]}>
              {previous?.id === draft[key]
                ? `${previous.name} (Eski katalog kaydı)`
                : remembered
                  ? `${remembered.name} (Artık seçilemez)`
                  : 'Seçim artık kullanılamıyor'}
            </option>
          )}
          {options.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
              {item.isDefault ? ' (Varsayılan)' : ''}
            </option>
          ))}
        </select>
        {errors[key] && (
          <p id={`contract-error-${key}`} className="customer-field-error">
            {errors[key]}
          </p>
        )}
        {key === 'branchId' && (
          <p
            id="contract-product-hint"
            className={
              noProducts || productError
                ? 'customer-field-error'
                : showProductHint
                  ? 'mt-1.5 text-muted-foreground'
                  : undefined
            }
            role="status"
          >
            {productHint}
          </p>
        )}
      </div>
    );
  }
  const minor = premiumMinor(effective.grossPremium.trim());
  return (
    <>
      {error && (
        <p id="policy-form-error" role="alert">
          {error}
        </p>
      )}
      {busy && <p role="status">İşlem sürüyor…</p>}
      {pending && (
        <Button disabled={busy || blocked} variant="outline" onClick={() => void send(pending)}>
          Aynı işlemi yeniden dene
        </Button>
      )}
      {needsRead && (
        <Button
          disabled={busy}
          variant="outline"
          aria-describedby={error ? 'policy-form-error' : undefined}
          onClick={() => void readback()}
        >
          Kaydedilen poliçeyi yeniden oku
        </Button>
      )}
      {needsComparison && !blocked && (
        <Button disabled={busy} variant="outline" onClick={() => void compare()}>
          Güncel poliçeyi karşılaştır
        </Button>
      )}
      {!blocked && (
        <form
          className="customer-edit-form policy-contract-form"
          aria-label="Poliçe sözleşme formu"
          noValidate
          onSubmit={submit}
        >
          <p>
            <strong>{customer.displayName}</strong> ·{' '}
            {policy
              ? 'Müşteri bağlantısı değiştirilemez.'
              : 'Seçili müşteri için yeni sözleşme dönemi.'}
          </p>
          <CustomerFormContext customerId={customer.id} />
          <fieldset disabled={locked}>
            <Card>
              <CardHeader>
                <CardTitle>Sigorta ve ödeme</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="customer-form-grid">
                  {select(
                    'insurerId',
                    'Sigorta şirketi',
                    catalogs.insurers.filter((x) => x.status === 'ACTIVE'),
                  )}
                  {select(
                    'branchId',
                    'Branş',
                    catalogs.branches.filter((x) => x.status === 'ACTIVE'),
                  )}
                  {showProductSelect && select('productId', 'Ürün', products)}
                  {select('paymentMethodId', 'Ödeme yöntemi', payments)}
                  {method?.supportsInstallments ? (
                    range?.min === 1 ? (
                      <div>
                        <label htmlFor="contract-installmentCount">Taksit sayısı</label>
                        <select
                          id="contract-installmentCount"
                          value={draft.installmentCount}
                          onChange={(e) => change('installmentCount', e.target.value)}
                          aria-invalid={!!errors.installmentCount}
                        >
                          <option value="">Seçin</option>
                          {Array.from({ length: range.max }, (_, i) => i + 1).map((n) => (
                            <option key={n} value={n}>
                              {n} taksit
                            </option>
                          ))}
                        </select>
                        {errors.installmentCount && (
                          <p className="customer-field-error">{errors.installmentCount}</p>
                        )}
                      </div>
                    ) : (
                      field('installmentCount', 'Taksit sayısı', 'number')
                    )
                  ) : !method && policy?.installmentCount != null ? (
                    <p>
                      Mevcut taksit sayısı: {policy.installmentCount}. Yöntem katalogda seçilebilir
                      olmadığı için taksit bilgisi korunur.
                    </p>
                  ) : null}
                </div>
                {policy && (
                  <p className="customer-legacy-hint">
                    Seçilemeyen mevcut katalog değerleri kendiliğinden değiştirilmez. Katalog/taksit
                    seçimi değişirse bütün yeni kombinasyon seçilebilir olmalıdır.
                  </p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Sözleşme dönemi ve prim</CardTitle>
              </CardHeader>
              <CardContent>
                <p>
                  Her poliçe tek bir sözleşme dönemidir. Yenileme için eski dönemin üzerine
                  yazmayın; yeni poliçe oluşturun.
                </p>
                <div className="customer-form-grid">
                  {field('policyNumber', 'Poliçe numarası', 'text', 200)}
                  {field('startDate', 'Başlangıç tarihi', 'date')}
                  {field('endDate', 'Bitiş tarihi', 'date')}
                  {!policy && (
                    <p className="customer-legacy-hint">
                      Bitiş tarihi bir yıl sonrası olarak önerilir. Gerekirse değiştirebilirsiniz.
                    </p>
                  )}
                  {field('grossPremium', 'Brüt prim')}
                  {field('currency', 'Para birimi', 'text', 3)}
                  <div>
                    <span>Poliçe durumu</span>
                    <p>{policyStatusLabel[draft.status as keyof typeof policyStatusLabel]}</p>
                    <p className="customer-legacy-hint">
                      İptal ve hatalı kayıt işlemleri poliçe detayından yapılır.
                    </p>
                  </div>
                </div>
                <p id="contract-premium-help" className="customer-legacy-hint">
                  {MONEY_INPUT_HELP} Para birimi: TRY (Türk lirası); döviz poliçede USD veya EUR
                  yazın.
                </p>
              </CardContent>
            </Card>
          </fieldset>
          {comparison && (
            <aside className="company-contact-comparison" role="status">
              <strong>Sunucudan alınan karşılaştırma kaydı · sürüm {comparison.version}</strong>
              <dl className="customer-info-grid">
                {Object.entries(contractValues(policyDraft(comparison))).map(([key, value]) => (
                  <div key={key}>
                    <dt>
                      {
                        (
                          {
                            insurerId: 'Sigortacı kaydı',
                            branchId: 'Branş kaydı',
                            productId: 'Ürün kaydı',
                            paymentMethodId: 'Ödeme yöntemi kaydı',
                            policyNumber: 'Poliçe numarası',
                            startDate: 'Başlangıç',
                            endDate: 'Bitiş',
                            grossPremium: 'Brüt prim',
                            currency: 'Para birimi',
                            installmentCount: 'Taksit',
                            status: 'Durum',
                          } as Record<string, string>
                        )[key]
                      }
                    </dt>
                    <dd>
                      {key === 'insurerId'
                        ? comparison.insurer.name
                        : key === 'branchId'
                          ? comparison.branch.name
                          : key === 'productId'
                            ? comparison.product.name
                            : key === 'paymentMethodId'
                              ? comparison.paymentMethod.name
                              : (value ?? 'Belirtilmedi')}
                    </dd>
                  </div>
                ))}
              </dl>
              <p>
                Taslağınız korundu. Yalnız orijinal taslakta değiştirdiğiniz alanlar, bu
                karşılaştırma sürümüyle gönderilecek. Farkları inceleyerek yeniden onaylayın.
              </p>
            </aside>
          )}
          <aside className="company-contact-comparison" aria-label="Sözleşme özeti">
            <strong>Sözleşme özeti</strong>
            <p>
              {effective.policyNumber || 'Numara girilmedi'} ·{' '}
              {effective.startDate || 'Başlangıç girilmedi'} –{' '}
              {effective.endDate || 'Bitiş girilmedi'} ·{' '}
              {minor === null
                ? 'Prim girilmedi/geçersiz'
                : policyMoney(Number(minor), effective.currency)}
            </p>
          </aside>
          <div className="customer-form-actions">
            <Button type="submit" disabled={locked}>
              {policy
                ? comparison
                  ? 'Karşılaştırdım, değişiklikleri kaydet'
                  : 'Değişiklikleri kaydet'
                : 'Poliçeyi oluştur'}
            </Button>
            <Button asChild variant="outline">
              <Link
                to={
                  policy
                    ? `/policies/${encodeURIComponent(policy.id)}`
                    : (profileUrl ?? '/policies')
                }
                state={policy ? location.state : profileReturn?.state}
              >
                {profileUrl ? 'Vazgeç' : 'Poliçelere dön'}
              </Link>
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
