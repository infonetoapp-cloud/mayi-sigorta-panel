import { ChevronRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router';
import { recoveredCustomersSchema, RENEWAL_ANALYSIS_API } from '../../../shared/renewal-analysis';
import { useListReturn } from '../../components/layout/use-list-return';
import { Button } from '../../components/ui/button';
import { useCustomerResource } from '../customers/customer-resource';
import { storedPolicyDate } from '../policies/policy-display';

const number = new Intl.NumberFormat('tr-TR');

export function RecoveredCustomers({
  search,
  summaryUrl,
  count,
  pageLink,
  byDueDate,
}: {
  search: string;
  summaryUrl: string;
  count?: number | null;
  pageLink: (cursor?: string) => string;
  byDueDate: boolean;
}) {
  const location = useLocation();
  const { data, error, loading, reload } = useCustomerResource(
    RENEWAL_ANALYSIS_API + search,
    recoveredCustomersSchema,
  );
  const { page, rememberPosition, listUrl, listPositionKey } = useListReturn(!!data);
  const title = useRef<HTMLHeadingElement>(null);
  const returning = typeof location.state?.listPositionKey === 'string';
  const paged = new URLSearchParams(search).has('cursor');
  useEffect(() => {
    if (returning) return;
    title.current?.focus({ preventScroll: true });
    title.current?.scrollIntoView({ block: 'start' });
  }, [search, returning]);
  return (
    <section
      className="renewal-analysis-card renewal-analysis-records"
      ref={page}
      aria-labelledby="recovered-customers"
    >
      <div className="renewal-analysis-section-heading">
        <h2 id="recovered-customers" ref={title} tabIndex={-1}>
          Geri kazanılan müşteriler{count != null ? ` · ${number.format(count)} müşteri` : ''}
        </h2>
        <Link to={summaryUrl} preventScrollReset>
          Özete dön
        </Link>
      </div>
      <p>
        Geçen yıl aynı {byDueDate ? 'vade' : 'kapanış'} döneminde yenilenmeyen ve bu dönemde aynı
        branşta yeni poliçesi başlayan müşteriler. Her müşteri bir kez sayılır.
      </p>
      {loading && <p role="status">Müşteriler yükleniyor…</p>}
      {error && (
        <div>
          <p role="alert">{error.message}</p>
          <Button variant="outline" onClick={reload}>
            Tekrar dene
          </Button>
        </div>
      )}
      {data && !data.items.length && <p>Bu seçimde geri kazanılan müşteri yok.</p>}
      {data && data.items.length > 0 && (
        <div className="renewal-analysis-record-list">
          {data.items.map(({ id, name, startedOn }) => (
            <Link
              key={id}
              to={`/customers/${encodeURIComponent(id)}`}
              state={{ analysisCustomerList: listUrl, listPositionKey }}
              data-list-return-target={id}
              onClick={rememberPosition}
              className="renewal-analysis-record renewal-analysis-customer"
            >
              <strong>{name}</strong>
              <span>
                <small>Yeni poliçe başlangıcı</small>
                {storedPolicyDate(startedOn)}
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </Link>
          ))}
        </div>
      )}
      {data && (paged || data.nextCursor) && (
        <nav className="renewal-analysis-pages" aria-label="Müşteri sayfaları">
          {paged && (
            <Link to={pageLink()} preventScrollReset>
              İlk müşteriler
            </Link>
          )}
          {data.nextCursor && (
            <Link to={pageLink(data.nextCursor)} preventScrollReset>
              Sonraki müşteriler
            </Link>
          )}
        </nav>
      )}
    </section>
  );
}
