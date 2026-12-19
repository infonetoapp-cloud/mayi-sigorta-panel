import { RecordStatus } from './ui/record-status';

// Names are hints only. Never hide, archive or change the totals for a suspected trial.
export function TrialHint({ name, number }: { name?: string | null; number?: string | null }) {
  const marked = [name, number].some(
    (value) => value && /^(?:TEST|DENEME)(?:[-_\s]|$)/iu.test(value.trim()),
  );
  return marked ? (
    <RecordStatus
      tone="info"
      title="Ad veya poliçe numarası TEST ya da DENEME ile başlıyor. İşlem öncesi kaydı kontrol edin."
    >
      Deneme olabilir
    </RecordStatus>
  ) : null;
}
