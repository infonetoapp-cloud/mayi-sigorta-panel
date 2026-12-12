import { istanbulToday } from '../../../shared/customer-profile';
import { defaultPolicyEnd, type PolicyDraft } from './policy-form-model';

type Props = {
  prefix: 'contract' | 'issue';
  draft: PolicyDraft;
  change: (key: keyof PolicyDraft, value: string) => void;
  errors?: Partial<Record<keyof PolicyDraft, string>>;
};

const currencies = [
  'TRY',
  'EUR',
  'USD',
  ...Intl.supportedValuesOf('currency').filter((code) => !['TRY', 'EUR', 'USD'].includes(code)),
];
const labels: Record<string, string> = {
  TRY: 'Türk lirası (₺)',
  EUR: 'Euro (€)',
  USD: 'ABD doları ($)',
};

const currencyOptions = currencies.map((code) => (
  <option value={code} key={code}>
    {labels[code] ?? code}
  </option>
));
export function PolicyCurrency({ prefix, draft, change, errors }: Props) {
  const id = prefix + '-currency';
  return (
    <div>
      <label htmlFor={id}>Para birimi{prefix === 'issue' ? ' *' : ''}</label>
      <select
        name="currency"
        id={id}
        required
        value={draft.currency}
        aria-invalid={!!errors?.currency}
        aria-describedby={errors?.currency ? id + '-error' : undefined}
        onChange={(event) => change('currency', event.target.value)}
      >
        {!currencies.includes(draft.currency) && (
          <option value={draft.currency}>{draft.currency || 'Seçin'}</option>
        )}
        {currencyOptions}
      </select>
      {errors?.currency && (
        <p id={id + '-error'} className="customer-field-error">
          {errors.currency}
        </p>
      )}
    </div>
  );
}

export function PolicyPeriodFields({
  prefix,
  draft,
  change,
  errors,
  restoreYear,
}: Props & { restoreYear?: () => void }) {
  const suggested = defaultPolicyEnd(draft.startDate);
  return (
    <>
      {(['startDate', 'endDate'] as const).map((key) => {
        const id = prefix + '-' + key;
        const start = key === 'startDate';
        const label = start ? 'Başlangıç tarihi' : 'Bitiş tarihi';
        const error = errors?.[key];
        return (
          <div className="policy-period-field" key={key}>
            <div className="period-label">
              <label htmlFor={id}>
                {label}
                {prefix === 'issue' ? ' *' : ''}
              </label>
              {restoreYear &&
                (start ? (
                  <button type="button" onClick={() => change('startDate', istanbulToday())}>
                    Bugün
                  </button>
                ) : suggested && suggested !== draft.endDate ? (
                  <button type="button" onClick={restoreYear}>
                    1 yıl yap
                  </button>
                ) : null)}
            </div>
            <input
              id={id}
              name={key}
              type="date"
              required
              value={draft[key]}
              aria-invalid={!!error}
              aria-describedby={
                error ? id + '-error' : !start && restoreYear ? id + '-hint' : undefined
              }
              onInput={(event) => change(key, event.currentTarget.value)}
              onChange={(event) => change(key, event.target.value)}
            />
            {error ? (
              <p id={id + '-error'} className="customer-field-error">
                {error}
              </p>
            ) : !start && restoreYear ? (
              <small id={id + '-hint'}>
                {suggested && draft.endDate && suggested !== draft.endDate
                  ? 'Özel dönem'
                  : suggested && draft.endDate
                    ? '1 yıl'
                    : 'Başlangıçtan bir yıl sonrası önerilir.'}
              </small>
            ) : null}
          </div>
        );
      })}
    </>
  );
}
