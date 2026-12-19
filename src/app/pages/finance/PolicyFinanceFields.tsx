import { useState } from 'react';
import {
  financeMethodLabels,
  policyFinanceSchema,
  type PolicyFinance,
} from '../../../shared/finance';
import { useCan, useFinanceAccess } from '../../access';
import { parseMoneyInput, moneyInputError } from '../../lib/monetary';
import { policyMoney, policyDate } from '../policies/policy-display';
import { istanbulDay } from '../renewals/renewal-deadline';

type Method = NonNullable<PolicyFinance['initial']>['method'];
const blank = {
  enabled: undefined as boolean | undefined,
  amount: '',
  method: undefined as Method | '' | undefined,
  received: '',
  due: '',
};
export function usePolicyFinance(
  draft: { grossPremium: string; currency: string; paymentMethodId: string },
  code?: string,
  onEdit?: () => void,
) {
  const access = useFinanceAccess();
  const manage = useCan('finance.manage');
  const [state, setState] = useState(blank);
  const [warning, setWarning] = useState('');
  const today = istanbulDay();
  const open = code === 'OPEN_TERM' || code === 'CRM_OPEN_TERM';
  const available = access && manage && !!draft.paymentMethodId;
  const enabled = available && (state.enabled ?? open);
  const premium = parseMoneyInput(draft.grossPremium);
  const paid = parseMoneyInput(state.amount.trim() || '0');
  const remaining = premium && paid ? premium.minor - paid.minor : null;
  const received = state.received || today;
  const suggested: Method | '' = ['CRM_MAIL_ORDER', 'CRM_VIRTUAL_POS', 'CARD'].includes(code ?? '')
    ? 'CARD'
    : code === 'CASH' || code === 'NAKIT'
      ? 'CASH'
      : code === 'TRANSFER'
        ? 'BANK'
        : '';
  const method = state.method ?? suggested;
  const value: PolicyFinance | undefined = enabled
    ? {
        dueDate: remaining === 0n ? '' : state.due,
        ...(paid?.minor && method
          ? { initial: { amount: paid.canonical, method, receivedDate: received } }
          : {}),
      }
    : undefined;
  function validate() {
    if (!enabled) return true;
    const error = !premium?.minor
      ? 'Borç kaydı için sıfırdan büyük bir prim girin.'
      : !paid
        ? moneyInputError(state.amount)
        : paid.minor > premium.minor
          ? 'İlk ödeme brüt primi geçemez.'
          : paid.minor && !method
            ? 'İlk ödemeyi nasıl aldığınızı seçin.'
            : paid.minor && received > today
              ? 'Ödeme tarihi bugünden sonra olamaz.'
              : !policyFinanceSchema.safeParse(value).success
                ? 'Ödeme tarihlerini kontrol edin.'
                : '';
    setWarning(error);
    if (error) document.getElementById('policy-finance-fields')?.focus();
    return !error;
  }
  function change(patch: Partial<typeof blank>) {
    setWarning('');
    setState((s) => ({ ...s, ...patch }));
    onEdit?.();
  }
  function paymentChanged() {
    // Keep amounts already entered. A different policy method must not silently
    // discard an actual payment or submit it to another channel.
    if (enabled && (state.amount.trim() || state.due)) {
      change({ enabled: true, method: method || undefined });
    } else reset();
  }
  function reset() {
    setState(blank);
    setWarning('');
  }
  const fields = !available ? (
    open ? (
      <p className="issue-help">
        Borç kaydını tahsilat yetkisi olan bir kişi Açık Vadeler’den doğrulayabilir.
      </p>
    ) : null
  ) : (
    <div className="policy-finance" id="policy-finance-fields" tabIndex={-1}>
      <label className="policy-finance-choice">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => change({ enabled: e.target.checked })}
        />
        {open ? 'Prim tutarını borç olarak kaydet' : 'Borç ve ilk ödeme ekle'}
      </label>
      {enabled ? (
        <>
          <div className="policy-finance-grid">
            <div>
              <label htmlFor="policy-first">
                İlk ödeme ({draft.currency === 'TRY' ? '₺' : draft.currency})
              </label>
              <input
                id="policy-first"
                inputMode="decimal"
                maxLength={64}
                value={state.amount}
                placeholder="Ödeme yoksa boş bırakın"
                onChange={(e) => change({ amount: e.target.value })}
              />
              <button
                className="policy-finance-full"
                type="button"
                disabled={!premium?.minor}
                onClick={() => change({ amount: premium!.canonical.replace('.', ',') })}
              >
                Tamamını aldım
              </button>
            </div>
            {!!paid?.minor && (
              <>
                <div>
                  <label htmlFor="policy-received-method">Nasıl alındı?</label>
                  <select
                    id="policy-received-method"
                    value={method}
                    onChange={(e) => change({ method: e.target.value as Method | '' })}
                  >
                    <option value="">Seçin</option>
                    {(['CASH', 'BANK', 'CARD'] as const).map((m) => (
                      <option key={m} value={m}>
                        {financeMethodLabels[m]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="policy-received">Ödeme tarihi</label>
                  <input
                    id="policy-received"
                    type="date"
                    max={today}
                    value={received}
                    onChange={(e) => change({ received: e.target.value })}
                  />
                </div>
              </>
            )}
            {remaining !== 0n && (
              <div>
                <label htmlFor="policy-due">Sıradaki ödeme (isteğe bağlı)</label>
                <input
                  id="policy-due"
                  type="date"
                  value={state.due}
                  onChange={(e) => change({ due: e.target.value })}
                />
              </div>
            )}
          </div>
          <div className="policy-finance-total" aria-live="polite">
            {premium && <span>Borç {policyMoney(Number(premium.minor), draft.currency)}</span>}
            {value?.initial && paid && (
              <span>Alınan {policyMoney(Number(paid.minor), draft.currency)}</span>
            )}
            {remaining !== null && remaining >= 0n && (
              <strong>Kalan {policyMoney(Number(remaining), draft.currency)}</strong>
            )}
            {remaining !== null && remaining < 0n && !warning && (
              <strong role="alert">İlk ödeme brüt primi geçemez.</strong>
            )}
          </div>
          {warning && <p role="alert">{warning}</p>}
        </>
      ) : (
        open && <p>Yalnız poliçe kaydedilir. Borcu Açık Vadeler’den doğrulayabilirsiniz.</p>
      )}
    </div>
  );
  return { fields, validate, value, reset, paymentChanged };
}

export function policySaveLabel(value: PolicyFinance | undefined, fallback: string) {
  if (!value) return fallback;
  return value.initial ? 'Poliçe ve ödemeyi kaydet' : 'Poliçe ve borcu kaydet';
}

export function PolicyFinanceReview({
  finance,
  premium,
  currency,
}: {
  finance: PolicyFinance;
  premium: string;
  currency: string;
}) {
  const initial = finance.initial;
  const paid = initial ? parseMoneyInput(initial.amount)!.minor : 0n;
  return (
    <>
      <div>
        <dt>İlk ödeme</dt>
        <dd>
          {initial
            ? [
                policyMoney(Number(paid), currency),
                financeMethodLabels[initial.method],
                policyDate(initial.receivedDate),
              ].join(' · ')
            : 'Ödeme alınmadı'}
        </dd>
      </div>
      <div>
        <dt>Kalan borç</dt>
        <dd>
          {policyMoney(Number(parseMoneyInput(premium)!.minor - paid), currency)}
          {finance.dueDate && ' · Sıradaki ödeme ' + policyDate(finance.dueDate)}
        </dd>
      </div>
    </>
  );
}
