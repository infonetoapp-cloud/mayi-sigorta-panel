import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useCustomerListContext } from './customer-list-context';
import { useCan } from '../../access';
import { usePolicyAccess } from '../policies/use-policy-access';
import { z } from 'zod';
import { taxNumberSchema, manualCustomerNumberSchema } from '../../../shared/customer-registration';
import { istanbulToday, validBirthDate } from '../../../shared/customer-profile';
import { CustomerReferenceField } from './CustomerReferenceField';
import { CustomerOccupationField } from './CustomerOccupationField';
import type { ApiResponse, CustomerDto, CustomerType } from '../../../shared/types';
import { getCsrfToken, invalidateCsrfToken, parseAppError } from '../../App';
import { PageHeader } from '../../components/layout/PageContainer';
import { BackLink } from '../../components/layout/BackLink';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Card, CardContent } from '../../components/ui/card';
import { phoneProblem } from '../../../shared/phone';
import { CustomerMatches, useCustomerMatches } from './CustomerMatches';
import { NavigationDecision } from '../../components/layout/NavigationDecision';
import { registerQuotePopGuard } from '../today-work/quote-navigation';

const initial = {
  taxNumber: '',
  insurerId: '',
  customerNumber: '',
  birthDate: '',
  occupation: '',
  referenceName: '',
  referenceMembershipId: '',
  firstName: '',
  lastName: '',
  companyTitle: '',
  email: '',
  phone: '',
  address: '',
};
type Fields = typeof initial;
interface Attempt {
  insurerId: string;
  next?: 'profile' | 'policy' | 'tracking';
  body: string;
  key: string;
}
export default function CustomerCreatePage() {
  const canCreate = useCan('customer.create');
  if (canCreate) return <CustomerCreateForm />;
  return (
    <>
      <BackLink to="/customers">Müşteri listesine dön</BackLink>
      <PageHeader title="Yeni müşteri" />
      <p role="alert">Müşteri oluşturma yetkiniz yok.</p>
    </>
  );
}

function CustomerCreateForm() {
  const navigate = useNavigate();
  const list = useCustomerListContext();
  const phoneKey: unknown = useLocation().state?.phoneFromSearchKey;
  const [startingPhone] = useState(() => {
    const value =
      typeof phoneKey === 'string' ? list?.entries.get(phoneKey)?.filter.search : undefined;
    return value && value.length <= 50 && !phoneProblem(value) ? value : '';
  });
  const canReadQuote = useCan('quote.read');
  const canManageQuote = useCan('quote.manage');
  const canReadTask = useCan('task.read'),
    canCreateTask = useCan('task.create');
  const { create: canCreatePolicy } = usePolicyAccess();
  const [type, setType] = useState<CustomerType>('INDIVIDUAL');
  const [draft, setDraft] = useState({ ...initial, phone: startingPhone });
  const matches = useCustomerMatches(
    type === 'COMPANY'
      ? draft.companyTitle
      : draft.firstName.trim() && draft.lastName.trim()
        ? draft.firstName.trim() + ' ' + draft.lastName.trim()
        : '',
    draft.phone,
  );
  const [review, setReview] = useState<Attempt | null>(null);
  const [checking, setChecking] = useState(false);
  const optional = useRef<HTMLDetailsElement>(null);
  const [errors, setErrors] = useState<Partial<Fields>>({});
  const [insurers, setInsurers] = useState<{ id: string; name: string }[]>([]);
  const defaultInsurer = useRef('');
  const [insurerError, setInsurerError] = useState('');
  const [insurerLoad, setInsurerLoad] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setInsurerError('');
    void fetch('/api/catalogs/insurers', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        const result = (await response.json()) as ApiResponse<
          { id: string; name: string; isDefault?: boolean }[]
        >;
        if (controller.signal.aborted) return;
        if (!response.ok || !result.success || !Array.isArray(result.data))
          throw new Error('Insurers unavailable');
        setInsurers(result.data);
        // The agency's default insurer is the usual choice; prefill it but leave it changeable.
        const preferred = result.data.find((insurer) => insurer.isDefault)?.id;
        if (preferred) {
          defaultInsurer.current = preferred;
          setDraft((old) => (old.insurerId ? old : { ...old, insurerId: preferred }));
        }
        if (!result.data.length)
          setInsurerError('Aktif şirket yok. Müşteriyi şirket numarası olmadan kaydedebilirsiniz.');
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setInsurerError(
            'Şirketler yüklenemedi. Müşteriyi şirket numarası olmadan kaydedebilirsiniz.',
          );
      });
    return () => controller.abort();
  }, [insurerLoad]);

  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Attempt | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const [navigationMessage, setNavigationMessage] = useState('');
  const navigationNotice = useRef<HTMLParagraphElement>(null);
  const created = useRef(false);
  const navigationRisk = useRef({ dirty: false, frozen: false });
  navigationRisk.current = {
    dirty:
      type !== 'INDIVIDUAL' ||
      Object.entries(draft).some(
        ([key, value]) =>
          value !== '' &&
          !(key === 'insurerId' && value === defaultInsurer.current) &&
          !(key === 'phone' && value === startingPhone),
      ),
    frozen: checking || busy || !!pending,
  };
  const saving = useRef(false),
    generation = useRef(0),
    attempt = useRef<Attempt | null>(null);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const locked = checking || busy || !!pending || blocked;
  useEffect(() => {
    const index: unknown = history.state?.idx;
    let restoring = false;
    let confirmedPop = false;
    const frozen = () => saving.current || navigationRisk.current.frozen;
    const atRisk = () => !created.current && (navigationRisk.current.dirty || frozen());
    const attention = () => document.dispatchEvent(new Event('mayi-navigation-attention'));
    const hold = () => {
      setLeave(null);
      setNavigationMessage(
        'Kayıt isteği henüz sonuçlanmadı. Çift müşteri oluşturmamak için bu ekranda kalın; belirsiz sonuçta yalnız aynı kaydı yeniden deneyin.',
      );
      navigationNotice.current?.focus();
    };
    const click = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (
        !atRisk() ||
        !(link instanceof HTMLAnchorElement) ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        link.hasAttribute('download') ||
        (link.target && link.target !== '_self') ||
        link.href === location.href
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      attention();
      if (frozen()) return hold();
      const url = new URL(link.href);
      setLeave(() => () => {
        if (url.origin === location.origin) void navigate(url.pathname + url.search + url.hash);
        else location.assign(url.href);
      });
    };
    const pop = (event: PopStateEvent) => {
      if (confirmedPop) {
        confirmedPop = false;
        return;
      }
      if (restoring) {
        restoring = false;
        event.stopImmediatePropagation();
        return;
      }
      const next: unknown = event.state?.idx;
      if (
        !atRisk() ||
        !Number.isSafeInteger(index) ||
        !Number.isSafeInteger(next) ||
        next === index
      )
        return;
      // Reuse the early AuthShell boundary: Router never unmounts the frozen form.
      event.stopImmediatePropagation();
      restoring = true;
      history.go((index as number) - (next as number));
      attention();
      if (frozen()) return hold();
      setLeave(() => () => {
        confirmedPop = true;
        history.go((next as number) - (index as number));
      });
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (atRisk()) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    document.addEventListener('click', click, true);
    addEventListener('beforeunload', unload);
    const removePopGuard = registerQuotePopGuard(pop);
    return () => {
      document.removeEventListener('click', click, true);
      removeEventListener('beforeunload', unload);
      removePopGuard();
    };
  }, [navigate]);
  useEffect(() => {
    if (navigationMessage) navigationNotice.current?.focus();
  }, [navigationMessage]);
  useEffect(() => {
    if (Object.keys(errors)[0] === 'customerNumber' && errors.customerNumber && !locked)
      document.getElementById('new-customerNumber')?.focus();
  }, [errors, locked]);
  async function send(current: Attempt) {
    if (saving.current || blocked) return;
    saving.current = true;
    setReview(null);
    setNavigationMessage('');
    setBusy(true);
    setError('');
    const view = generation.current;
    try {
      const token = await getCsrfToken();
      if (view !== generation.current) return;
      const response = await fetch('/api/customers', {
        method: 'POST',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': token,
          'Idempotency-Key': current.key,
        },
        body: current.body,
      });
      if (view !== generation.current) return;
      if (response.status === 401) {
        parseAppError(401);
        setBlocked(true);
        setError('Oturum sona erdi. Yeniden giriş yapın.');
        return;
      }
      const envelope = (await response.json().catch(() => null)) as ApiResponse<CustomerDto> | null;
      if (view !== generation.current) return;
      if (!response.ok) {
        if (response.status === 403) invalidateCsrfToken();
        const info = parseAppError(
          response.status,
          envelope && !envelope.success ? envelope.error : null,
        );
        if (info.isRetryable || response.status === 429) throw new Error('UNCERTAIN');
        const duplicateNumber =
          response.status === 409 &&
          envelope &&
          !envelope.success &&
          envelope.error.code === 'DUPLICATE_EXTERNAL_REFERENCE';
        setPending(null);
        if (duplicateNumber) {
          attempt.current = null;
          setErrors({
            customerNumber:
              'Bu sigorta şirketindeki müşteri no başka bir müşteride kayıtlı. Şirketi ve numarayı kontrol edin.',
          });
          return;
        }
        setBlocked([403, 404, 409].includes(response.status));
        setError(
          response.status === 409
            ? 'Kayıt isteği çakıştı veya daha önce işlendi. Yeni kayıt göndermeden müşteri listesini kontrol edin.'
            : info.message,
        );
        attempt.current = null;
        return;
      }
      if (!envelope?.success || typeof envelope.data?.id !== 'string' || !envelope.data.id)
        throw new Error('UNCERTAIN');
      created.current = true;
      void navigate(
        current.next === 'policy'
          ? `/policies/new?customerId=${encodeURIComponent(envelope.data.id)}`
          : `/customers/${encodeURIComponent(envelope.data.id)}${current.next === 'tracking' ? '?tracking=new' : ''}`,
        {
          replace: true,
          state: {
            customerCreated: true,
            ...(current.next === 'policy'
              ? {
                  registration: {
                    customerId: envelope.data.id,
                    insurerId: current.insurerId,
                    destination: current.next,
                  },
                }
              : {}),
          },
        },
      );
    } catch {
      if (view !== generation.current) return;
      setPending(current);
      setError(
        'Kaydın tamamlandığı doğrulanamadı. Çift kayıt oluşturmamak için bilgiler kilitlendi; aynı isteği güvenle yeniden deneyin.',
      );
    } finally {
      saving.current = false;
      if (view === generation.current) setBusy(false);
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (locked) return;
    const values = Object.fromEntries(
      Object.entries(draft).map(([key, value]) => [key, value.trim()]),
    ) as Fields;
    const invalid: Partial<Fields> = {};
    if (type === 'INDIVIDUAL') {
      if (!values.firstName) invalid.firstName = 'Ad zorunludur.';
      else if (values.firstName.length > 100)
        invalid.firstName = 'Ad en fazla 100 karakter olabilir.';
      if (!values.lastName) invalid.lastName = 'Soyad zorunludur.';
      else if (values.lastName.length > 100)
        invalid.lastName = 'Soyad en fazla 100 karakter olabilir.';
    } else if (!values.companyTitle) invalid.companyTitle = 'Şirket unvanı zorunludur.';
    else if (values.companyTitle.length > 255)
      invalid.companyTitle = 'Unvan en fazla 255 karakter olabilir.';
    if (type === 'COMPANY' && !taxNumberSchema.safeParse(values.taxNumber).success)
      invalid.taxNumber = values.taxNumber
        ? 'Vergi no 10 rakamdan oluşmalıdır.'
        : 'Vergi no zorunludur.';
    if (
      values.customerNumber &&
      (!values.insurerId || !insurers.some((insurer) => insurer.id === values.insurerId))
    )
      invalid.insurerId = 'Sigorta şirketi seçin.';
    if (
      values.customerNumber &&
      !manualCustomerNumberSchema.safeParse(values.customerNumber).success
    )
      invalid.customerNumber = 'Geçerli bir müşteri no girin (en fazla 100 karakter).';
    if (values.email && !z.email().safeParse(values.email).success)
      invalid.email = 'Geçerli bir e-posta adresi girin.';
    if (values.phone.length > 50) invalid.phone = 'Telefon en fazla 50 karakter olabilir.';
    else if (phoneProblem(values.phone)) invalid.phone = phoneProblem(values.phone)!;
    if (values.address.length > 1000) invalid.address = 'Adres en fazla 1000 karakter olabilir.';
    if (
      type === 'INDIVIDUAL' &&
      values.birthDate &&
      (!validBirthDate(values.birthDate) || values.birthDate > istanbulToday())
    )
      invalid.birthDate = 'Geçerli, gelecekte olmayan bir doğum tarihi girin.';
    setErrors(invalid);
    setError('');
    if (Object.keys(invalid).length) {
      const first = document.getElementById('new-' + Object.keys(invalid)[0]);
      if (optional.current && first && optional.current.contains(first))
        optional.current.open = true;
      first?.focus();
      return;
    }
    const body = JSON.stringify({
      type,
      ...(type === 'INDIVIDUAL'
        ? { firstName: values.firstName, lastName: values.lastName }
        : { companyTitle: values.companyTitle, taxNumber: values.taxNumber }),
      ...(values.customerNumber
        ? { insurerNumber: { insurerId: values.insurerId, customerNumber: values.customerNumber } }
        : {}),
      email: values.email || null,
      phone: values.phone || null,
      address: values.address || null,
      ...(type === 'INDIVIDUAL' && values.birthDate ? { birthDate: values.birthDate } : {}),
      ...(type === 'INDIVIDUAL' && values.occupation ? { occupation: values.occupation } : {}),
      ...(values.referenceMembershipId
        ? { referenceMembershipId: values.referenceMembershipId }
        : {}),
      ...(values.referenceName ? { referenceName: values.referenceName } : {}),
    });
    const snapshot: Attempt =
      attempt.current?.body === body
        ? attempt.current
        : { body, insurerId: values.insurerId, key: crypto.randomUUID() };
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const next = submitter instanceof HTMLElement ? submitter.dataset.next : undefined;
    snapshot.next = next === 'policy' || next === 'tracking' ? next : 'profile';
    attempt.current = snapshot;
    // A quick Enter must not bypass the delayed lookup while typing.
    setReview(null);
    setChecking(true);
    const view = generation.current;
    const result = await matches.check();
    if (view !== generation.current) return;
    setChecking(false);
    setNavigationMessage('');
    if (!result) return;
    if (result.denied) {
      setError('Müşteri kontrolü için oturumunuzu ve görüntüleme yetkinizi kontrol edin.');
      return;
    }
    if (result.failed || result.matches.some((match) => match.sameName || match.samePhone)) {
      setReview(snapshot);
      return;
    }
    void send(snapshot);
  }
  function changeField(name: keyof Fields, value: string) {
    setDraft((previous) => ({ ...previous, [name]: value }));
    if (name === 'insurerId') setErrors((previous) => ({ ...previous, customerNumber: undefined }));
    setErrors((previous) => (previous[name] ? { ...previous, [name]: undefined } : previous));
  }
  const field = (name: keyof Fields, label: string, maximum?: number, inputType = 'text') => (
    <div className={name === 'address' ? 'customer-form-wide' : ''}>
      <label htmlFor={`new-${name}`}>{label}</label>
      {name === 'address' ? (
        <textarea
          id={`new-${name}`}
          rows={4}
          value={draft[name]}
          maxLength={maximum}
          aria-invalid={!!errors[name]}
          aria-describedby={errors[name] ? `error-${name}` : undefined}
          onChange={(event) => changeField(name, event.target.value)}
        />
      ) : (
        <Input
          id={`new-${name}`}
          type={inputType}
          name={name}
          max={inputType === 'date' ? istanbulToday() : undefined}
          autoComplete={
            name === 'birthDate'
              ? 'bday'
              : name === 'firstName'
                ? 'given-name'
                : name === 'lastName'
                  ? 'family-name'
                  : name === 'email'
                    ? 'email'
                    : name === 'phone'
                      ? 'tel'
                      : undefined
          }
          required={[
            'firstName',
            'lastName',
            'companyTitle',
            'taxNumber',
            'customerNumber',
          ].includes(name)}
          inputMode={name === 'taxNumber' ? 'numeric' : undefined}
          placeholder={name === 'phone' ? 'İsteğe bağlı' : undefined}
          pattern={name === 'taxNumber' ? '[0-9]{10}' : undefined}
          spellCheck={name === 'taxNumber' || name === 'customerNumber' ? false : undefined}
          value={draft[name]}
          maxLength={maximum}
          aria-invalid={!!errors[name]}
          aria-describedby={
            errors[name]
              ? `error-${name}`
              : name === 'customerNumber'
                ? 'customer-number-hint'
                : undefined
          }
          onInput={
            inputType === 'date'
              ? (event) => {
                  const value = event.currentTarget.value;
                  changeField(name, value);
                }
              : undefined
          }
          onChange={(event) => changeField(name, event.target.value)}
        />
      )}
      {errors[name] && (
        <p id={`error-${name}`} className="customer-field-error">
          {errors[name]}
        </p>
      )}
    </div>
  );
  return (
    <div className="customer-modern customer-create">
      {leave && (
        <NavigationDecision
          onStay={() => {
            setLeave(null);
            document
              .getElementById(type === 'INDIVIDUAL' ? 'new-firstName' : 'new-companyTitle')
              ?.focus();
          }}
        >
          <h2 id="navigation-decision-title">Kaydedilmemiş müşteri bilgileri var</h2>
          <p>
            Bu ekranda kalırsanız bilgileriniz korunur. Ayrılırsanız kaydedilmemiş taslak silinir.
          </p>
          <Button
            onClick={() => {
              setLeave(null);
              document
                .getElementById(type === 'INDIVIDUAL' ? 'new-firstName' : 'new-companyTitle')
                ?.focus();
            }}
          >
            Bu ekranda kal
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              if (saving.current || navigationRisk.current.frozen) return;
              leave();
              setLeave(null);
            }}
          >
            Taslağı bırak ve ayrıl
          </Button>
        </NavigationDecision>
      )}
      <BackLink to="/customers">Müşteri listesine dön</BackLink>
      <PageHeader
        title="Yeni müşteri"
        description="Ad veya telefon bilgisiyle acentedeki benzer kayıtları kontrol ederiz."
      />
      <Card>
        <CardContent>
          <form
            noValidate
            onSubmit={submit}
            onChangeCapture={() => setReview(null)}
            className="customer-edit-form"
            aria-label="Yeni müşteri oluşturma"
          >
            <fieldset disabled={locked}>
              <legend>Müşteri bilgileri</legend>
              <div className="customer-form-grid">
                <div>
                  <label htmlFor="new-type">Müşteri türü</label>
                  <select
                    id="new-type"
                    value={type}
                    onChange={(event) => {
                      setType(event.target.value as CustomerType);
                      setErrors({});
                    }}
                  >
                    <option value="INDIVIDUAL">Bireysel</option>
                    <option value="COMPANY">Kurumsal</option>
                  </select>
                </div>
                {field('phone', 'Telefon', 50, 'tel')}
                {type === 'INDIVIDUAL' ? (
                  <>
                    {field('firstName', 'Ad', 100)}
                    {field('lastName', 'Soyad', 100)}
                  </>
                ) : (
                  <>
                    {field('companyTitle', 'Şirket unvanı', 255)}
                    {field('taxNumber', 'Vergi no (zorunlu)', 10)}
                  </>
                )}
              </div>
            </fieldset>
            <CustomerMatches
              result={matches.result}
              reading={matches.reading}
              disabled={locked}
              review={review?.next}
              retry={() => {
                setReview(null);
                void matches.check();
              }}
              confirm={() => {
                if (review && !locked) void send(review);
              }}
            />
            <fieldset disabled={locked}>
              <legend>Sigorta şirketi bilgileri</legend>
              <div className="customer-form-grid">
                <div>
                  <label htmlFor="new-insurerId">Sigorta şirketi</label>
                  <select
                    id="new-insurerId"
                    name="insurerId"
                    required
                    value={draft.insurerId}
                    aria-invalid={!!errors.insurerId}
                    aria-describedby={errors.insurerId ? 'error-insurerId' : undefined}
                    onChange={(event) => changeField('insurerId', event.target.value)}
                  >
                    <option value="">Sigorta şirketi seçin</option>
                    {insurers.map((insurer) => (
                      <option key={insurer.id} value={insurer.id}>
                        {insurer.name}
                      </option>
                    ))}
                  </select>
                  {errors.insurerId && (
                    <p id="error-insurerId" className="customer-field-error">
                      {errors.insurerId}
                    </p>
                  )}
                  {insurerError && (
                    <p role="alert">
                      {insurerError}{' '}
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setInsurerLoad((v) => v + 1)}
                      >
                        Şirketleri yeniden yükle
                      </Button>
                    </p>
                  )}
                </div>
                {field('customerNumber', 'Şirket müşteri no (isteğe bağlı)', 100)}
              </div>
              <small id="customer-number-hint">
                Numara varsa başındaki sıfırlarla birlikte yazın. Daha sonra da ekleyebilirsiniz.
              </small>
            </fieldset>
            <details ref={optional} className="customer-extra">
              <summary>
                Ek bilgiler <span>İsteğe bağlı</span>
              </summary>
              <fieldset disabled={locked}>
                <legend className="sr-only">Ek müşteri bilgileri</legend>
                <div className="customer-form-grid">
                  {type === 'INDIVIDUAL' && (
                    <>
                      {field('birthDate', 'Doğum tarihi', undefined, 'date')}
                      <CustomerOccupationField
                        value={draft.occupation}
                        onChange={(occupation) => setDraft((old) => ({ ...old, occupation }))}
                      />
                    </>
                  )}
                  <CustomerReferenceField
                    membershipId={draft.referenceMembershipId}
                    name={draft.referenceName}
                    onChange={(referenceMembershipId, referenceName) =>
                      setDraft((old) => ({ ...old, referenceMembershipId, referenceName }))
                    }
                  />
                  {field('email', 'E-posta', undefined, 'email')}
                  {field('address', 'Adres', 1000)}
                </div>
                <small>
                  Serbest metin alanlarına kimlik numarası, sağlık bilgisi veya parola yazmayın.
                </small>
              </fieldset>
            </details>
            {error && <p role="alert">{error}</p>}
            {navigationMessage && (
              <p ref={navigationNotice} role="alert" tabIndex={-1}>
                {navigationMessage}
              </p>
            )}
            {busy && <p role="status">Kaydediliyor…</p>}
            <div className="customer-form-actions">
              {review ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => document.getElementById('customer-match-review')?.focus()}
                >
                  Kayıt kontrolüne dön
                </Button>
              ) : (
                !pending && (
                  <>
                    <Button type="submit" disabled={locked}>
                      Müşteriyi kaydet
                    </Button>
                    {canReadQuote && canManageQuote && canReadTask && canCreateTask && (
                      <Button
                        type="submit"
                        data-next="tracking"
                        variant="outline"
                        disabled={locked}
                      >
                        Kaydet ve vade takibi ekle
                      </Button>
                    )}
                    {canCreatePolicy && (
                      <Button type="submit" data-next="policy" variant="outline" disabled={locked}>
                        Kaydet ve poliçe ekle
                      </Button>
                    )}
                  </>
                )
              )}
              {pending && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void send(pending)}
                >
                  Aynı kaydı güvenle yeniden dene
                </Button>
              )}
              <Button asChild variant="ghost">
                <Link to="/customers">Vazgeç ve listeye dön</Link>
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
