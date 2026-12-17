import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ExternalLink } from 'lucide-react';
import { formatPhone, phoneProblem } from '../../../shared/phone';
import { Button } from '../../components/ui/button';
import { customerListReadSchema } from './customer-read-schemas';
import { CustomerReadError, readCustomerResource } from './customer-resource';

type Match = {
  id: string;
  displayName: string;
  phone?: string | null;
  samePhone: boolean;
  sameName: boolean;
  company: boolean;
};
type Result = {
  key: string;
  matches: Match[];
  failed: boolean;
  more: boolean;
};

const normalizeName = (name: string) =>
  name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR');
function numberKey(value: string) {
  const digits = value.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('90')) return digits.slice(2);
  if (value.trim().startsWith('+')) return '+' + digits;
  return digits.length === 11 && digits.startsWith('0') ? digits.slice(1) : digits;
}

export function useCustomerMatches(name: string, phone: string) {
  const nameTerm = /[\p{L}\p{N}]{2}/u.test(name) ? name.trim().slice(0, 200) : '';
  const phoneTerm = phone.trim() && !phoneProblem(phone) ? phone.replace(/\D/g, '') : '';
  const phoneKey = phoneTerm ? numberKey(phone) : '';
  const key = JSON.stringify([nameTerm, phoneTerm, phoneKey]);
  const [result, setResult] = useState<Result>();
  const [reading, setReading] = useState(false);
  const active = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const check = useCallback(async () => {
    clearTimeout(timer.current);
    active.current?.abort();
    const terms = [...new Set([phoneTerm, nameTerm].filter(Boolean))];
    const controller = new AbortController();
    active.current = controller;
    setReading(true);
    setResult(undefined);
    const timeout = setTimeout(() => controller.abort(), 8000);
    const rows = await Promise.allSettled(
      terms.map((term) =>
        readCustomerResource(
          '/api/customers?' + new URLSearchParams({ limit: '12', search: term }),
          controller.signal,
          customerListReadSchema,
        ),
      ),
    );
    clearTimeout(timeout);
    if (active.current !== controller) return;
    active.current = null;
    setReading(false);
    const found = new Map<string, Match>();
    let failed = false,
      more = false;
    const denied = rows.some(
      (row) =>
        row.status === 'rejected' &&
        row.reason instanceof CustomerReadError &&
        [401, 403].includes(row.reason.status),
    );
    for (const row of rows) {
      if (denied || row.status === 'rejected') {
        failed = true;
        continue;
      }
      more ||= row.value.hasMore;
      for (const item of row.value.items) {
        if (item.archivedAt) continue;
        const samePhone = !!phoneKey && !!item.phone && numberKey(item.phone) === phoneKey;
        const sameName = !!nameTerm && normalizeName(item.displayName) === normalizeName(name);
        if (!samePhone && !sameName && !nameTerm) continue;
        found.set(item.id, {
          id: item.id,
          displayName: item.displayName,
          phone: item.phone,
          samePhone,
          sameName,
          company: item.type === 'COMPANY',
        });
      }
    }
    const score = (m: Match) => Number(m.samePhone) * 2 + Number(m.sameName);
    const matches = [...found.values()].sort((a, b) => score(b) - score(a));
    const next = {
      key,
      matches: matches.slice(0, 3),
      failed,
      denied,
      more: more || matches.length > 3,
    };
    setResult(next);
    return next;
  }, [key, phoneKey, phoneTerm, nameTerm, name]);

  useEffect(() => {
    setReading(false);
    setResult(undefined);
    if (phoneTerm || nameTerm) timer.current = setTimeout(() => void check(), 400);
    return () => {
      clearTimeout(timer.current);
      active.current?.abort();
      active.current = null;
    };
  }, [check, phoneTerm, nameTerm]);
  return { result: result?.key === key ? result : undefined, check, reading };
}

export function CustomerMatches({
  result,
  reading,
  review,
  confirm,
  retry,
  disabled,
}: {
  result?: Result;
  reading: boolean;
  review?: 'profile' | 'policy' | 'tracking';
  confirm: () => void;
  retry: () => void;
  disabled: boolean;
}) {
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (review) region.current?.focus();
  }, [review, result]);
  if (reading)
    return (
      <p className="customer-checking" role="status">
        Mevcut müşteriler kontrol ediliyor…
      </p>
    );
  if (!result || (!result.matches.length && !result.failed && !result.more)) return null;
  const exact = result.matches.some((item) => item.sameName || item.samePhone);
  return (
    <div
      className="customer-duplicate-note"
      id="customer-match-review"
      role="note"
      tabIndex={-1}
      ref={region}
      aria-label="Mevcut müşteri kontrolü"
    >
      {result.matches.length > 0 && (
        <>
          <strong>
            {exact ? 'Bu müşteri zaten kayıtlı olabilir.' : 'Benzer kayıtlar bulundu.'}
          </strong>
          <span>Kartı yeni sekmede inceleyebilirsiniz. Bu formdaki bilgiler korunur.</span>
          <ul>
            {result.matches.map((match) => (
              <li key={match.id}>
                <Link
                  to={'/customers/' + encodeURIComponent(match.id)}
                  target="_blank"
                  rel="noopener"
                >
                  <span>
                    <strong>{match.displayName}</strong>
                    <small>
                      {match.samePhone && match.sameName
                        ? 'Ad ve telefon aynı'
                        : match.samePhone
                          ? 'Aynı telefon'
                          : match.sameName
                            ? match.company
                              ? 'Aynı unvan'
                              : 'Aynı ad ve soyad'
                            : 'Benzer kayıt'}
                      {match.phone ? ' · ' + formatPhone(match.phone) : ''}
                    </small>
                  </span>
                  <span>
                    Kartı aç <ExternalLink size={15} aria-hidden="true" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {result.more && <span>Daha fazla sonuç var. Tam ad veya telefonla kontrol edin.</span>}
      {result.failed && (
        <div role="status">
          Bazı kayıtlar kontrol edilemedi.{' '}
          <Button type="button" disabled={disabled} variant="outline" onClick={retry}>
            Tekrar kontrol et
          </Button>
        </div>
      )}
      {review && (
        <div className="customer-match-decision">
          <strong>Henüz kayıt oluşturulmadı.</strong>
          <span>
            {exact
              ? 'Yalnızca farklı bir müşteriyse devam edin.'
              : 'Mevcut müşterileri doğrulamadan devam edebilirsiniz.'}
          </span>
          <Button type="button" disabled={disabled} onClick={confirm}>
            {review === 'tracking'
              ? 'Yeni müşteri oluştur ve vade takibine geç'
              : review === 'policy'
                ? 'Yeni müşteri oluştur ve poliçeye geç'
                : 'Yeni müşteri olarak kaydet'}
          </Button>
        </div>
      )}
    </div>
  );
}
