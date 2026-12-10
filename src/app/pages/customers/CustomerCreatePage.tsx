import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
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
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { phoneProblem } from '../../../shared/phone';
import { customerListReadSchema } from './customer-read-schemas';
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
  next?: 'profile' | 'policy' | 'offer';
  body: string;
  key: string;
}
export default function CustomerCreatePage() {
  const navigate = useNavigate();
  const [type, setType] = useState<CustomerType>('INDIVIDUAL');
  const [draft, setDraft] = useState(initial);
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
          setInsurerError('Aktif sigorta şirketi yok. Katalogdan bir şirket eklenmesi gerekiyor.');
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setInsurerError('Sigorta şirketleri yüklenemedi. Yeniden deneyin.');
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
          value !== '' && !(key === 'insurerId' && value === defaultInsurer.current),
      ),
    frozen: busy || !!pending,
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
  const locked = busy || !!pending || blocked;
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
  async function send(current: Attempt) {
    if (saving.current || blocked) return;
    saving.current = true;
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
        setBlocked(!duplicateNumber && [403, 404, 409].includes(response.status));
        setError(
          duplicateNumber
            ? 'Bu sigorta şirketindeki müşteri no başka bir müşteride kayıtlı. Numarayı kontrol edin veya mevcut müşteri kaydını açın.'
            : response.status === 409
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
          : `/customers/${encodeURIComponent(envelope.data.id)}${current.next === 'offer' ? '?section=sales&offer=new' : ''}`,
        { replace: true, state: { customerCreated: true } },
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
  function submit(event: FormEvent) {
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
    if (!values.insurerId || !insurers.some((insurer) => insurer.id === values.insurerId))
      invalid.insurerId = 'Sigorta şirketi seçin.';
    if (!manualCustomerNumberSchema.safeParse(values.customerNumber).success)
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
      document.getElementById('new-' + Object.keys(invalid)[0])?.focus();
      return;
    }
    const body = JSON.stringify({
      type,
      ...(type === 'INDIVIDUAL'
        ? { firstName: values.firstName, lastName: values.lastName }
        : { companyTitle: values.companyTitle, taxNumber: values.taxNumber }),
      insurerNumber: { insurerId: values.insurerId, customerNumber: values.customerNumber },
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
      attempt.current?.body === body ? attempt.current : { body, key: crypto.randomUUID() };
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const next = submitter instanceof HTMLElement ? submitter.dataset.next : undefined;
    snapshot.next = next === 'policy' || next === 'offer' ? next : 'profile';
    attempt.current = snapshot;
    void send(snapshot);
  }
  function changeField(name: keyof Fields, value: string) {
    setDraft((previous) => ({ ...previous, [name]: value }));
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
          pattern={name === 'taxNumber' ? '[0-9]{10}' : undefined}
          spellCheck={name === 'taxNumber' || name === 'customerNumber' ? false : undefined}
          value={draft[name]}
          maxLength={maximum}
          aria-invalid={!!errors[name]}
          aria-describedby={errors[name] ? `error-${name}` : undefined}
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
    <div className="customer-modern">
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
        description="Bireysel veya kurumsal müşteri kaydını acentenizin ortak çalışma alanına ekleyin."
      />
      <Card>
        <CardHeader>
          <CardTitle>Müşteri bilgileri</CardTitle>
        </CardHeader>
        <CardContent>
          <form
            noValidate
            onSubmit={submit}
            className="customer-edit-form"
            aria-label="Yeni müşteri oluşturma"
          >
            <fieldset disabled={locked}>
              <legend className="sr-only">Müşteri bilgileri</legend>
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
              <div className="customer-form-grid">
                {type === 'INDIVIDUAL' ? (
                  <>
                    {field('firstName', 'Ad', 100)}
                    {field('lastName', 'Soyad', 100)}
                    {field('birthDate', 'Doğum tarihi', undefined, 'date')}
                    <CustomerOccupationField
                      value={draft.occupation}
                      onChange={(occupation) => setDraft((old) => ({ ...old, occupation }))}
                    />
                  </>
                ) : (
                  <>
                    {field('companyTitle', 'Şirket unvanı', 255)}
                    {field('taxNumber', 'Vergi no (zorunlu)', 10)}
                  </>
                )}
                <div>
                  <label htmlFor="new-insurerId">Sigorta şirketi (zorunlu)</label>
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
                {field('customerNumber', 'Şirket müşteri no (zorunlu)', 100)}
                <CustomerReferenceField
                  membershipId={draft.referenceMembershipId}
                  name={draft.referenceName}
                  onChange={(referenceMembershipId, referenceName) =>
                    setDraft((old) => ({ ...old, referenceMembershipId, referenceName }))
                  }
                />
                {field('email', 'E-posta', undefined, 'email')}
                {field('phone', 'Telefon', 50, 'tel')}
                {field('address', 'Adres', 1000)}
              </div>
            </fieldset>
            <PossibleDuplicates
              phone={draft.phone}
              name={
                type === 'COMPANY'
                  ? draft.companyTitle
                  : `${draft.firstName} ${draft.lastName}`.trim()
              }
            />
            <p className="customer-legacy-hint">
              Müşteri no, seçilen sigorta şirketinin verdiği numaradır; elle girilir, başındaki
              sıfırlar korunur. Kurumsal müşteride vergi no da zorunludur. Başka şirketlerin müşteri
              numaraları müşteri kartından eklenebilir. İletişim bilgileri isteğe bağlıdır. Serbest
              metin alanlarına kimlik, sağlık bilgisi veya parola yazmayın.
            </p>
            {error && <p role="alert">{error}</p>}
            {navigationMessage && (
              <p ref={navigationNotice} role="alert" tabIndex={-1}>
                {navigationMessage}
              </p>
            )}
            {busy && <p role="status">Kaydediliyor…</p>}
            <div className="customer-form-actions">
              <Button type="submit" disabled={locked}>
                Müşteriyi kaydet
              </Button>
              <Button type="submit" data-next="offer" variant="outline" disabled={locked}>
                Kaydet ve teklif tutarı gir
              </Button>
              <Button type="submit" data-next="policy" variant="outline" disabled={locked}>
                Kaydet ve poliçe ekle
              </Button>
              {pending && (
                <Button variant="outline" disabled={busy} onClick={() => void send(pending)}>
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

/**
 * Warns, without blocking, when a customer with the same phone or name already exists, so staff can
 * open the existing card instead of creating a second one.
 */
function PossibleDuplicates({ phone, name }: { phone: string; name: string }) {
  const [matches, setMatches] = useState<
    { id: string; displayName: string; phone?: string | null }[]
  >([]);
  const digits = phone.replace(/\D/g, '');
  const phoneTerm = digits.length >= 10 && !phoneProblem(phone) ? digits : '';
  const nameTerm = name.trim().length >= 5 && name.trim().includes(' ') ? name.trim() : '';
  useEffect(() => {
    if (!phoneTerm && !nameTerm) {
      setMatches([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void Promise.all(
        [phoneTerm, nameTerm].filter(Boolean).map((term) =>
          fetch('/api/customers?' + new URLSearchParams({ limit: '3', search: term }), {
            signal: controller.signal,
            cache: 'no-store',
          })
            .then((response) => (response.ok ? response.json() : null))
            .then((body: unknown) =>
              customerListReadSchema.safeParse((body as { data?: unknown })?.data),
            )
            .catch(() => null),
        ),
      ).then((results) => {
        if (controller.signal.aborted) return;
        const seen = new Map<string, { id: string; displayName: string; phone?: string | null }>();
        for (const result of results)
          if (result?.success)
            for (const item of result.data.items) if (!item.archivedAt) seen.set(item.id, item);
        setMatches([...seen.values()].slice(0, 3));
      });
    }, 500);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [phoneTerm, nameTerm]);
  if (!matches.length) return null;
  return (
    <div className="customer-duplicate-note" role="note">
      <strong>Bu müşteri zaten kayıtlı olabilir.</strong>
      <span>
        Aynı telefon veya adla kayıt bulundu. Aynı kişiyse yeni kayıt yerine mevcut kartı açın:
      </span>
      <ul>
        {matches.map((match) => (
          <li key={match.id}>
            <Link to={'/customers/' + encodeURIComponent(match.id)} target="_blank" rel="noopener">
              {match.displayName}
              {match.phone ? ` · ${match.phone}` : ''}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
