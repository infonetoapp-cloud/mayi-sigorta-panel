import { Link, useLocation, useSearchParams } from 'react-router';
import {
  ArrowRight,
  BarChart3,
  ChevronFirst,
  ChevronRight,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { PageHeader } from '../../components/layout/PageContainer';
import { useListReturn } from '../../components/layout/use-list-return';
import { Button } from '../../components/ui/button';
import { useCustomerResource } from '../customers/customer-resource';
import { storedPolicyDate } from '../policies/policy-display';
import { RenewalRowActions } from './RenewalRowActions';
import { RenewalStatus } from './RenewalStatus';
import { RenewalDeadlineIcon, RenewalDeadlineStatus } from './RenewalDeadlineStatus';
import { renewalBrowsePageSchema } from './renewal-browse-schemas';
import { interactionTime } from '../today-work/interaction-model';
import { FollowupQueueButton } from '../today-work/FollowupQueueButton';
import type { RenewalBrowseItem } from '../../../shared/renewal-browsing';
import { WorkStatus } from '../today-work/work-presentation';
import { RENEWAL_ANALYSIS_PATH } from '../../../shared/renewal-analysis';
import {
  deadlinePresentation,
  deadlineViews,
  istanbulDay,
  isEarlyForRenewal,
  shiftDeadlineDay,
} from './renewal-deadline';
export default function RenewalListPage({ owner = false }: { owner?: boolean }) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const dateErrorId = useId();
  const dateStart = useRef<HTMLInputElement>(null);
  const [invalidDraft, setInvalidDraft] = useState(false);
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const invalidUrlRange = !!from && !!to && from > to;
  const dateError = invalidDraft || invalidUrlRange;
  const viewMode = params.get('view');
  const deadlineFilter = !viewMode || viewMode === 'OPEN' || viewMode === 'ALL';
  const currentView =
    (deadlineFilter && deadlineViews.find((view) => view.id === params.get('vade'))) ||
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
  } = useListReturn(!!data, undefined, undefined, undefined, true);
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
    if (currentView.id !== 'all' && ['OPEN', 'ALL'].includes(next.get('view') ?? 'OPEN'))
      next.set('vade', currentView.id);
    setParams(next);
  }
  function page(cursor: string | null) {
    const next = new URLSearchParams(params);
    if (cursor) next.set('cursor', cursor);
    else next.delete('cursor');
    setParams(next);
  }
  // Switching between Açık / Yenilenmeyenler / Sonraki dönem is not a filter.
  const filtered = !!(from || to || params.get('q') || params.get('vade'));
  return (
    <div className="customer-modern renewal-browsing renewal-list-page" ref={pageRef}>
      <PageHeader
        title="Yenilemeler"
        description="Vadesi yaklaşan poliçeler ve sıradaki işlemler."
        action={
          <div className="renewal-list-heading-actions">
            <Button asChild variant="outline">
              <Link to={RENEWAL_ANALYSIS_PATH}>
                <BarChart3 size={16} aria-hidden="true" /> Yenileme Analizi
              </Link>
            </Button>
            <FollowupQueueButton owner={owner} onOpen={rememberPosition} />
          </div>
        }
      />
      {typeof location.state?.renewalNotice === 'string' && (
        <p role="status">{location.state.renewalNotice}</p>
      )}
      <div role="group" aria-label="Yenileme listesi" className="renewal-section-switch">
        {(
          [
            ['OPEN', 'Açık yenilemeler'],
            ['LOST', 'Yenilenmeyenler'],
            ['NEXT', 'Sonraki dönem'],
          ] as const
        ).map(([mode, label]) => (
          <Button
            variant="ghost"
            key={mode}
            aria-pressed={(viewMode ?? 'OPEN') === mode}
            onClick={() => {
              const next = new URLSearchParams(params);
              for (const key of ['cursor', 'vade', 'from', 'to']) next.delete(key);
              if (mode === 'OPEN') next.delete('view');
              else next.set('view', mode);
              setParams(next);
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      {deadlineFilter && (
        <div
          className="renewal-deadline-filter"
          role="group"
          aria-label="Poliçe vadesine göre filtrele"
        >
          {deadlineViews.map(({ id, label, tone }) => (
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
              <RenewalDeadlineIcon tone={tone} />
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
              minLength={2}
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
                <option value="LOST">Yenilenmeyenler</option>
                <option value="NEXT">Sonraki dönem</option>
                <option value="ALL">Tüm yenilemeler</option>
              </select>
            </label>
            <label>
              {viewMode === 'NEXT' ? 'Takip zamanı — başlangıç' : 'Poliçe bitişi — başlangıç'}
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
              {viewMode === 'NEXT' ? 'Takip zamanı — son' : 'Poliçe bitişi — son'}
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
        {filtered && (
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
                  <th scope="col">{viewMode === 'NEXT' ? 'Takip zamanı' : 'Poliçe vadesi'}</th>
                  <th scope="col">Kalan süre</th>
                  <th scope="col">
                    {viewMode === 'LOST' || viewMode === 'NEXT' ? 'Durum' : 'Sıradaki takip'}
                  </th>
                  <th scope="col">İşlem</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {data.items.map((item) => {
                  const deadline = deadlinePresentation(item.policy.endDate, today);
                  const detailUrl =
                    '/renewals/' +
                    encodeURIComponent(item.id) +
                    (item.isOpen ? '?section=communication' : '');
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
                      <td role="cell" data-label="Branş" className="renewal-table-branch">
                        {item.policy.branchName}
                      </td>
                      <td
                        role="cell"
                        data-label={viewMode === 'NEXT' ? 'Takip zamanı' : 'Poliçe vadesi'}
                        className="renewal-table-date"
                      >
                        <time dateTime={item.nextFollowup?.dueAt ?? item.policy.endDate}>
                          {item.nextFollowup
                            ? interactionTime(item.nextFollowup.dueAt)
                            : storedPolicyDate(item.policy.endDate)}
                        </time>
                      </td>
                      <td role="cell" data-label="Kalan süre" className="renewal-table-deadline">
                        {item.isOpen ? <RenewalDeadlineStatus {...deadline} /> : '—'}
                      </td>
                      <td
                        role="cell"
                        data-label={item.isOpen ? 'Sıradaki takip' : 'Durum'}
                        className="renewal-table-status"
                      >
                        {item.isOpen ? (
                          <RenewalFollowupCell item={item} />
                        ) : (
                          <RenewalStatus state={item.state} />
                        )}
                        {item.parentArchived && <small>İşleme kapalı</small>}
                      </td>
                      <td role="cell" data-label="İşlem" className="renewal-table-action">
                        {item.isOpen ? (
                          <RenewalRowActions
                            renewalId={item.id}
                            renewalStartsLabel={
                              isEarlyForRenewal(item.renewalAvailableOn, today)
                                ? storedPolicyDate(item.renewalAvailableOn!)
                                : undefined
                            }
                            detailState={detailState}
                            rememberPosition={rememberPosition}
                          />
                        ) : (
                          <Button asChild variant="outline">
                            <Link
                              to={
                                item.nextFollowup
                                  ? '/sales-cases/' + encodeURIComponent(item.nextFollowup.caseId)
                                  : detailUrl
                              }
                              state={detailState}
                              data-list-return-target={item.id + ':detail'}
                              onClick={rememberPosition}
                            >
                              {item.nextFollowup ? 'Takibi aç' : 'Ayrıntıyı gör'}{' '}
                              <ArrowRight aria-hidden="true" />
                            </Link>
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {data.items.length === 0 && (
            <p>
              {filtered
                ? 'Seçtiğiniz filtrelere uygun yenileme bulunamadı.'
                : viewMode === 'LOST'
                  ? 'Yenilenmedi olarak kapanan yenileme yok.'
                  : viewMode === 'NEXT'
                    ? 'Planlanmış sonraki dönem takibi yok.'
                    : 'Açık yenileme yok.'}
            </p>
          )}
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

/** The next step for an open renewal: its follow-up time, or a clear warning when none is planned. */
function RenewalFollowupCell({ item }: { item: RenewalBrowseItem }) {
  if (item.followupDueAt) {
    const late = Date.parse(item.followupDueAt) < Date.now();
    return (
      <span className="renewal-followup-cell">
        <time dateTime={item.followupDueAt}>{interactionTime(item.followupDueAt)}</time>
        {late && <WorkStatus bucket="OVERDUE" />}
      </span>
    );
  }
  if (item.followupKnown)
    return <strong className="renewal-followup-missing">Takip planlanmadı</strong>;
  return <span>—</span>;
}
