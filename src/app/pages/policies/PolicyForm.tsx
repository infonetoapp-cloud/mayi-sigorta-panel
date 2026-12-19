import { usePolicyFinance, policySaveLabel } from '../finance/PolicyFinanceFields';
import { istanbulDay } from '../renewals/renewal-deadline';
import { registrationInsurer } from '../customers/customer-creation';
import { policyInstallmentRange } from '../../../shared/policy-payments';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  customerPolicyFormReturn,
  renewalProfileReturn,
  customerPoliciesUrl,
} from '../customers/customer-history-navigation';
import { CustomerActivity } from '../customers/CustomerPresence';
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
import { UserRound } from 'lucide-react';
import { CustomerNumberGuard } from '../customers/CustomerNumberGuard';
import { PolicyCurrency, PolicyPeriodFields } from './PolicyEntryFields';
import { policyMoney, storedPolicyDate } from './policy-display';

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
}: {
  customer: { id: string; displayName: string };
  policy?: PolicyDetailDto;
  catalogs: PolicyFormCatalogs;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const profileReturn = customerPolicyFormReturn(location.state, customer.id);
  const renewalReturn = profileReturn
    ? undefined
    : renewalProfileReturn(location.state, customer.id);
  const openedForCustomer =
    !policy && new URLSearchParams(location.search).get('customerId') === customer.id;
  const profileUrl =
    profileReturn?.to ?? (openedForCustomer ? customerPoliciesUrl(customer.id) : undefined);
  const registrationCompany = openedForCustomer
    ? registrationInsurer(location.state, customer.id, 'policy')
    : undefined;
  const [draft, setDraft] = useState<PolicyDraft>(() => {
    if (policy) return policyDraft(policy);
    const today = istanbulDay();
    const next: PolicyDraft = {
      ...blankPolicyDraft,
      startDate: today,
      endDate: defaultPolicyEnd(today),
      insurerId:
        initialCatalogs.insurers.find(
          (insurer) =>
            insurer.id === (registrationCompany ?? initialCatalogs.defaultInsurerId) &&
            insurer.status === 'ACTIVE',
        )?.id ?? '',
    };
    // A list with a single choice is no choice: fill it so nobody has to pick the only option.
    const insurers = initialCatalogs.insurers.filter((item) => item.status === 'ACTIVE');
    if (!registrationCompany && !next.insurerId && insurers.length === 1)
      next.insurerId = insurers[0]!.id;
    const branches = initialCatalogs.branches.filter((item) => item.status === 'ACTIVE');
    if (branches.length === 1) next.branchId = branches[0]!.id;
    if (next.insurerId && next.branchId)
      next.productId = selectPolicyProduct(matchingPolicyProducts(initialCatalogs, next));
    const methods = policyPaymentChoices(initialCatalogs.paymentMethods);
    if (methods.length === 1) next.paymentMethodId = methods[0]!.id;
    return next;
  });
  const initialDraft = useRef(draft);
  const dirty = Object.keys(draft).some(
    (key) => draft[key as keyof PolicyDraft] !== initialDraft.current[key as keyof PolicyDraft],
  );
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
  useEffect(
    () => () => {
      generation.current++;
      for (const reader of readers.current) reader.abort();
      readers.current.clear();
    },
    [],
  );
  useEffect(() => {
    if (error) document.getElementById('policy-form-error')?.focus();
  }, [error]);
  const endEdited = useRef(false);
  const payments = policyPaymentChoices(catalogs.paymentMethods, policy?.paymentMethodId);
  const method = payments.find((item) => item.id === draft.paymentMethodId);
  const finance = usePolicyFinance(draft, method?.code);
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
          ? 'Poliçe kaydedildi. Bilgileri doğrulayamadık. “Kaydı kontrol et” ile tekrar bakın.'
          : 'Poliçe kaydedildi. Ayrıntılar yüklenemedi. “Kaydı kontrol et” ile tekrar bakın.',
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
        setError('Güncel poliçe yüklenemedi veya erişiminiz değişti. Değişiklikler kaydedilmedi.');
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
    if (Object.keys(invalid).length) {
      const fields = event.currentTarget.querySelectorAll<HTMLElement>('input, select');
      const first = Array.from(fields).find(
        (element) => invalid[element.id.slice('contract-'.length) as keyof PolicyDraft],
      );
      const target =
        first ?? (invalid.productId ? document.getElementById('contract-branchId') : null);
      target?.focus();
      return;
    }
    if (policy && !Object.keys(changed).length) {
      setError('En az bir sözleşme bilgisini değiştirin.');
      return;
    }
    if (!policy && !finance.validate()) return;
    const body = policy
      ? { ...changed, expectedVersion: (comparison ?? policy).version }
      : { ...contractValues(draft), customerId: customer.id, finance: finance.value };
    void send({
      url: policy ? `/api/policies/${encodeURIComponent(policy.id)}` : '/api/policies',
      method: policy ? 'PATCH' : 'POST',
      key: crypto.randomUUID(),
      body: JSON.stringify(body),
    });
  }
  function change(key: keyof PolicyDraft, value: string) {
    if (key === 'currency') finance.reset();
    if (key === 'paymentMethodId') finance.paymentChanged();
    if (key === 'endDate' && !policy) endEdited.current = !!value;
    const suggestEnd = key === 'startDate' && !policy && !endEdited.current;
    setDraft((previous) => {
      if (previous[key] === value) return previous;
      const next = { ...previous, [key]: value };
      if (suggestEnd) next.endDate = defaultPolicyEnd(value);
      if (key === 'insurerId' || key === 'branchId') {
        if (!policy && key === 'insurerId' && previous.insurerId) next.policyNumber = '';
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
    setErrors((previous) => {
      const next = { ...previous, [key]: undefined };
      if (key === 'insurerId' || key === 'branchId') next.productId = undefined;
      if (key === 'paymentMethodId') next.installmentCount = undefined;
      if (key === 'startDate') next.endDate = undefined;
      return next;
    });
  }
  const field = (key: keyof PolicyDraft, label: string, type = 'text', maxLength?: number) => (
    <div>
      <label htmlFor={`contract-${key}`}>{label}</label>
      <Input
        id={`contract-${key}`}
        type={type}
        inputMode={key === 'grossPremium' ? 'decimal' : undefined}
        value={draft[key]}
        required
        placeholder={key === 'grossPremium' ? 'Örn. 12.500,50' : undefined}
        autoComplete="off"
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
          required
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
      {!policy && (
        <CustomerNumberGuard
          dirty={!blocked && dirty}
          unresolved={!blocked && (busy || !!pending || needsRead)}
          protectSearch
          label="Poliçe"
          returnTarget={profileReturn ?? renewalReturn}
        />
      )}
      {error && (
        <p id="policy-form-error" tabIndex={-1} role="alert">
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
          Kaydı kontrol et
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
          <header className="policy-party">
            <div>
              <UserRound size={19} aria-hidden="true" />
              <strong>{customer.displayName}</strong>
            </div>
            <CustomerFormContext customerId={customer.id} />
          </header>
          <CustomerActivity customerId={customer.id} />
          {registrationCompany && !draft.insurerId && (
            <p role="status" className="policy-origin-note">
              Müşteri kaydındaki şirket kullanılamıyor. Poliçe için sigorta şirketi seçin.
            </p>
          )}
          {!policy && renewalReturn && (
            <p className="policy-origin-note">
              Bu poliçe ayrı kaydedilir. Mevcut yenileme kaydının durumu değişmez.
            </p>
          )}
          <fieldset disabled={locked} className="policy-entry-fields">
            <legend className="sr-only">Poliçe bilgileri</legend>
            <section>
              <h2>Poliçe ve dönem</h2>
              <div className="contract-grid">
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
              </div>
              <div className="contract-grid">
                {field('policyNumber', 'Poliçe numarası', 'text', 200)}
                <PolicyPeriodFields
                  prefix="contract"
                  draft={draft}
                  change={change}
                  errors={errors}
                  restoreYear={
                    policy
                      ? undefined
                      : () => {
                          change('endDate', defaultPolicyEnd(draft.startDate));
                          endEdited.current = false;
                        }
                  }
                />
              </div>
            </section>
            <section>
              <h2>Prim ve ödeme</h2>
              <div className="contract-grid">
                <div>
                  {field('grossPremium', 'Brüt prim', 'text', 64)}
                  <small id="contract-premium-help">12500 veya 12.500,50 yazabilirsiniz.</small>
                </div>
                <PolicyCurrency prefix="contract" draft={draft} errors={errors} change={change} />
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
                        aria-describedby={
                          errors.installmentCount ? 'contract-error-installmentCount' : undefined
                        }
                        required
                      >
                        <option value="">Seçin</option>
                        {Array.from({ length: range.max }, (_, i) => i + 1).map((n) => (
                          <option key={n} value={n}>
                            {n} taksit
                          </option>
                        ))}
                      </select>
                      {errors.installmentCount && (
                        <p id="contract-error-installmentCount" className="customer-field-error">
                          {errors.installmentCount}
                        </p>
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
              {!policy && finance.fields}
              {policy && (
                <p className="customer-legacy-hint">
                  Eski katalog değerleri siz değiştirene kadar korunur.
                </p>
              )}
            </section>
          </fieldset>
          {comparison && (
            <aside className="company-contact-comparison" role="status">
              <strong>Güncel poliçe · sürüm {comparison.version}</strong>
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
                Taslağınız duruyor. Güncel bilgileri kontrol edip tekrar onaylayın. Yalnızca sizin
                değiştirdiğiniz alanlar kaydedilecek.
              </p>
            </aside>
          )}
          <footer className="policy-review">
            <aside aria-label="Sözleşme özeti">
              <strong>
                {minor === null ? 'Brüt prim' : policyMoney(Number(minor), effective.currency)}
              </strong>
              <span>
                {[
                  effective.policyNumber.trim(),
                  effective.startDate && storedPolicyDate(effective.startDate),
                  effective.endDate && storedPolicyDate(effective.endDate),
                ]
                  .filter(Boolean)
                  .join(' · ') || 'Poliçe bilgilerini girin'}
              </span>
            </aside>
            <div className="customer-form-actions">
              <Button type="submit" disabled={locked}>
                {policy
                  ? comparison
                    ? 'Karşılaştırdım, değişiklikleri kaydet'
                    : 'Değişiklikleri kaydet'
                  : policySaveLabel(finance.value, 'Poliçeyi oluştur')}
              </Button>
              <Button asChild variant="outline">
                <Link
                  to={
                    policy
                      ? `/policies/${encodeURIComponent(policy.id)}`
                      : (renewalReturn?.to ?? profileUrl ?? '/policies')
                  }
                  state={policy ? location.state : (renewalReturn?.state ?? profileReturn?.state)}
                >
                  {profileUrl ? 'Vazgeç' : 'Poliçelere dön'}
                </Link>
              </Button>
            </div>
          </footer>
        </form>
      )}
    </>
  );
}
