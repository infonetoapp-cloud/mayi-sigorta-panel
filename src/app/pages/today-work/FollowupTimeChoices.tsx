import { Input } from '../../components/ui/input';
import { canonicalOccurrence, interactionTime, localOccurrence } from './interaction-model';

/** Quick follow-up times in Istanbul local time; every choice stays editable in the field. */
export function followupPresets(now = new Date()) {
  const today = localOccurrence(now.toISOString()).slice(0, 10);
  const at = (days: number) => {
    const [year, month, day] = today.split('-').map(Number) as [number, number, number];
    const date = new Date(Date.UTC(year, month - 1, day + days));
    return `${date.toISOString().slice(0, 10)}T10:00`;
  };
  return [
    { id: 'tomorrow', label: 'Yarın', value: at(1) },
    { id: 'three-days', label: '3 gün sonra', value: at(3) },
    { id: 'week', label: '1 hafta sonra', value: at(7) },
  ] as const;
}

export function availableFollowupPresets(latest?: string | null, now = new Date()) {
  const limit = latest
    ? Date.parse(latest.length === 10 ? latest + 'T00:00:00+03:00' : latest)
    : Number.POSITIVE_INFINITY;
  return followupPresets(now).filter((preset) => {
    const at = canonicalOccurrence(preset.value);
    return at !== null && Date.parse(at) < limit;
  });
}

export function FollowupTimeChoices({
  id,
  label,
  value,
  onChange,
  disabled,
  latest,
  none,
  fieldLabel = 'Tarih ve saat (İstanbul)',
  fieldRef,
  required,
  onPick,
}: {
  id: string;
  label: string;
  fieldLabel?: string;
  fieldRef?: React.Ref<HTMLInputElement>;
  required?: boolean;
  /** When given, a quick choice is applied at once (saved by the caller) instead of only filled in. */
  onPick?: (value: string) => void;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** Choices at or after this canonical instant are not offered (policy end, for example). */
  latest?: string | null;
  /** Optional "no new time" choice, shown first; selected when value is empty. */
  none?: string;
}) {
  const presets = availableFollowupPresets(latest);
  const field = value.slice(0, 16);
  return (
    <div className="followup-time-choices">
      <span className="followup-time-label" id={id + '-label'}>
        {label}
      </span>
      <div className="followup-time-presets" role="group" aria-labelledby={id + '-label'}>
        {none !== undefined && (
          <button
            type="button"
            className="followup-time-chip"
            aria-pressed={!value}
            disabled={disabled}
            onClick={() => onChange('')}
          >
            {none}
          </button>
        )}
        {presets.map((preset) => {
          const at = canonicalOccurrence(preset.value);
          return (
            <button
              key={preset.id}
              type="button"
              className="followup-time-chip"
              aria-pressed={field === preset.value}
              disabled={disabled}
              onClick={() => (onPick ?? onChange)(preset.value)}
            >
              <strong>{preset.label}</strong>
              <small>{at ? interactionTime(at) : ''}</small>
            </button>
          );
        })}
      </div>
      {(none === undefined || !!value || !presets.length) && (
        <>
          <label htmlFor={id}>{fieldLabel}</label>
          <Input
            ref={fieldRef}
            id={id}
            type="datetime-local"
            required={required}
            step={60}
            value={field}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
          />
        </>
      )}
    </div>
  );
}
