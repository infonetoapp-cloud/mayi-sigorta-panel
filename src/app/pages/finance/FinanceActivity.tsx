import { useState } from 'react';
import { Link } from 'react-router';
import { financeMethodLabels, financeReasons } from '../../../shared/finance';
import { Button } from '../../components/ui/button';
import { useCustomerResource } from '../customers/customer-resource';
import { policyDate, policyMoney } from '../policies/policy-display';
import { useRenewalResume } from '../renewals/use-renewal-resume';
import { activityRead, pendingRead } from './finance-read-schemas';

function Pages({
  offset,
  more,
  change,
}: {
  offset: number;
  more: boolean;
  change: (n: number) => void;
}) {
  return offset > 0 || more ? (
    <div className="customer-form-actions">
      <Button variant="outline" disabled={!offset} onClick={() => change(offset - 25)}>
        Önceki
      </Button>
      <span>{offset / 25 + 1}. sayfa</span>
      <Button variant="outline" disabled={!more} onClick={() => change(offset + 25)}>
        Sonraki
      </Button>
    </div>
  ) : null;
}

export function Pending() {
  const [offset, setOffset] = useState(0);
  const result = useCustomerResource('/api/finance/pending?offset=' + offset, pendingRead);
  useRenewalResume(!result.loading, result.reload);
  return (
    <section className="finance-record">
      <h2>Borç bilgisi bekleyenler</h2>
      <p className="operation-meta">
        Bu açık vadeli poliçeler için henüz borç onaylanmadı. Primler alacak toplamına eklenmedi.
      </p>
      {result.error && (
        <Button variant="outline" onClick={result.reload}>
          Bekleyenleri yeniden yükle
        </Button>
      )}
      {result.loading && <p role="status">Poliçeler kontrol ediliyor…</p>}
      {result.data && (
        <>
          {!result.data.items.length && <p>Bu sayfada bekleyen poliçe yok.</p>}
          {result.data.items.map((p) => (
            <div key={p.policyId} className="finance-movement">
              <div>
                <strong>{p.customerName}</strong>
                <small>
                  {p.branchName} · {p.policyNumber} {p.plate} · {policyDate(p.startDate)}
                </small>
              </div>
              <span>Prim {policyMoney(p.premiumMinor, p.currency)}</span>
              <Button asChild variant="outline">
                <Link
                  to={
                    '/finance?' +
                    new URLSearchParams({
                      view: 'ALL',
                      policyId: p.policyId,
                      customerId: p.customerId,
                      new: '1',
                    })
                  }
                >
                  Borç ve ilk ödeme
                </Link>
              </Button>
            </div>
          ))}
          <Pages offset={offset} more={result.data.more} change={setOffset} />
        </>
      )}
    </section>
  );
}

export function Activity({
  today,
  visible,
  open,
}: {
  today: string;
  visible: boolean;
  open: (id: string) => void;
}) {
  const [from, setFrom] = useState(today),
    [to, setTo] = useState(today),
    [offset, setOffset] = useState(0);
  const valid = from && to && from <= to && to <= today;
  const result = useCustomerResource(
    valid && visible
      ? '/api/finance/activity?' + new URLSearchParams({ from, to, offset: String(offset) })
      : null,
    activityRead,
  );
  useRenewalResume(!!valid && visible && !result.loading, result.reload);
  const data = result.data;
  function range(start: string, end: string) {
    setFrom(start);
    setTo(end);
    setOffset(0);
  }
  const month = today.slice(0, 8) + '01';
  return (
    <>
      <div className="finance-filters finance-period">
        <Button
          variant={from === today && to === today ? 'default' : 'outline'}
          onClick={() => range(today, today)}
        >
          Bugün alınan
        </Button>
        <Button variant="outline" onClick={() => range(month, today)}>
          Bu ay
        </Button>
        <label>
          Başlangıç
          <input type="date" max={today} value={from} onChange={(e) => range(e.target.value, to)} />
        </label>
        <label>
          Bitiş
          <input type="date" max={today} value={to} onChange={(e) => range(from, e.target.value)} />
        </label>
      </div>
      {!valid && <p role="alert">Bugün veya öncesinde geçerli bir tarih aralığı seçin.</p>}
      {result.loading && <p role="status">Ödemeler yükleniyor…</p>}
      {result.error && (
        <div role="alert">
          {result.error.message}{' '}
          <Button variant="outline" onClick={result.reload}>
            Tekrar dene
          </Button>
        </div>
      )}
      {data && (
        <>
          {Array.from(new Set(data.totals.map((t) => t.currency))).map((currency) => {
            const methods = data.totals.filter((t) => t.currency === currency);
            const paid = methods.reduce((n, t) => n + t.paid, 0),
              reversed = methods.reduce((n, t) => n + t.reversed, 0);
            return (
              <section className="finance-record" key={currency}>
                <dl className="finance-balance">
                  <div className="finance-balance-key">
                    <dt>Net tahsilat</dt>
                    <dd>{policyMoney(paid - reversed, currency)}</dd>
                  </div>
                  <div>
                    <dt>Alınan</dt>
                    <dd>{policyMoney(paid, currency)}</dd>
                  </div>
                  <div>
                    <dt>Geri alınan kayıtlar</dt>
                    <dd>{policyMoney(reversed, currency)}</dd>
                  </div>
                </dl>
                <div className="finance-split">
                  {methods.map((t) => (
                    <span key={t.method}>
                      {financeMethodLabels[t.method]}{' '}
                      <b>{policyMoney(t.paid - t.reversed, currency)}</b>
                    </span>
                  ))}
                </div>
              </section>
            );
          })}
          <section className="finance-record">
            <h2>Ödeme hareketleri</h2>
            <p className="operation-meta">
              Ödemeler alındığı tarihe, düzeltmeler yapıldığı güne yazılır. Kapanan borçlar
              dahildir.
            </p>
            {!data.items.length && <p>Bu aralıkta ödeme hareketi yok.</p>}
            {data.items.map((e) => (
              <div className="finance-movement" key={e.id}>
                <div>
                  <strong>{e.customerName}</strong>
                  <small>
                    {e.branchName} · {e.policyNumber} {e.plate}
                  </small>
                  <small>
                    {policyDate(e.receivedDate)} · {e.actorName}
                  </small>
                </div>
                <div>
                  <strong className={e.kind === 'REVERSAL' ? 'finance-late' : ''}>
                    {e.kind === 'REVERSAL' ? '−' : ''}
                    {policyMoney(e.amountMinor, e.currency)}
                  </strong>
                  <small>{financeMethodLabels[e.method]}</small>
                  {e.originalDate && (
                    <small>
                      {policyDate(e.originalDate)} tarihli kayıt geri alındı ·{' '}
                      {e.reasonCode && financeReasons[e.reasonCode]}
                    </small>
                  )}
                </div>
                <Button variant="outline" onClick={() => open(e.receivableId)}>
                  Detayı aç
                </Button>
              </div>
            ))}
            <Pages offset={offset} more={data.more} change={setOffset} />
          </section>
        </>
      )}
    </>
  );
}
