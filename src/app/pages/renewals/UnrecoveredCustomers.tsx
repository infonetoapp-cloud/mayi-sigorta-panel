import { useEffect, useRef } from 'react';
import { useCustomerResource } from '../customers/customer-resource';
import { Link, useLocation } from 'react-router';
import type { z } from 'zod';
import {
  RENEWAL_ANALYSIS_API,
  unrecoveredCustomersSchema,
  type recoveryFollowupSchema,
} from '../../../shared/renewal-analysis';
import { useListReturn } from '../../components/layout/use-list-return';
import { Button } from '../../components/ui/button';
import { storedPolicyDate } from '../policies/policy-display';

type Filters = z.infer<typeof recoveryFollowupSchema>['filters'];
export function UnrecoveredCustomers({
  search,
  summaryUrl,
  count,
  pageLink,
  filters,
}: {
  search: string;
  summaryUrl: string;
  count?: number | null;
  pageLink: (cursor?: string) => string;
  filters: Filters;
}) {
  const location = useLocation();
  const { data, error, loading, reload } = useCustomerResource(
    RENEWAL_ANALYSIS_API + search,
    unrecoveredCustomersSchema,
  );
  const returnedCustomer: unknown = location.state?.recoveryReturnCustomer;
  const returnedId = typeof returnedCustomer === 'string' ? returnedCustomer : undefined;
  const { page, rememberPosition, listUrl, listPositionKey } = useListReturn(
    !!data,
    undefined,
    returnedId,
  );
  const title = useRef<HTMLHeadingElement>(null);
  const returning = typeof location.state?.listPositionKey === 'string';
  const paged = new URLSearchParams(search).has('cursor');
  useEffect(() => {
    if (returning || returnedId) return;
    title.current?.focus({ preventScroll: true });
    title.current?.scrollIntoView({ block: 'start' });
  }, [search, returning, returnedId]);

  return (
    <section
      className="renewal-analysis-card renewal-analysis-records"
      ref={page}
      aria-labelledby="unrecovered-customers"
    >
      <div className="renewal-analysis-section-heading">
        <h2 id="unrecovered-customers" ref={title} tabIndex={-1}>
          Geri kazanılamayan müşteriler
          {count != null ? ` · ${count.toLocaleString('tr-TR')} müşteri` : ''}
        </h2>
        <Link to={summaryUrl} preventScrollReset>
          Özete dön
        </Link>
      </div>
      <p>
        Geçen yıl aynı {filters.period === 'due' ? 'vade' : 'kapanış'} döneminde yenilenmeyen ve o
        kayıptan beri aynı branşta yeni poliçesi başlamayan müşteriler.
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
      {data && !data.items.length && <p>Bu seçimde geri kazanılamayan müşteri yok.</p>}
      {data?.items.map((row) => (
        <div className="recovery-followup-row" key={row.id}>
          <div className="recovery-followup-row-main">
            <div>
              <Link
                to={`/customers/${encodeURIComponent(row.id)}`}
                state={{ analysisCustomerList: listUrl, listPositionKey }}
                data-list-return-target={row.id}
                onClick={rememberPosition}
              >
                {row.name}
              </Link>
              <small>
                {row.branch} · {storedPolicyDate(row.lostOn)}
              </small>
            </div>
            {row.followup === 'OPTED_OUT' ? (
              <span>Müşteri iletişim istemiyor</span>
            ) : row.followup === 'OPEN' && row.openTaskId ? (
              <Link
                to={'/tasks/' + encodeURIComponent(row.openTaskId)}
                state={{ recoveryTaskOrigin: { to: listUrl, listPositionKey, customerId: row.id } }}
                data-list-return-target={row.id}
                onClick={rememberPosition}
              >
                Eski hatırlatma
              </Link>
            ) : (
              <Button asChild variant="outline">
                <Link
                  to={'/customers/' + encodeURIComponent(row.id)}
                  state={{ analysisCustomerList: listUrl, listPositionKey }}
                  onClick={rememberPosition}
                >
                  Müşteri kartı
                </Link>
              </Button>
            )}
          </div>
        </div>
      ))}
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
