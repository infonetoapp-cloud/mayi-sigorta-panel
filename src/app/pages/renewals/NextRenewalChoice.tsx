import { storedPolicyDate } from '../policies/policy-display';
import { istanbulDay, shiftDeadlineDay } from './renewal-deadline';

export const noContactNote = 'Müşteri bu kayıt için tekrar aranmak istemiyor.';
export function NextRenewalChoice({
  estimate,
  date,
  previous,
  stopped,
  onDate,
  onStop,
}: {
  estimate: string;
  date: string;
  previous?: string | null;
  stopped: boolean;
  onDate: (value: string) => void;
  onStop: (value: boolean) => void;
}) {
  const day = date || estimate;
  const today = istanbulDay();
  const min = shiftDeadlineDay(previous && previous > today ? previous : today, 1);
  return (
    <div className="next-renewal-choice">
      {!stopped && (
        <>
          {day ? (
            <p>
              <strong>
                {date ? 'Sonraki vade' : 'Tahmini vade'} · {storedPolicyDate(day)}
              </strong>
              <br />
              Bu dönem kapanacak. Kayıt{' '}
              {storedPolicyDate(
                shiftDeadlineDay(day, -15) > today ? shiftDeadlineDay(day, -15) : today,
              )}{' '}
              itibarıyla Yenilemeler’de görünecek.
            </p>
          ) : (
            <p>Takip için sonraki vade tarihini girin.</p>
          )}
          <label>
            Sonraki vade {estimate ? '(biliyorsanız)' : ''}
            <input
              type="date"
              min={min}
              required={!estimate}
              value={date}
              onChange={(event) => onDate(event.target.value)}
            />
          </label>
        </>
      )}
      <label className="next-renewal-stop">
        <input
          type="checkbox"
          checked={stopped}
          onChange={(event) => onStop(event.target.checked)}
        />
        Müşteri tekrar aranmak istemiyor
      </label>
      {stopped && (
        <p role="alert">
          Bu kayıt için gelecek yıl takip açılmayacak. Müşterinin diğer poliçeleri etkilenmez.
        </p>
      )}
    </div>
  );
}
