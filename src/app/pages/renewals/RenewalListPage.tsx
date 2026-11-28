import { Link, useSearchParams } from 'react-router';
import { ArrowRight, ChevronFirst, ChevronRight, Search, SlidersHorizontal } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { PageHeader } from '../../components/layout/PageContainer';
import { useListReturn } from '../../components/layout/use-list-return';
import { Button } from '../../components/ui/button';
import { RecordStatus } from '../../components/ui/record-status';
import { useCustomerResource } from '../customers/customer-resource';
import { storedPolicyDate } from '../policies/policy-display';
import { RenewalStatus } from './RenewalStatus';
import { renewalBrowsePageSchema } from './renewal-browse-schemas';
import { renewalWorkAction } from '../today-work/work-presentation';
import { renewalStateLabels } from '../../../shared/renewal-browsing';
import {
  deadlinePresentation,
  deadlineViews,
  istanbulDay,
  shiftDeadlineDay,
} from './renewal-deadline';
export default function RenewalListPage() {
  const [params, setParams] = useSearchParams();
  const dateErrorId = useId();
  const dateStart = useRef<HTMLInputElement>(null);
  const [invalidDraft, setInvalidDraft] = useState(false);
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const invalidUrlRange = !!from && !!to && from > to;
  const dateError = invalidDraft || invalidUrlRange;
  const currentView =
    (params.get('view') !== 'CLOSED' &&
      deadlineViews.find((view) => view.id === params.get('vade'))) ||
    deadlineViews[0];
  const today = istanbulDay();
  const query = new URLSearchParams(params);
  query.delete('vade');
  const minimum = shiftDeadlineDay(today, currentView.start);
  const maximum = shiftDeadlineDay(today, currentView.end);
  const effectiveFrom = minimum && (!from || from < minimum) ? minimum : from;
  const effectiveTo = maximum && (!to || to > maximum) ? maximum : to;
  if (effectiveFrom) query.set('from', effectiveFrom);
  if (effectiveTo) query.set('to', effectiveTo);
  const disjoint = !!effectiveFrom && !!effectiveTo && effectiveFrom > effectiveTo;
  query.set('limit', '20');
  const { data, error, loading, reload } = useCustomerResource(
    invalidUrlRange || disjoint ? null : '/api/renewals?' + query.toString(),
    renewalBrowsePageSchema,
  );
  const {
    page: pageRef,
    tableRegion,
    rememberPosition,
    listUrl,
    listPositionKey,
    advanced: dateFields,
  } = useListReturn(!!data);
  const detailState = { renewalList: listUrl, listPositionKey };
  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget),
      next = new URLSearchParams();
    for (const key of ['q', 'view', 'from', 'to']) {
      const value = String(fields.get(key) ?? '').trim();
      if (value) next.set(key, value);
    }
    const start = next.get('from');
    const end = next.get('to');
    if (start && end && start > end) {
      setInvalidDraft(true);
      if (dateFields.current) dateFields.current.open = true;
      dateStart.current?.focus();
      return;
    }
    setInvalidDraft(false);
    if (params.get('customerId')) next.set('customerId', params.get('customerId')!);
    if (currentView.id !== 'all' && next.get('view') !== 'CLOSED') next.set('vade', currentView.id);
    setParams(next);
  }
  function page(cursor: string | null) {
    const next = new URLSearchParams(params);
    if (cursor) next.set('cursor', cursor);
    else next.delete('cursor');
    setParams(next);
  }
  return (
    <div className="customer-modern renewal-browsing renewal-list-page" ref={pageRef}>
      <PageHeader
        title="Yenilemeler"
        description="Vadesi yaklaşan poliçeler ve sıradaki işlemler."
        action={
          <Button variant="outline" asChild>
            <Link to="/today-work">
              Takip kuyruğu <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        }
      />
      {params.get('view') !== 'CLOSED' && (
        <div
          className="renewal-deadline-filter"
          role="group"
          aria-label="Poliçe vadesine göre filtrele"
        >
          {deadlineViews.map(({ id, label }) => (
            <Button
              key={id}
              variant="ghost"
              aria-pressed={currentView.id === id}
              onClick={() => {
                const next = new URLSearchParams(params);
                next.delete('cursor');
                if (id === 'all') next.delete('vade');
                else next.set('vade', id);
                setParams(next);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      )}
      <form
        className="renewal-filters"
        aria-label="Yenileme filtreleri"
        method="get"
        action="/renewals"
        onSubmit={filter}
        key={[params.get('view'), params.get('q'), params.get('from'), params.get('to')].join(':')}
      >
        <div className="renewal-filter-bar">
          <label className="renewal-search">
            <span className="sr-only">Müşteri veya poliçe no</span>
            <Search size={18} aria-hidden="true" />
            <input
              type="search"
              name="q"
              placeholder="Ad veya poliçe no"
              maxLength={80}
              defaultValue={params.get('q') ?? ''}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </label>
          <Button type="submit" className="directory-search-submit">
            <Search aria-hidden="true" />
            Ara
          </Button>
        </div>
        <details
          className="renewal-date-filters directory-filter"
          ref={dateFields}
          open={invalidUrlRange}
        >
          <summary>
            <SlidersHorizontal size={16} aria-hidden="true" /> Filtreler
            {(from || to) && (
              <small>
                {from ? storedPolicyDate(from) : 'Başlangıç açık'} –{' '}
                {to ? storedPolicyDate(to) : 'Bitiş açık'}
              </small>
            )}
          </summary>
          <div className="directory-filter-fields">
            <label>
              Yenileme durumu
              <select name="view" defaultValue={params.get('view') ?? 'OPEN'}>
                <option value="OPEN">Açık yenilemeler</option>
                <option value="CLOSED">Tamamlanan yenilemeler</option>
                <option value="ALL">Tüm yenilemeler</option>
              </select>
            </label>
            <label>
              Poliçe bitişi — başlangıç
              <input
                ref={dateStart}
                type="date"
                name="from"
                defaultValue={from}
                aria-invalid={dateError || undefined}
                aria-describedby={dateError ? dateErrorId : undefined}
                onChange={() => setInvalidDraft(false)}
              />
            </label>
            <label>
              Poliçe bitişi — son
              <input
                type="date"
                name="to"
                defaultValue={to}
                aria-invalid={dateError || undefined}
                aria-describedby={dateError ? dateErrorId : undefined}
                onChange={() => setInvalidDraft(false)}
              />
            </label>
          </div>
          <Button type="submit">Filtreleri uygula</Button>
        </details>
        {(from ||
          to ||
          params.get('q') ||
          (params.get('view') && params.get('view') !== 'OPEN')) && (
          <Button
            variant="ghost"
            onClick={() => {
              setInvalidDraft(false);
              setParams(params.get('customerId') ? { customerId: params.get('customerId')! } : {});
            }}
          >
            Filtreleri temizle
          </Button>
        )}
      </form>
      {dateError && (
        <p id={dateErrorId} role="alert">
          Başlangıç tarihi bitiş tarihinden sonra olamaz.
        </p>
      )}
      {loading && <p role="status">Yenilemeler yükleniyor…</p>}
      {disjoint && !invalidUrlRange && (
        <p role="status">Vade filtresi ile seçilen tarih aralığı kesişmiyor.</p>
      )}
      {error && (
        <div>
          <p role="alert">{error.message}</p>
          <div className="customer-pagination">
            {error.status >= 500 && (
              <Button variant="outline" onClick={reload}>
                Yenilemeleri yeniden yükle
              </Button>
            )}
            {params.has('cursor') && (error.status >= 500 || error.status === 400) && (
              <Button variant="outline" onClick={() => page(null)}>
                İlk sayfaya dön
              </Button>
            )}
          </div>
        </div>
      )}
      {data && (
        <>
          <p role="status" className="sr-only">
            Bu sayfada {data.items.length} yenileme gösteriliyor.
          </p>
          <div
            className="renewal-table-wrapper"
            ref={tableRegion}
            role="region"
            aria-labelledby="renewal-list-caption"
            tabIndex={0}
          >
            <table className="renewal-table" role="table">
              <caption id="renewal-list-caption" className="sr-only">
                Yenileme kayıtları
              </caption>
              <thead>
                <tr>
                  <th scope="col">Müşteri</th>
                  <th scope="col">Branş</th>
                  <th scope="col">Poliçe vadesi</th>
                  <th scope="col">Kalan süre</th>
                  <th scope="col">Sıradaki işlem</th>
                  <th scope="col">İşlem</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {data.items.map((item) => {
                  const deadline = deadlinePresentation(item.policy.endDate, today);
                  const nextAction = item.isOpen ? renewalWorkAction(item.state) : undefined;
                  const detailUrl =
                    '/renewals/' +
                    encodeURIComponent(item.id) +
                    (nextAction ? '?section=' + nextAction.section : '');
                  return (
                    <tr key={item.id} role="row">
                      <th scope="row" role="rowheader">
                        <Link
                          className="customer-name"
                          to={detailUrl}
                          state={detailState}
                          data-list-return-target={item.id + ':customer'}
                          onClick={rememberPosition}
                        >
                          {item.customer.displayName}
                        </Link>
                        <small>
                          {item.policy.number} · {item.policy.insurerName}
                        </small>
                      </th>
                      <td role="cell" data-label="Branş">
                        {item.policy.branchName}
                      </td>
                      <td role="cell" data-label="Poliçe vadesi" className="renewal-table-date">
                        <time dateTime={item.policy.endDate}>
                          {storedPolicyDate(item.policy.endDate)}
                        </time>
                      </td>
                      <td role="cell" data-label="Kalan süre">
                        {item.isOpen ? (
                          <RecordStatus tone={deadline.tone}>{deadline.text}</RecordStatus>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td role="cell" data-label="Sıradaki işlem" className="renewal-table-status">
                        {item.isOpen ? (
                          <strong>{renewalStateLabels[item.state]}</strong>
                        ) : (
                          <RenewalStatus state={item.state} />
                        )}
                        {item.parentArchived && <small>Arşiv kaydı</small>}
                      </td>
                      <td role="cell" data-label="İşlem" className="renewal-table-action">
                        <Button asChild variant="outline">
                          <Link
                            aria-label={item.customer.displayName + ' yenilemesini aç'}
                            to={detailUrl}
                            state={detailState}
                            data-list-return-target={item.id + ':detail'}
                            onClick={rememberPosition}
                          >
                            {nextAction?.label ?? 'Yenilemeyi aç'} <ArrowRight aria-hidden="true" />
                          </Link>
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {data.items.length === 0 && <p>Seçtiğiniz filtrelere uygun yenileme bulunamadı.</p>}
          {(params.has('cursor') || data.nextCursor) && (
            <nav className="customer-list-pagination" aria-label="Yenileme listesi sayfaları">
              <Button
                variant="outline"
                size="icon"
                title="İlk sayfa"
                aria-label="İlk sayfa"
                disabled={!params.has('cursor')}
                onClick={() => page(null)}
              >
                <ChevronFirst aria-hidden="true" />
              </Button>
              <Button
                variant="outline"
                size="icon"
                title="Sonraki yenilemeler"
                aria-label="Sonraki yenilemeler"
                disabled={!data.nextCursor}
                onClick={() => page(data.nextCursor)}
              >
                <ChevronRight aria-hidden="true" />
              </Button>
            </nav>
          )}
        </>
      )}
    </div>
  );
}
