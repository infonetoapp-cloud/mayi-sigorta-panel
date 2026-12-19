import {
  usePolicyFinance,
  PolicyFinanceReview,
  policySaveLabel,
} from '../finance/PolicyFinanceFields';
import type { PolicyFinance } from '../../../shared/finance';
import { istanbulDay } from '../renewals/renewal-deadline';
import { vehicleLabel } from '../../../shared/vehicles';
import { PolicyCurrency, PolicyPeriodFields } from '../policies/PolicyEntryFields';
import { policyInstallmentRange } from '../../../shared/policy-payments';
import { useEffect, useRef, useState } from 'react';
import type { PolicyDetailDto, SelectableCatalogsDto, TodayTaskDto } from '../../../shared/types';
import { Button } from '../../components/ui/button';
import { parseMoneyInput, MONEY_INPUT_HELP, moneyEcho } from '../../lib/monetary';
import { readCustomerResource } from '../customers/customer-resource';
import { NavigationDecision } from '../../components/layout/NavigationDecision';
import {
  automaticPolicyProductHint,
  blankPolicyDraft,
  matchingPolicyProducts,
  defaultPolicyEnd,
  policyPaymentChoices,
  policyPaymentFromQuote,
  NO_ACTIVE_POLICY_PRODUCT,
  premiumInput,
  premiumMinor,
  selectPolicyProduct,
  validatePolicy,
  type PolicyDraft,
} from '../policies/policy-form-model';
import { policyMoney, policyDate } from '../policies/policy-display';
import { exactQuoteUrl } from './quote-model';
import type { QuoteRecord } from './quote-model';
import { eligibleWonQuote, type SelectedWonQuote } from './won-quote';
import type { WonPriceOption } from '../../../shared/renewal-won-price';
import {
  priceDifferences,
  priceOptionKey,
  useWonPriceOptions,
  WonPriceChoices,
  WonPriceOptionStatus,
} from './won-price-options';
export interface CreatePolicySnapshot {
  finance?: PolicyFinance;
  customerId: string;
  insurerId: string;
  branchId: string;
  productId: string;
  paymentMethodId: string;
  assigneeMembershipId?: string;
  policyNumber: string;
  startDate: string;
  endDate: string;
  grossPremium: string;
  currency: string;
  installmentCount: number | null;
  status: 'ACTIVE';
}
export interface CreateReview {
  sourceVehicle?: { vehicleId: string; vehicleVersion: number };
  policy: CreatePolicySnapshot;
  agencyId: string;
  quote?: SelectedWonQuote;
  price?: WonPriceOption;
  noQuoteReason?: string;
  differenceReasonCode?: string;
}
const reasons = {
  PREMIUM_CHANGED: 'Düzenlenen poliçenin primi farklı',
  CURRENCY_CHANGED: 'Poliçenin para birimi farklı',
  PRODUCT_CHANGED: 'Ürün veya teminat değişti',
  PERIOD_CHANGED: 'Poliçe dönemi değişti',
  FINAL_POLICY_CHANGED: 'Düzenlenen poliçede birden fazla bilgi değişti',
};
export function useOfferDraftExit(fromOffer: boolean, locked: boolean, close: () => void) {
  const edited = useRef(false);
  const [asking, setAsking] = useState(false);
  function leave() {
    if (locked) return;
    edited.current = false;
    setAsking(false);
    close();
  }
  return {
    markEdited: () => {
      edited.current = fromOffer;
    },
    requestExit: () => {
      if (locked) return;
      if (fromOffer && edited.current) setAsking(true);
      else leave();
    },
    prompt: asking && (
      <NavigationDecision onStay={() => setAsking(false)}>
        <h2 id="navigation-decision-title">Poliçe taslağı açık</h2>
        <p>Teklif kaydı korunur. Ayrılırsanız poliçeye yazdığınız bilgiler silinir.</p>
        <div className="customer-form-actions">
          <Button type="button" onClick={() => setAsking(false)}>
            Forma dön
          </Button>
          <Button type="button" variant="outline" disabled={locked} onClick={leave}>
            Taslağı bırak ve ayrıl
          </Button>
        </div>
      </NavigationDecision>
    ),
  };
}
export function WonCreatePolicyForm({
  task,
  disabled,
  masked,
  onBusy,
  onSubmit,
  rejectedPrice,
  newBusiness,
  sourcePolicyId,
  useSourceDefaults = true,
  preferredPriceRevisionId,
  onEdit,
  suggestedStartDate,
}: {
  task: Pick<TodayTaskDto, 'customerId' | 'customerDisplayName' | 'assigneeMembershipId'> & {
    renewalId?: string;
  };
  disabled: boolean;
  masked: boolean;
  onBusy: (busy: boolean) => void;
  onSubmit: (review: CreateReview) => void;
  rejectedPrice: number;
  newBusiness?: { caseId: string; branchId: string; tracking?: boolean };
  sourcePolicyId?: string;
  useSourceDefaults?: boolean;
  /** Chosen on the offer table: skip the choice step when that price is offered. */
  preferredPriceRevisionId?: string;
  onEdit?: () => void;
  /** The renewed policy's end date; the new policy normally starts that day. */
  suggestedStartDate?: string;
}) {
  const directRenewal = Boolean(
    !preferredPriceRevisionId &&
    ((sourcePolicyId && useSourceDefaults && !newBusiness) || newBusiness?.tracking),
  );
  const prices = useWonPriceOptions(
    masked || directRenewal ? undefined : task.renewalId,
    masked || directRenewal ? undefined : newBusiness?.caseId,
  );
  const [sourcePolicy, setSourcePolicy] = useState<PolicyDetailDto | null>(null);
  const [draft, setDraft] = useState<PolicyDraft>({
      ...blankPolicyDraft,
      branchId: newBusiness?.branchId ?? '',
    }),
    [catalogs, setCatalogs] = useState<SelectableCatalogsDto | null>(null),
    [quoteCursor, setQuoteCursor] = useState<string | null>(null),
    [quoteNext, setQuoteNext] = useState<string | null>(null),
    [quotes, setQuotes] = useState<QuoteRecord[]>([]),
    [selected, setSelected] = useState(''),
    [noQuoteReason, setNoQuoteReason] = useState(
      newBusiness?.tracking && directRenewal ? 'Vade takibinden doğrudan poliçe kaydı' : '',
    ),
    [quote, setQuote] = useState<SelectedWonQuote | null>(null),
    [price, setPrice] = useState<WonPriceOption | null>(null),
    [reason, setReason] = useState(''),
    [step, setStep] = useState(0),
    [review, setReview] = useState<CreateReview | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const endEdited = useRef(false);
  const epoch = useRef(0),
    lock = useRef(false),
    controllers = useRef(new Set<AbortController>()),
    heading = useRef<HTMLHeadingElement>(null),
    errorBox = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!rejectedPrice) return;
    setSelected('');
    setReview(null);
    setStep(0);
    prices.reload();
  }, [rejectedPrice]);
  useEffect(
    () => () => {
      epoch.current++;
      lock.current = false;
      for (const c of controllers.current) c.abort();
    },
    [],
  );
  useEffect(() => onBusy(busy), [busy, onBusy]);
  useEffect(() => {
    if (step === 1 && price) {
      const target = document.getElementById(
        products.length > 1 && !draft.productId ? 'issue-productId' : 'issue-policyNumber',
      );
      if (target) {
        target.focus();
        return;
      }
    }
    heading.current?.focus();
  }, [step]);
  useEffect(() => {
    if (error) errorBox.current?.focus();
  }, [error]);
  useEffect(() => {
    if (disabled) {
      setReview(null);
      setStep((previous) => (previous === 2 ? 1 : previous));
    }
  }, [disabled]);
  async function work(fn: (signal: AbortSignal) => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    const c = new AbortController(),
      e = epoch.current;
    controllers.current.add(c);
    try {
      await fn(c.signal);
    } catch {
      if (e === epoch.current && !c.signal.aborted) {
        setStep((previous) => (previous === 2 ? 1 : previous));
        setError('Bilgiler doğrulanamadı. Taslağınız korundu; yeniden deneyin.');
      }
    } finally {
      controllers.current.delete(c);
      if (e === epoch.current) {
        lock.current = false;
        setBusy(false);
      }
    }
  }
  async function readCatalogs(signal: AbortSignal) {
    const c = await readCustomerResource<SelectableCatalogsDto>('/api/catalogs/selectable', signal);
    if (
      !['insurers', 'branches', 'products', 'paymentMethods'].every((k) =>
        Array.isArray(c[k as keyof SelectableCatalogsDto]),
      )
    )
      throw Error('INVALID_CATALOG');
    return c;
  }
  async function readQuotes(
    signal: AbortSignal,
    selection?: SelectedWonQuote,
    cursor?: string | null,
  ) {
    if (!task.renewalId) throw Error('MISSING_RENEWAL');
    const root = `/api/renewals/${encodeURIComponent(task.renewalId)}/quotes`;
    const h = await readCustomerResource<{ quotes: QuoteRecord[]; nextCursor?: string | null }>(
      selection
        ? exactQuoteUrl(root, selection.quoteId, selection.version.id)
        : cursor
          ? `${root}?cursor=${encodeURIComponent(cursor)}`
          : root,
      signal,
    );
    if (!Array.isArray(h.quotes) || new Set(h.quotes.map((q) => q.id)).size !== h.quotes.length)
      throw Error('INVALID_QUOTES');
    return h;
  }
  async function loadSourcePolicy(signal: AbortSignal) {
    if (!sourcePolicyId) return;
    const source = await readCustomerResource<PolicyDetailDto>(
      `/api/policies/${encodeURIComponent(sourcePolicyId)}`,
      signal,
    );
    if (
      source.id !== sourcePolicyId ||
      source.customerId !== task.customerId ||
      source.status !== 'ACTIVE' ||
      source.archivedAt
    )
      throw new Error('INVALID_SOURCE_POLICY');
    setSourcePolicy(source);
  }
  useEffect(() => {
    void work(async (signal) => {
      const [catalogResult, quoteResult, sourceResult] = await Promise.allSettled([
        readCatalogs(signal),
        newBusiness || directRenewal ? null : readQuotes(signal),
        loadSourcePolicy(signal),
      ]);
      if (signal.aborted) return;
      if (catalogResult.status === 'fulfilled') setCatalogs(catalogResult.value);
      else throw catalogResult.reason;
      if (sourceResult.status === 'rejected') {
        setError('Yenilenecek poliçe okunamadı. Poliçe bilgilerini yeniden yükleyin.');
        return;
      }
      if (quoteResult.status === 'rejected') {
        setError(
          'Kayıtlı teklifler okunamadı. Teklif seçimini tekrar yükleyebilir veya teklif kaydı olmadan devam edebilirsiniz.',
        );
      } else if (quoteResult.value) {
        setQuotes(quoteResult.value.quotes);
        setQuoteCursor(null);
        setQuoteNext(quoteResult.value.nextCursor ?? null);
      }
    });
  }, []);
  function change(key: keyof PolicyDraft, value: string) {
    if (key === 'currency') finance.reset();
    if (key === 'paymentMethodId') finance.paymentChanged();
    onEdit?.();
    if (key === 'endDate') endEdited.current = !!value;
    const suggestEnd = key === 'startDate' && !endEdited.current;
    setDraft((d) => {
      if (d[key] === value) return d;
      const next = { ...d, [key]: value };
      if (suggestEnd) next.endDate = defaultPolicyEnd(value);
      if (catalogs && (key === 'insurerId' || key === 'branchId'))
        next.productId = selectPolicyProduct(matchingPolicyProducts(catalogs, next));
      if (directRenewal && sourcePolicy && (key === 'insurerId' || key === 'branchId')) {
        // Neither the previous insurer's number nor an edited number belongs to another risk.
        next.policyNumber =
          next.insurerId === sourcePolicy.insurerId && next.branchId === sourcePolicy.branchId
            ? sourcePolicy.policyNumber
            : '';
      }
      if (key === 'paymentMethodId') next.installmentCount = '';
      return next;
    });
    setReview(null);
    setError('');
  }
  function differences() {
    if (price)
      return priceDifferences(price, {
        premium: premiumMinor(draft.grossPremium),
        currency: draft.currency,
        startDate: draft.startDate,
        endDate: draft.endDate,
      });
    if (!quote) return [];
    const v = quote.version;
    return [
      draft.productId !== v.product_id ? 'Ürün' : null,
      premiumMinor(draft.grossPremium) !== BigInt(v.gross_premium_minor) ? 'Prim' : null,
      draft.currency !== v.currency ? 'Para birimi' : null,
      draft.startDate !== v.start_date || draft.endDate !== v.end_date ? 'Poliçe dönemi' : null,
    ].filter(Boolean);
  }
  function snapshot(c: SelectableCatalogsDto): CreateReview | null {
    if (sourcePolicy?.vehicle && draft.branchId !== sourcePolicy.branchId) {
      setError(
        'Araç yenilemesinde önceki poliçenin branşını seçin. Farklı branş için ayrı poliçe ekleyin.',
      );
      return null;
    }
    if (draft.installmentCount && Number(draft.installmentCount) > 9) {
      setError('Taksit sayısını seçenekler arasından seçin.');
      return null;
    }
    const errors = validatePolicy(draft, c, true);
    if (Object.keys(errors).length) {
      setError(Object.values(errors).join(' '));
      const first = Object.keys(errors)[0];
      document
        .getElementById('issue-' + (first === 'installmentCount' ? 'installments' : first))
        ?.focus();
      return null;
    }
    if (!finance.validate()) return null;
    if (differences().length && !reason) {
      setError('Teklif ile poliçe arasındaki farkın nedenini seçin.');
      return null;
    }
    const rows = [
      c.insurers.find((r) => r.id === draft.insurerId)!,
      c.branches.find((r) => r.id === draft.branchId)!,
      c.products.find((r) => r.id === draft.productId)!,
      c.paymentMethods.find((r) => r.id === draft.paymentMethodId)!,
    ];
    if (new Set(rows.map((r) => r.agencyId)).size !== 1) throw Error('CATALOG_MISMATCH');
    return {
      agencyId: rows[0]!.agencyId,
      ...(sourcePolicy?.vehicle
        ? {
            sourceVehicle: {
              vehicleId: sourcePolicy.vehicle.vehicleId,
              vehicleVersion: sourcePolicy.vehicle.vehicleVersion,
            },
          }
        : {}),
      policy: {
        customerId: task.customerId,
        ...(finance.value ? { finance: finance.value } : {}),
        insurerId: draft.insurerId,
        branchId: draft.branchId,
        productId: draft.productId,
        paymentMethodId: draft.paymentMethodId,
        ...((!sourcePolicyId || !useSourceDefaults) && task.assigneeMembershipId
          ? { assigneeMembershipId: task.assigneeMembershipId }
          : {}),
        policyNumber: draft.policyNumber.trim(),
        startDate: draft.startDate,
        endDate: draft.endDate,
        grossPremium: parseMoneyInput(draft.grossPremium)!.canonical,
        currency: draft.currency,
        installmentCount: draft.installmentCount ? Number(draft.installmentCount) : null,
        status: 'ACTIVE',
      },
      ...(quote ? { quote: structuredClone(quote) } : {}),
      ...(price ? { price: structuredClone(price) } : {}),
      ...(newBusiness && selected === 'NONE' ? { noQuoteReason: noQuoteReason.trim() } : {}),
      ...(differences().length ? { differenceReasonCode: reason } : {}),
    };
  }
  function signature(c: SelectableCatalogsDto) {
    return JSON.stringify([
      c.insurers.find((r) => r.id === draft.insurerId),
      c.branches.find((r) => r.id === draft.branchId),
      c.products.find((r) => r.id === draft.productId),
      c.paymentMethods.find((r) => r.id === draft.paymentMethodId),
    ]);
  }
  const [reviewSignature, setReviewSignature] = useState('');
  const payments = policyPaymentChoices(catalogs?.paymentMethods ?? []);
  const method = payments.find((r) => r.id === draft.paymentMethodId);
  const finance = usePolicyFinance(draft, method?.code, onEdit);
  const range = method ? policyInstallmentRange(method.code, method.maxInstallments) : null;
  const blocked = disabled || busy;
  const products = catalogs ? matchingPolicyProducts(catalogs, draft) : [];
  const branch = catalogs?.branches.find((row) => row.id === draft.branchId);
  const noProducts = !!draft.insurerId && !!draft.branchId && products.length === 0;
  const productHint = noProducts
    ? NO_ACTIVE_POLICY_PRODUCT
    : products.length === 1 && products[0]?.id === draft.productId
      ? automaticPolicyProductHint(products[0].name, branch?.name)
      : '';
  const options = quotes.map(eligibleWonQuote).filter((q) => q !== null);
  function next(choice = selected) {
    const selected = choice;
    if (!catalogs) {
      setError(
        'Şirket ve ödeme seçenekleri yüklenemedi. Kayıtlı teklifleri yenileyip tekrar deneyin.',
      );
      return;
    }
    if (!selected) {
      setError('Kullanılacak teklifi veya teklif kaydı olmadan devam seçeneğini seçin.');
      return;
    }
    if (newBusiness && selected === 'NONE' && !noQuoteReason.trim()) {
      setError('Teklif kaydı olmadan devam etme nedeninizi yazın.');
      return;
    }
    const q = options.find((q) => q.version.id === selected) ?? null;
    const chosenPrice =
      prices.options.find((candidate) => priceOptionKey(candidate) === selected) ?? null;
    if (selected !== 'NONE' && !q && !chosenPrice) {
      setError('Bu teklif artık geçerli değil. Kayıtlı teklifleri yenileyin.');
      return;
    }
    if (chosenPrice && !matchingPolicyProducts(catalogs, chosenPrice).length) {
      setError(
        `${NO_ACTIVE_POLICY_PRODUCT} Kataloglar → Ürünler bölümünde eşleşmeyi ekleyin, ardından poliçe seçeneklerini yenileyin.`,
      );
      return;
    }
    const switched =
      q?.version.id !== quote?.version.id ||
      chosenPrice?.source.revisionId !== price?.source.revisionId;
    if (switched && (q || chosenPrice?.endDate || quote || price?.endDate)) {
      endEdited.current = !!(q?.version.end_date ?? chosenPrice?.endDate);
    }
    setQuote(q);
    setPrice(chosenPrice);
    if (switched) {
      finance.reset();
      setReason('');
    }
    setError('');
    setDraft((d) => {
      const next = { ...d };
      if (selected === 'NONE' && !next.insurerId) {
        if (sourcePolicy && useSourceDefaults) {
          next.insurerId = catalogs.insurers.some(
            (row) => row.id === sourcePolicy.insurerId && row.status === 'ACTIVE',
          )
            ? sourcePolicy.insurerId
            : '';
          next.branchId = sourcePolicy.branchId;
          next.productId = sourcePolicy.productId;
          if (next.insurerId && next.insurerId === sourcePolicy.insurerId)
            next.policyNumber = sourcePolicy.policyNumber;
        }
        next.insurerId ||=
          catalogs.insurers.find(
            (insurer) => insurer.id === catalogs.defaultInsurerId && insurer.status === 'ACTIVE',
          )?.id ?? '';
      } else if (q && q.version.id !== quote?.version.id) {
        const v = q.version;
        Object.assign(next, {
          insurerId: v.insurer_id,
          branchId: v.branch_id,
          productId: v.product_id,
          ...policyPaymentFromQuote(
            catalogs.paymentMethods,
            v.payment_method_id,
            v.installment_count,
          ),
          startDate: v.start_date,
          endDate: v.end_date,
          grossPremium: premiumInput(v.gross_premium_minor),
          currency: v.currency,
        });
      } else if (chosenPrice && priceOptionKey(chosenPrice) !== (price && priceOptionKey(price))) {
        Object.assign(next, {
          insurerId: chosenPrice.insurerId,
          branchId: chosenPrice.branchId,
          grossPremium: premiumInput(chosenPrice.amountMinor),
          currency: chosenPrice.currency,
          startDate: chosenPrice.startDate ?? (quote || price?.startDate ? '' : d.startDate),
          endDate:
            chosenPrice.endDate ??
            (chosenPrice.startDate
              ? defaultPolicyEnd(chosenPrice.startDate)
              : quote || price?.endDate
                ? ''
                : d.endDate),
          ...(quote ? { paymentMethodId: '', installmentCount: '' } : {}),
        });
      }
      // With a single payment method there is nothing to choose.
      const onlyPayment = policyPaymentChoices(catalogs.paymentMethods);
      if (!next.paymentMethodId && onlyPayment.length === 1)
        next.paymentMethodId = onlyPayment[0]!.id;
      // A renewal normally starts the day the old policy ends; the employee can still change it.
      const proposed =
        suggestedStartDate ?? (newBusiness?.tracking && directRenewal ? istanbulDay() : undefined);
      if (!next.startDate && proposed && /^\d{4}-\d{2}-\d{2}$/.test(proposed)) {
        next.startDate = proposed;
        if (!endEdited.current) next.endDate = defaultPolicyEnd(proposed);
      }
      next.productId = selectPolicyProduct(matchingPolicyProducts(catalogs, next), next.productId);
      return next;
    });
    setStep(1);
  }
  useEffect(() => {
    if (
      !directRenewal ||
      masked ||
      blocked ||
      step !== 0 ||
      (sourcePolicyId && !sourcePolicy) ||
      !catalogs
    )
      return;
    setSelected('NONE');
    next('NONE');
  });
  const preferredApplied = useRef(false);
  const requestedPages = useRef(new Set<string>());
  useEffect(() => {
    if (
      !preferredPriceRevisionId ||
      preferredApplied.current ||
      step !== 0 ||
      !catalogs ||
      selected ||
      rejectedPrice ||
      masked ||
      blocked
    )
      return;
    if (prices.loading || prices.failed || (sourcePolicyId && !sourcePolicy)) return;
    const match = prices.options.find(
      (option) => option.source.revisionId === preferredPriceRevisionId,
    );
    if (!match && prices.more && prices.next && !requestedPages.current.has(prices.next)) {
      requestedPages.current.add(prices.next);
      prices.more();
      return;
    }
    preferredApplied.current = true;
    if (
      !match ||
      (newBusiness &&
        (match.source.caseId !== newBusiness.caseId || match.branchId !== newBusiness.branchId))
    ) {
      setError('Seçtiğiniz teklif artık kullanılamıyor. Güncel müşteri seçimini kontrol edin.');
      return;
    }
    setSelected(priceOptionKey(match));
    next(priceOptionKey(match));
  });
  const field = (key: 'policyNumber' | 'grossPremium', label: string) => (
    <div>
      <label htmlFor={'issue-' + key}>{label} *</label>
      <input
        id={'issue-' + key}
        name={key}
        required
        type="text"
        value={draft[key]}
        maxLength={key === 'policyNumber' ? 200 : 100}
        inputMode={key === 'grossPremium' ? 'decimal' : undefined}
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-describedby={key === 'grossPremium' ? 'issue-premium-help' : undefined}
        onChange={(e) => change(key, e.target.value)}
      />
      {key === 'grossPremium' && (
        <small className="issue-help" id="issue-premium-help" aria-live="polite">
          {moneyEcho(draft.grossPremium, draft.currency)
            ? 'Kaydedilecek: ' + moneyEcho(draft.grossPremium, draft.currency)
            : MONEY_INPUT_HELP}
        </small>
      )}
    </div>
  );
  const select = (
    key: 'insurerId' | 'branchId' | 'productId' | 'paymentMethodId',
    label: string,
    rows: readonly { id: string; name: string; status: string; isDefault?: boolean }[],
  ) => (
    <div>
      <label htmlFor={'issue-' + key}>{label} *</label>
      <select
        id={'issue-' + key}
        name={key}
        required
        value={draft[key]}
        aria-describedby={key === 'branchId' && productHint ? 'issue-product-hint' : undefined}
        disabled={
          (key === 'branchId' && (!!price || !!newBusiness)) || (key === 'insurerId' && !!price)
        }
        onChange={(e) => change(key, e.target.value)}
      >
        <option value="">Seçin</option>
        {rows
          .filter((r) => r.status === 'ACTIVE')
          .map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
              {r.isDefault ? ' (Varsayılan)' : ''}
            </option>
          ))}
      </select>
      {key === 'branchId' && !price && (
        <p
          id="issue-product-hint"
          className={noProducts ? 'customer-field-error' : productHint ? 'issue-help' : undefined}
          role="status"
        >
          {productHint}
        </p>
      )}
    </div>
  );
  if (masked) return null;
  const periodFields = (
    <PolicyPeriodFields
      prefix="issue"
      draft={draft}
      change={change}
      restoreYear={() => {
        change('endDate', defaultPolicyEnd(draft.startDate));
        endEdited.current = false;
      }}
    />
  );
  const premiumFields = (
    <>
      {field('grossPremium', 'Brüt prim')}
      <PolicyCurrency prefix="issue" draft={draft} change={change} />
    </>
  );
  const offeredPeriod = !!price?.startDate && !!price.endDate;
  return (
    <form
      className="issue-policy-form"
      aria-label="Poliçelendirme adımları"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (blocked) return;
        if (step === 0) {
          if (!directRenewal) next();
          return;
        }
        if (step === 1) {
          if (!catalogs) return;
          const s = snapshot(catalogs);
          if (s) {
            setReview(s);
            setReviewSignature(signature(catalogs));
            setError('');
            setStep(2);
          }
          return;
        }
        // The review step itself is the confirmation; "Poliçeyi kaydet" saves what is shown.
        if (!review) return;
        void work(async (signal) => {
          const c = await readCatalogs(signal);
          if (signal.aborted) return;
          setCatalogs(c);
          const s = snapshot(c);
          if (
            !s ||
            JSON.stringify(s) !== JSON.stringify(review) ||
            signature(c) !== reviewSignature
          ) {
            setDraft((d) => ({
              ...d,
              productId: selectPolicyProduct(matchingPolicyProducts(c, d), d.productId),
            }));
            setStep(1);
            setError('Seçimler değişti. Bilgileri yeniden kontrol edin.');
            return;
          }
          if (review.quote) {
            const rows = await readQuotes(signal, review.quote);
            if (signal.aborted) return;
            const fresh = rows.quotes.find((q) => q.id === review.quote!.quoteId);
            const chosen = fresh ? eligibleWonQuote(fresh) : null;
            if (!chosen || JSON.stringify(chosen) !== JSON.stringify(review.quote)) {
              setError(
                'Seçilen teklif değişti veya süresi doldu. Teklifleri yeniden okuyup seçim yapın.',
              );
              return;
            }
          }
          onSubmit(structuredClone(review));
        });
      }}
    >
      <ol className="issue-progress" aria-label="Poliçelendirme adımları">
        {['Teklif seç', 'Poliçe ve ödeme', 'Kontrol ve kaydet']
          .slice(directRenewal ? 1 : 0)
          .map((title, i) => (
            <li
              key={title}
              aria-current={step === i + (directRenewal ? 1 : 0) ? 'step' : undefined}
            >
              {i + 1}. {title}
            </li>
          ))}
      </ol>
      <h4 ref={heading} tabIndex={-1}>
        {
          [
            directRenewal ? 'Poliçe bilgileri' : 'Kullanılacak teklif',
            'Düzenlenen poliçenin bilgileri',
            'Poliçeyi kontrol edin',
          ][step]
        }
      </h4>
      {sourcePolicy?.vehicle ? (
        <div className="issue-vehicle">
          <strong>{vehicleLabel(sourcePolicy.vehicle.details)}</strong>
          <span>
            {sourcePolicy.branch?.name} · {sourcePolicy.policyNumber} · Bitiş{' '}
            {policyDate(sourcePolicy.endDate)}
          </span>
          <span>Yeni poliçeye bu araç bağlanacak.</span>
        </div>
      ) : (
        sourcePolicy?.branch?.supportsVehicleDetails && (
          <p className="issue-help">
            Bu poliçeye araç bağlanmamış. Kaydetmeden önce poliçe numarasını kontrol edin.
          </p>
        )
      )}
      {step !== 1 && !(directRenewal && step === 0) && (
        <p className="issue-help">
          Bu işlem müşteriden para çekmez. Yalnızca aldığınız ödemeyi girin.
        </p>
      )}
      <fieldset disabled={blocked}>
        <legend className="sr-only">
          {[directRenewal ? 'Yenileme' : 'Teklif seçimi', 'Poliçe bilgileri', 'Son kontrol'][step]}
        </legend>
        {step === 0 && directRenewal && error && (
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              void work(async (signal) => {
                const c = await readCatalogs(signal);
                if (signal.aborted) return;
                setCatalogs(c);
                await loadSourcePolicy(signal);
              })
            }
          >
            Poliçe bilgilerini yeniden yükle
          </Button>
        )}
        {step === 0 && !directRenewal && (
          <>
            <label htmlFor="issue-quote">Kayıtlı teklif *</label>
            <select
              id="issue-quote"
              name="quoteVersion"
              required
              value={selected}
              onChange={(e) => {
                setSelected(e.target.value);
                setError('');
              }}
            >
              <option value="" disabled>
                Teklif seçin
              </option>
              <WonPriceChoices options={prices.options} />
              {options.map((q) => (
                <option key={q.version.id} value={q.version.id}>
                  {catalogs?.insurers.find((i) => i.id === q.version.insurer_id)?.name ??
                    'Sigorta şirketi'}{' '}
                  ·{' '}
                  {q.version.product_name ??
                    catalogs?.products.find((p) => p.id === q.version.product_id)?.name}{' '}
                  · {policyMoney(q.version.gross_premium_minor, q.version.currency)}
                </option>
              ))}
              <option value="NONE">
                {newBusiness ? 'Teklifsiz devam et' : 'Teklif bağlamadan devam et'}
              </option>
            </select>
            {!newBusiness &&
              !prices.loading &&
              !prices.failed &&
              !prices.options.length &&
              !options.length && (
                <p className="issue-help" role="status">
                  Müşterinin seçtiği teklif henüz işaretlenmedi. Teklif tutarları tablosunda
                  &quot;Müşteri bunu seçti&quot; düğmesine basın ya da &quot;Teklif bağlamadan devam
                  et&quot; ile poliçeyi kaydedin.
                </p>
              )}
            {newBusiness && selected === 'NONE' && (
              <>
                <label htmlFor="issue-no-quote">Teklif kaydı olmadan devam etme nedeni *</label>
                <textarea
                  id="issue-no-quote"
                  name="noQuoteReason"
                  onInput={onEdit}
                  rows={2}
                  required
                  maxLength={500}
                  value={noQuoteReason}
                  onChange={(e) => {
                    setNoQuoteReason(e.target.value);
                    setError('');
                  }}
                />
              </>
            )}
            <WonPriceOptionStatus
              prices={prices}
              reload={() => {
                if (selected.startsWith('price:')) setSelected('');
                prices.reload();
              }}
            />
            <p className="issue-help">
              {newBusiness
                ? 'Poliçeye bağlanacak kabul edilmiş fiyatı seçin.'
                : 'Kabul edilen fiyatı veya geçerli bir teklifi poliçeye bağlayabilirsiniz. Kaydedilen diğer tutarlar müşteri geçmişinde kalır.'}
            </p>
            {(!newBusiness || !catalogs || error) && (
              <Button
                variant="outline"
                disabled={blocked}
                onClick={() =>
                  void work(async (signal) => {
                    if (!catalogs || error) {
                      const c = await readCatalogs(signal);
                      if (signal.aborted) return;
                      setCatalogs(c);
                    }
                    if (sourcePolicyId && !sourcePolicy) await loadSourcePolicy(signal);
                    if (newBusiness) return;
                    const rows = await readQuotes(signal);
                    if (!signal.aborted) {
                      setQuotes(rows.quotes);
                      setQuoteCursor(null);
                      setQuoteNext(rows.nextCursor ?? null);
                    }
                  })
                }
              >
                {newBusiness || error.startsWith(NO_ACTIVE_POLICY_PRODUCT)
                  ? 'Poliçe seçeneklerini yenile'
                  : sourcePolicyId && !sourcePolicy
                    ? 'Poliçe bilgilerini yeniden yükle'
                    : 'Kayıtlı teklifleri yenile'}
              </Button>
            )}
            {(quoteCursor || quoteNext) && (
              <div className="customer-form-actions">
                <Button
                  type="button"
                  variant="outline"
                  disabled={blocked}
                  onClick={() =>
                    void work(async (signal) => {
                      const h = await readQuotes(signal);
                      if (!signal.aborted) {
                        setQuotes(h.quotes);
                        setQuoteCursor(null);
                        setQuoteNext(h.nextCursor ?? null);
                        setSelected('');
                      }
                    })
                  }
                >
                  İlk teklif sayfası
                </Button>
                {quoteNext && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={blocked}
                    onClick={() =>
                      void work(async (signal) => {
                        const next = quoteNext,
                          h = await readQuotes(signal, undefined, next);
                        if (!signal.aborted) {
                          setQuotes(h.quotes);
                          setQuoteCursor(next);
                          setQuoteNext(h.nextCursor ?? null);
                          setSelected('');
                        }
                      })
                    }
                  >
                    Diğer teklifler
                  </Button>
                )}
              </div>
            )}
          </>
        )}
        {step === 1 && catalogs && (
          <>
            {price && (
              <div className="issue-accepted">
                <div>
                  <span>Müşterinin seçtiği teklif</span>
                  <strong>
                    {price.insurerName} · {branch?.name}
                  </strong>
                  {productHint && (
                    <small id="issue-product-hint" role="status">
                      {productHint}
                    </small>
                  )}
                </div>
                <div>
                  <strong>{policyMoney(price.amountMinor, price.currency)}</strong>
                  {offeredPeriod && (
                    <span>
                      {policyDate(price.startDate!)} – {policyDate(price.endDate!)}
                    </span>
                  )}
                </div>
              </div>
            )}
            <div className="issue-fields">
              {!price && select('insurerId', 'Sigorta şirketi', catalogs.insurers)}
              {!price && select('branchId', 'Branş', catalogs.branches)}
              {products.length > 1 && select('productId', 'Ürün', products)}
              {field('policyNumber', directRenewal ? 'Poliçe numarası' : 'Yeni poliçe numarası')}
              {!price && periodFields}
              {!price && premiumFields}
              {select('paymentMethodId', 'Ödeme yöntemi', payments)}
              {method?.supportsInstallments && range && (
                <div>
                  <label htmlFor="issue-installments">Taksit sayısı *</label>
                  <select
                    id="issue-installments"
                    name="installmentCount"
                    value={draft.installmentCount}
                    onChange={(e) => change('installmentCount', e.target.value)}
                    required
                  >
                    <option value="">Seçin</option>
                    {Array.from(
                      { length: Math.max(0, Math.min(9, range.max) - range.min + 1) },
                      (_, i) => i + range.min,
                    ).map((n) => (
                      <option key={n} value={n}>
                        {n} taksit
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            {price && !offeredPeriod && (
              <div className="issue-fields issue-period">{periodFields}</div>
            )}
            {price && (
              <details className="issue-transfer" open={differences().length > 0 || undefined}>
                <summary>Tekliften aktarılan bilgileri incele veya değiştir</summary>
                <div className="issue-fields">
                  {select('insurerId', 'Sigorta şirketi', catalogs.insurers)}
                  {select('branchId', 'Branş', catalogs.branches)}
                  {offeredPeriod && periodFields}
                  {premiumFields}
                </div>
              </details>
            )}
            {finance.fields}
            {(quote || price) && differences().length > 0 && (
              <div className="issue-difference">
                <p>Seçilen tekliften farklı: {differences().join(', ')}.</p>
                <label htmlFor="issue-difference">Farkın nedeni *</label>
                <select
                  id="issue-difference"
                  name="differenceReason"
                  value={reason}
                  onChange={(e) => {
                    onEdit?.();
                    setReason(e.target.value);
                    setError('');
                  }}
                  required
                >
                  <option value="">Neden seçin</option>
                  {Object.entries(reasons).map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </>
        )}
        {step === 2 && review && (
          <>
            <dl className="issue-summary">
              <div>
                <dt>Müşteri</dt>
                <dd>{task.customerDisplayName}</dd>
              </div>
              <div>
                <dt>Şirket / ürün</dt>
                <dd>
                  {catalogs?.insurers.find((i) => i.id === review.policy.insurerId)?.name} ·{' '}
                  {catalogs?.products.find((p) => p.id === review.policy.productId)?.name}
                </dd>
              </div>
              <div>
                <dt>Poliçe numarası</dt>
                <dd>{review.policy.policyNumber}</dd>
              </div>
              <div>
                <dt>Poliçe dönemi</dt>
                <dd>
                  {policyDate(review.policy.startDate)} – {policyDate(review.policy.endDate)}
                </dd>
              </div>
              <div>
                <dt>Brüt prim</dt>
                <dd>
                  {policyMoney(
                    Number(premiumMinor(review.policy.grossPremium)),
                    review.policy.currency,
                  )}
                </dd>
              </div>
              {review.price && (
                <div>
                  <dt>Müşterinin kabul ettiği fiyat</dt>
                  <dd>
                    {review.price.insurerName} ·{' '}
                    {policyMoney(review.price.amountMinor, review.price.currency)}
                  </dd>
                </div>
              )}
              {review.noQuoteReason && !directRenewal && (
                <div>
                  <dt>Teklif kaydı olmadan devam etme nedeni</dt>
                  <dd>{review.noQuoteReason}</dd>
                </div>
              )}
              <div>
                <dt>Ödeme yöntemi</dt>
                <dd>
                  {
                    catalogs?.paymentMethods.find((m) => m.id === review.policy.paymentMethodId)
                      ?.name
                  }
                  {review.policy.installmentCount
                    ? ` · ${review.policy.installmentCount} taksit`
                    : ' · Tek çekim / taksitsiz'}
                </dd>
              </div>
              {review.policy.finance && (
                <PolicyFinanceReview
                  finance={review.policy.finance}
                  premium={review.policy.grossPremium}
                  currency={review.policy.currency}
                />
              )}
              {review.differenceReasonCode && (
                <div>
                  <dt>Teklif farkı</dt>
                  <dd>{reasons[review.differenceReasonCode as keyof typeof reasons]}</dd>
                </div>
              )}
            </dl>
            <p>
              {newBusiness?.tracking
                ? 'Poliçe kaydedildiğinde yalnızca bu vade takibi tamamlanır.'
                : newBusiness
                  ? 'Kaydettiğinizde yeni poliçe oluşturulur, teklif çalışması poliçelendirildi olarak kapanır ve ilgili takip tamamlanır.'
                  : 'Kaydettiğinizde yeni poliçe oluşturulur, yenileme poliçelendirildi olarak kapanır ve ilgili takip tamamlanır.'}
            </p>
          </>
        )}
        <div className="customer-form-actions">
          {step > (directRenewal ? 1 : 0) && (
            <Button
              variant="outline"
              onClick={() => {
                setStep(step - 1);
                setError('');
              }}
            >
              {step === 1 && price ? 'Teklifi değiştir' : 'Geri'}
            </Button>
          )}
          {!(directRenewal && step === 0) && (
            <Button type="submit" disabled={!!sourcePolicyId && !sourcePolicy}>
              {step === 2 ? policySaveLabel(review?.policy.finance, 'Poliçeyi kaydet') : 'Devam et'}
            </Button>
          )}
        </div>
      </fieldset>
      {busy && <p role="status">Bilgiler doğrulanıyor…</p>}
      {error && (
        <p ref={errorBox} tabIndex={-1} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
