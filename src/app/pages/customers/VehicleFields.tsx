import { ChevronDown } from 'lucide-react';
import { useId } from 'react';
import type { VehicleFields as Fields } from '../../../shared/vehicles';
export const vehicleLabels = {
  plate: 'Plaka',
  brand: 'Marka',
  model: 'Model',
  modelYear: 'Model yılı',
  vin: 'Şasi no',
  engineNumber: 'Motor no',
  registrationSerial: 'Ruhsat seri no',
} as const;
export type VehicleDraft = Record<keyof Fields, string>;
export const emptyVehicleDraft: VehicleDraft = {
  plate: '',
  brand: '',
  model: '',
  modelYear: '',
  vin: '',
  engineNumber: '',
  registrationSerial: '',
};
export const vehicleDraft = (value: Fields): VehicleDraft =>
  Object.fromEntries(
    Object.entries(value).map(([key, field]) => [key, field?.toString() ?? '']),
  ) as VehicleDraft;
export function vehicleInput(value: VehicleDraft) {
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key,
      key === 'modelYear' ? (field ? Number(field) : null) : field.trim() || null,
    ]),
  );
}
export function VehicleFieldsEditor({
  draft,
  onChange,
  disabled,
  compact = false,
}: {
  draft: VehicleDraft;
  onChange: (value: VehicleDraft) => void;
  disabled: boolean;
  compact?: boolean;
}) {
  const id = useId();
  const keys = Object.keys(vehicleLabels) as (keyof Fields)[];
  const extra = ['vin', 'engineNumber', 'registrationSerial'] as const;
  function field(key: keyof Fields) {
    return (
      <div key={key}>
        <label htmlFor={id + key}>
          {vehicleLabels[key]}
          {!compact && ' (isteğe bağlı)'}
        </label>
        <input
          id={id + key}
          name={key}
          type="text"
          inputMode={key === 'modelYear' ? 'numeric' : undefined}
          pattern={key === 'modelYear' ? '[0-9]{4}' : undefined}
          maxLength={
            key === 'plate'
              ? 30
              : key === 'modelYear'
                ? 4
                : key === 'brand'
                  ? 80
                  : key === 'model'
                    ? 100
                    : 50
          }
          value={draft[key]}
          onChange={(event) => onChange({ ...draft, [key]: event.target.value })}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
        />
      </div>
    );
  }
  return (
    <fieldset
      disabled={disabled}
      className={compact ? 'vehicle-fields customer-vehicle-fields' : 'vehicle-fields'}
    >
      <legend className={compact ? 'sr-only' : undefined}>Araç bilgileri</legend>
      {(compact ? keys.slice(0, 4) : keys).map(field)}
      {compact && (
        <details className="customer-vehicle-extra">
          <summary>
            Şasi, motor ve ruhsat <ChevronDown aria-hidden="true" size={16} />
          </summary>
          <div>{extra.map(field)}</div>
        </details>
      )}
    </fieldset>
  );
}
export function VehicleSummary({
  details,
  compact = false,
  previous,
}: {
  details: Fields;
  compact?: boolean;
  previous?: Fields;
}) {
  const keys = (Object.keys(vehicleLabels) as (keyof Fields)[]).filter(
    (key) => !compact || details[key] != null || previous?.[key] != null,
  );
  if (!keys.length) return <p>Araç bilgileri girilmemiş.</p>;
  return (
    <dl className="customer-info-grid vehicle-summary">
      {keys.map((key) => (
        <div key={key}>
          <dt>{vehicleLabels[key]}</dt>
          <dd>
            {details[key] ?? 'Belirtilmedi'}
            {previous && previous[key] !== details[key] && (
              <small className="vehicle-previous">
                Poliçede {previous[key] ?? 'belirtilmemiş'}
              </small>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
