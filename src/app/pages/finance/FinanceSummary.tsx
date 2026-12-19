import { useState } from 'react';
import { Link } from 'react-router';
import { useFinanceAccess } from '../../access';
import { Button } from '../../components/ui/button';
import { useCustomerResource } from '../customers/customer-resource';
import { policyDate, policyMoney } from '../policies/policy-display';
import { useRenewalResume } from '../renewals/use-renewal-resume';
import { financePageSchema } from './finance-read-schemas';

export function FinanceSummary({
  customerId,
  policyId,
  active,
}: {
  customerId: string;
  policyId?: string;
  active?: boolean;
}) {
  const [deferred, setDeferred] = useState(false);
  const enabled = useFinanceAccess();
  const query = new URLSearchParams({
    customerId,
    view: 'ALL',
    ...(policyId ? { policyId } : {}),
  });
  const url = '/finance?' + query;
  const result = useCustomerResource(
    enabled ? '/api/finance/receivables?' + query : null,
    financePageSchema,
  );
  useRenewalResume(enabled && !result.loading, result.reload);
  if (!enabled) return null;
  if (result.error)
    return (
      <p role="status">
        Bakiye kontrol edilemedi. <Link to={url}>Tahsilatları aç</Link>
      </p>
    );
  const d = result.data;
  if (!d) return null;
  if (!policyId && !d.items.length) {
    if (!d.hasPending || !d.canManage) return null;
    return (
      <section className="finance-inline" aria-label="Borç ve tahsilat">
        <span>Doğrulanacak açık vadeli poliçe var.</span>
        <Button asChild variant="outline">
          <Link to={url}>Borcu doğrula</Link>
        </Button>
      </section>
    );
  }
  const open = d.items.filter((i) => i.status === 'ACTIVE');
  const pending = open.filter((item) => !item.review && item.remainingMinor > 0);
  const single =
    !d.nextCursor && !d.hasPending && pending.length === 1
      ? pending[0]
      : !d.nextCursor && !d.hasPending && open.length === 1
        ? open[0]
        : undefined;
  const canCreate = policyId && active && !open.length && !d.nextCursor && d.canManage;
  if (!canCreate && !d.items.length) return null;
  return (
    <section className="finance-inline" aria-label="Borç ve tahsilat">
      <div>
        <strong>{policyId ? 'Poliçe borcu' : 'Borç ve tahsilat'}</strong>
        {open.length ? (
          open.some((i) => !i.review) &&
          d.totals.map((t) => (
            <span key={t.currency}>
              Kalan <b>{policyMoney(t.remainingMinor, t.currency)}</b>
              {' · Tahsil edilen ' + policyMoney(t.collectedMinor, t.currency)}
              {!!t.overdueMinor && (
                <span className="finance-late">
                  {' '}
                  · Geciken {policyMoney(t.overdueMinor, t.currency)}
                </span>
              )}
            </span>
          ))
        ) : (
          <span>
            {canCreate && d.hasPending
              ? deferred
                ? 'Açık Vadeler’de borç doğrulaması bekliyor.'
                : 'Açık vade · Borç henüz eklenmedi'
              : 'Borç kaydı yok'}
          </span>
        )}
        {single && !single.review && single.remainingMinor > 0 && (
          <span>
            {single.dueDate ? 'Sıradaki ödeme ' + policyDate(single.dueDate) : 'Vade belirlenmedi'}
            {!policyId && ' · ' + single.policyNumber}
          </span>
        )}
        {open.some((i) => i.review) && <span>Kontrol gereken kayıtlar toplam dışında.</span>}
      </div>
      <div className="customer-form-actions">
        {canCreate && d.hasPending && !deferred && (
          <Button type="button" variant="ghost" onClick={() => setDeferred(true)}>
            Sonra tamamla
          </Button>
        )}
        {canCreate && (
          <Button asChild variant="outline">
            <Link to={url + '&new=1'}>Borç ve ilk ödeme</Link>
          </Button>
        )}
        {single && single.remainingMinor > 0 && !single.review && d.canManage && (
          <Button asChild>
            <Link to={url + '&receivable=' + encodeURIComponent(single.id) + '&collect=1'}>
              Ödeme ekle
            </Link>
          </Button>
        )}
        {!policyId && d.hasPending && d.canManage && (
          <span>Doğrulanacak açık vadeli poliçe var.</span>
        )}
        {!!d.items.length && (
          <Button asChild variant="outline">
            <Link
              to={
                url +
                (single && open.length === 1 ? '&receivable=' + encodeURIComponent(single.id) : '')
              }
            >
              Tahsilatları aç
            </Link>
          </Button>
        )}
      </div>
    </section>
  );
}
