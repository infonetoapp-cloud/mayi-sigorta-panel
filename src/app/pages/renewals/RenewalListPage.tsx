import { RenewalInbox } from './RenewalInbox';
import { Link, useSearchParams } from 'react-router';
import { useCan } from '../../access';
import { RenewalReturnNotice } from '../policies/PolicyNextSteps';
import {
  ArrowRight,
  BarChart3,
  CalendarClock,
  ChevronFirst,
  ChevronRight,
  FilterX,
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
import { useRenewalResume } from './use-renewal-resume';
import { RenewalContact } from './RenewalContact';
import { RenewalStatus } from './RenewalStatus';
import { RenewalDeadlineIcon, RenewalDeadlineStatus } from './RenewalDeadlineStatus';
import { renewalBrowsePageSchema } from './renewal-browse-schemas';
import { interactionTime } from '../today-work/interaction-model';
import { TrackingPanel } from '../sales/TrackingPanel';
import { FollowupQueueButton } from '../today-work/FollowupQueueButton';
import type { RenewalBrowseItem } from '../../../shared/renewal-browsing';
import { istanbulToday } from '../../../shared/customer-profile';
import { RENEWAL_ANALYSIS_PATH } from '../../../shared/renewal-analysis';
import {
  deadlinePresentation,
  deadlineViews,
  istanbulDay,
  isEarlyForRenewal,
  shiftDeadlineDay,
} from './renewal-deadline';
export default function RenewalListPage({ owner = false }: { owner?: boolean }) {
  const [params] = useSearchParams();
  // Historic report and filtered links still need their original scope.
  if (!['view', 'vade', 'from', 'to', 'policyId', 'cursor'].some((key) => params.has(key)))
    return <RenewalInbox owner={owner} />;
  return <FilteredRenewals owner={owner} />;
}
function FilteredRenewals({ owner }: { owner: boolean }) {
  const canRenew = useCan('renewal.close_won');
  const [params, setParams] = useSearchParams();
  const dateErrorId = useId();
  const dateStart = useRef<HTMLInputElement>(null);
  const [invalidDraft, setInvalidDraft] = useState(false);
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const invalidUrlRange = !!from && !!to && from > to;
  const dateError = invalidDraft || invalidUrlRange;
  const viewMode = params.get('view');
  const portfolio = viewMode === 'PORTFOLIO';
  const personal = viewMode === 'NEXT';
  const upcoming = portfolio || personal;
  const dateLabel = personal ? 'Takip zamanı' : portfolio ? 'Sonraki vade' : 'Poliçe bitişi';
  const deadlineFilter = !viewMode || viewMode === 'OPEN' || viewMode === 'ALL' || portfolio;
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
  const { data, error, loading, reload, revalidate } = useCustomerResource(
    invalidUrlRange || disjoint ? null : '/api/renewals?' + query.toString(),
    renewalBrowsePageSchema,
  );
  useRenewalResume(!loading && !invalidUrlRange && !disjoint, revalidate);
  const {
    page: pageRef,
    tableRegion,
    rememberPosition,
    listUrl,
    listPositionKey,
    advanced: dateFields,
  } = useListReturn(!!data, undefined, undefined, undefined, true);
  const detailState = { renewalList: listUrl, listPositionKey };
  const trackingFilters = new URLSearchParams();
  for (const key of ['from', 'to', 'q', 'customerId']) {
    const value = query.get(key);
    if (value) trackingFilters.set(key, value);
  }
  function switchView(mode: string) {
    const next = new URLSearchParams(params);
    for (const key of ['cursor', 'vade', 'from', 'to']) next.delete(key);
    if (mode === 'OPEN') next.delete('view');
    else next.set('view', mode);
    setInvalidDraft(false);
    setParams(next);
  }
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
    if (
      currentView.id !== 'all' &&
      ['OPEN', 'ALL', 'PORTFOLIO'].includes(next.get('view') ?? 'OPEN')
    )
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
  const dateFiltered = !!(from || to || params.get('vade'));
  const filtered = !!params.get('q') || dateFiltered;
  const broadenSearch =
    params.get('q') && !params.has('cursor') && (dateFiltered || (!upcoming && viewMode !== 'ALL'));
  const viewDescription: Record<string, string> = {
    ALL: 'Açık ve kapanmış yenilemeler birlikte gösteriliyor.',
    CLOSED: 'Sonuçlandırılmış yenilemeler.',
    LOST: 'Geçmişte yenilenmeyen poliçeler. Tekrar aramak için Sonraki dönem’e geçin.',
    NEXT: 'Size atanan sonraki dönem takipleri, arama saatine göre sıralanır.',
    PORTFOLIO: 'Yeniden arayabileceğiniz müşteriler, yaklaşan vadelerine göre sıralanır.',
  };
  return (
    <div className="customer-modern renewal-browsing renewal-list-page" ref={pageRef}>
      <PageHeader
        title="Yenilemeler"
        description={
          viewMode && Object.hasOwn(viewDescription, viewMode)
            ? viewDescription[viewMode]
            : undefined
        }
        action={
          <div className="renewal-list-heading-actions" data-compact={!upcoming}>
            <Button asChild variant="outline">
              <Link to={RENEWAL_ANALYSIS_PATH} aria-label="Yenileme Analizi">
                <BarChart3 size={16} aria-hidden="true" />{' '}
                <span className="renewal-action-full">Yenileme Analizi</span>
                <span className="renewal-action-short">Analiz</span>
              </Link>
            </Button>
            {upcoming ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => switchView(personal ? 'PORTFOLIO' : 'NEXT')}
              >
                <CalendarClock size={16} aria-hidden="true" />
                {personal ? 'Acente fırsatlarına dön' : 'Arama takvimim'}
              </Button>
            ) : (
              <FollowupQueueButton owner={owner} onOpen={rememberPosition} />
            )}
          </div>
        }
      />
      <RenewalReturnNotice />
      <div role="group" aria-label="Yenileme listesi" className="renewal-section-switch">
        {(
          [
            ['OPEN', 'Açık yenilemeler'],
            ['PORTFOLIO', 'Sonraki dönem'],
            ['LOST', 'Yenilenmeyenler'],
          ] as const
        ).map(([mode, label]) => (
          <Button
            variant="ghost"
            key={mode}
            aria-pressed={mode === 'PORTFOLIO' ? upcoming : (viewMode ?? 'OPEN') === mode}
            onClick={() => switchView(mode)}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="renewal-time-tools">
        {deadlineFilter && (
          <div
            className="renewal-deadline-filter"
            role="group"
            aria-label={
              portfolio ? 'Sonraki vadeye göre filtrele' : 'Poliçe vadesine göre filtrele'
            }
          >
            {deadlineViews.map(({ id, label, tone }) => (
              <Button
                key={id}
                variant="ghost"
                data-view={id}
                aria-pressed={currentView.id === id}
                onClick={() => {
                  const next = new URLSearchParams(params);
                  next.delete('cursor');
                  setInvalidDraft(false);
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
      </div>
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
            <span className="sr-only">Müşteri, telefon, plaka veya poliçe no</span>
            <Search size={18} aria-hidden="true" />
            <input
              type="search"
              name="q"
              placeholder="Ad, tel, plaka, poliçe no"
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
            <span>Ara</span>
          </Button>
        </div>
        <details
          className="renewal-date-filters directory-filter"
          ref={dateFields}
          open={invalidUrlRange}
        >
          <summary>
            <SlidersHorizontal size={16} aria-hidden="true" /> <span>Filtreler</span>
            {(from || to) && (
              <small>
                {from ? storedPolicyDate(from) : 'Başlangıç açık'} –{' '}
                {to ? storedPolicyDate(to) : 'Bitiş açık'}
              </small>
            )}
          </summary>
          <div className="directory-filter-fields">
            {upcoming ? (
              <input type="hidden" name="view" value={viewMode} />
            ) : (
              <label>
                Yenileme durumu
                <select name="view" defaultValue={params.get('view') ?? 'OPEN'}>
                  <option value="OPEN">Açık yenilemeler</option>
                  <option value="CLOSED">Tamamlanan yenilemeler</option>
                  <option value="LOST">Yenilenmeyenler</option>
                  <option value="PORTFOLIO">Sonraki dönem</option>
                  <option value="ALL">Tüm yenilemeler</option>
                </select>
              </label>
            )}
            <label>
              {dateLabel} — başlangıç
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
              {dateLabel} — son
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
            type="button"
            className="renewal-clear-filters"
            title="Filtreleri temizle"
            onClick={() => {
              setInvalidDraft(false);
              const clean = new URLSearchParams();
              if (viewMode) clean.set('view', viewMode);
              if (params.get('customerId')) clean.set('customerId', params.get('customerId')!);
              setParams(clean);
            }}
          >
            <FilterX aria-hidden="true" />
            <span>Filtreleri temizle</span>
          </Button>
        )}
      </form>
      {dateError && (
        <p id={dateErrorId} role="alert">
          Başlangıç tarihi bitiş tarihinden sonra olamaz.
        </p>
      )}
      {!dateError &&
        !disjoint &&
        !params.has('policyId') &&
        !params.has('cursor') &&
        (!viewMode || viewMode === 'OPEN' || portfolio) && (
          <TrackingPanel
            filters={trackingFilters.toString()}
            portfolio={portfolio}
            back={detailState}
          />
        )}
      {loading && <p role="status">Yenilemeler yükleniyor…</p>}
      {disjoint && !invalidUrlRange && (
        <div className="renewal-empty">
          <p role="status">“{currentView.label}” seçimi girdiğiniz tarihlerin dışında kalıyor.</p>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              const next = new URLSearchParams(params);
              next.delete('vade');
              next.delete('cursor');
              setParams(next);
            }}
          >
            Girdiğim tarihleri kullan
          </Button>
        </div>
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
            <table className="renewal-table" role="table" data-view={viewMode}>
              <caption id="renewal-list-caption" className="sr-only">
                Yenileme kayıtları
              </caption>
              <thead>
                <tr>
                  <th scope="col">Müşteri</th>
                  <th scope="col">Branş</th>
                  <th scope="col">{upcoming ? dateLabel : 'Poliçe vadesi'}</th>
                  <th scope="col">{viewMode === 'NEXT' ? 'Takibe kalan' : 'Kalan süre'}</th>
                  <th scope="col">
                    {portfolio
                      ? 'İletişim'
                      : viewMode === 'NEXT'
                        ? 'Sonraki vade'
                        : viewMode === 'LOST' || viewMode === 'CLOSED'
                          ? 'Durum'
                          : viewMode === 'ALL'
                            ? 'Takip / durum'
                            : 'Sıradaki takip'}
                  </th>
                  <th scope="col">İşlem</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {data.items.map((item) => {
                  const next = item.nextFollowup;
                  const opportunity = item.opportunity;
                  const date = portfolio ? opportunity?.cycleDate : item.policy.endDate;
                  const currentCase = opportunity?.caseId ?? next?.caseId;
                  const reminderDay = next && istanbulToday(new Date(next.dueAt));
                  const deadline =
                    reminderDay === today && next
                      ? Date.parse(next.dueAt) < Date.now()
                        ? { text: 'Saati geçti', tone: 'danger' as const }
                        : { text: 'Bugün', tone: 'waiting' as const }
                      : deadlinePresentation(reminderDay ?? date ?? '', today);
                  const detailUrl =
                    '/renewals/' +
                    encodeURIComponent(item.id) +
                    (item.isOpen ? '?section=communication' : '');
                  return (
                    <tr key={item.id} role="row">
                      <th scope="row" role="rowheader">
                        <Link
                          className="customer-name"
                          to={'/customers/' + encodeURIComponent(item.customer.id)}
                          state={detailState}
                          data-list-return-target={item.id + ':customer'}
                          onClick={rememberPosition}
                        >
                          {item.customer.displayName}
                        </Link>
                        {item.policy.vehicleLabel && (
                          <span className="renewal-plate">{item.policy.vehicleLabel}</span>
                        )}
                        <small>
                          {item.policy.number} · {item.policy.insurerName}
                        </small>
                      </th>
                      <td role="cell" data-label="Branş" className="renewal-table-branch">
                        {item.policy.branchName}
                      </td>
                      <td
                        role="cell"
                        data-label={upcoming ? dateLabel : 'Poliçe vadesi'}
                        className="renewal-table-date"
                      >
                        {next ? (
                          <time dateTime={next.dueAt}>{interactionTime(next.dueAt)}</time>
                        ) : date ? (
                          <>
                            <time dateTime={date}>{storedPolicyDate(date)}</time>
                            {opportunity?.dateBasis === 'MANUAL' && <small>Tahmini</small>}
                          </>
                        ) : (
                          'Bilinmiyor'
                        )}
                      </td>
                      <td
                        role="cell"
                        data-label={next ? 'Takibe kalan' : 'Kalan süre'}
                        className="renewal-table-deadline"
                      >
                        {item.isOpen || next || (opportunity && date) ? (
                          <RenewalDeadlineStatus {...deadline} />
                        ) : (
                          '—'
                        )}
                      </td>
                      <td
                        role="cell"
                        data-label={
                          portfolio
                            ? 'İletişim'
                            : next
                              ? 'Sonraki vade'
                              : item.isOpen
                                ? 'Sıradaki takip'
                                : 'Durum'
                        }
                        className="renewal-table-status"
                      >
                        {portfolio ? (
                          <RenewalContact key={item.customer.id} customer={item.customer} />
                        ) : next ? (
                          next.cycleDate ? (
                            <span className="renewal-followup-cell">
                              <time dateTime={next.cycleDate}>
                                {storedPolicyDate(next.cycleDate)}
                              </time>
                              {next.dateBasis === 'MANUAL' && <small>Tahmini</small>}
                            </span>
                          ) : (
                            'Bilinmiyor'
                          )
                        ) : item.isOpen ? (
                          <RenewalFollowupCell item={item} />
                        ) : (
                          <RenewalStatus state={item.state} />
                        )}
                        {item.parentArchived && !upcoming && <small>İşleme kapalı</small>}
                      </td>
                      <td role="cell" data-label="İşlem" className="renewal-table-action">
                        {item.isOpen ? (
                          <div className="renewal-open-actions">
                            <Button asChild variant="outline">
                              <Link
                                to={detailUrl}
                                state={detailState}
                                onClick={rememberPosition}
                                data-list-return-target={item.id + ':talk'}
                              >
                                Görüşmeyi aç
                              </Link>
                            </Button>
                            {canRenew &&
                              !item.parentArchived &&
                              !isEarlyForRenewal(item.renewalAvailableOn, today) && (
                                <Button asChild variant="outline">
                                  <Link
                                    to={
                                      '/renewals/' + encodeURIComponent(item.id) + '?section=renew'
                                    }
                                    state={detailState}
                                    onClick={rememberPosition}
                                    data-list-return-target={item.id + ':renew'}
                                  >
                                    Poliçeyi yenile
                                  </Link>
                                </Button>
                              )}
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
                          </div>
                        ) : (
                          <Button asChild variant={portfolio ? 'default' : 'outline'}>
                            <Link
                              to={
                                currentCase
                                  ? '/sales-cases/' + encodeURIComponent(currentCase)
                                  : detailUrl
                              }
                              state={
                                next
                                  ? { ...detailState, salesReturnSection: 'followup' }
                                  : detailState
                              }
                              data-list-return-target={item.id + ':detail'}
                              onClick={rememberPosition}
                            >
                              {opportunity
                                ? 'Çalışmayı aç'
                                : item.nextFollowup
                                  ? 'Takibi aç'
                                  : 'Ayrıntıyı gör'}{' '}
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
            <div className="renewal-empty">
              <p>
                {filtered
                  ? 'Seçtiğiniz filtrelere uygun yenileme bulunamadı.'
                  : portfolio
                    ? 'Bizden yenilenmeyen poliçeler için bekleyen takip yok.'
                    : viewMode === 'LOST'
                      ? 'Henüz yenilenmeyen poliçe kaydı yok.'
                      : viewMode === 'NEXT'
                        ? 'Size atanmış açık sonraki dönem takibi yok.'
                        : viewMode === 'CLOSED'
                          ? 'Tamamlanmış yenileme yok.'
                          : viewMode === 'ALL'
                            ? 'Yenileme bulunamadı.'
                            : 'Açık yenileme yok.'}
              </p>
              {broadenSearch && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => switchView(upcoming && viewMode ? viewMode : 'ALL')}
                >
                  {upcoming || viewMode === 'ALL'
                    ? 'Tarih sınırını kaldır'
                    : 'Tüm yenilemelerde ara'}
                </Button>
              )}
            </div>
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
        {late && <RenewalDeadlineStatus tone="danger" text="Takip gecikti" />}
      </span>
    );
  }
  if (item.followupKnown)
    return <strong className="renewal-followup-missing">Takip planlanmadı</strong>;
  return <small>Takip bilgisi görünmüyor</small>;
}
