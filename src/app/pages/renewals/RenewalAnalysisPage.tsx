import {
  ArrowRight,
  CalendarDays,
  Clock3,
  UsersRound,
  ChevronDown,
  ChevronRight,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useRenewalResume } from './use-renewal-resume';
import { Link, useLocation, useSearchParams } from 'react-router';
import { RenewalReturnNotice } from '../policies/PolicyNextSteps';
import { z } from 'zod';
import {
  analysisMetricLabels,
  RENEWAL_ANALYSIS_API,
  renewalAnalysisQuery,
  renewalAnalysisRecordsSchema,
  renewalAnalysisSummarySchema,
  type AnalysisMetric,
  type RenewalAnalysisQuery,
} from '../../../shared/renewal-analysis';
import { PageHeader } from '../../components/layout/PageContainer';
import { useListReturn } from '../../components/layout/use-list-return';
import { Button } from '../../components/ui/button';
import { useCustomerResource } from '../customers/customer-resource';
import { storedPolicyDate } from '../policies/policy-display';
import { interactionTime } from '../today-work/interaction-model';
import { istanbulDay, shiftDeadlineDay } from './renewal-deadline';
import { RecoveredCustomers } from './RecoveredCustomers';
import { UnrecoveredCustomers } from './UnrecoveredCustomers';
import { GroupChart, PremiumSummary, ReasonChart, ResultOverview } from './RenewalAnalysisCharts';
import { renewalRateDenominator, type ComparisonLink } from './renewal-rate';

type Summary = z.infer<typeof renewalAnalysisSummarySchema>;
type Cohort = Pick<RenewalAnalysisQuery, 'period' | 'from' | 'to' | 'branch' | 'insurer'>;
const compareSelection = z.object({
  comparison: z.enum(['current', 'previous']),
  comparisonBranch: renewalAnalysisQuery.shape.branch.unwrap(),
});
type CompareSelection = z.infer<typeof compareSelection>;
const resultLabels = {
  WON: 'Yenilendi',
  LOST: 'Yenilenmedi',
  OPEN: 'Açık',
  VOIDED: 'Geçersiz',
  UNVERIFIED: 'Doğrulanamadı',
};
const number = new Intl.NumberFormat('tr-TR');

function asSearch(values: RenewalAnalysisQuery) {
  const entries = Object.entries(values).filter((entry): entry is [string, string] => !!entry[1]);
  return '?' + new URLSearchParams(entries).toString();
}

function calendarMonth(offset = 0) {
  const first = new Date(istanbulDay().slice(0, 7) + '-01T00:00:00Z');
  first.setUTCMonth(first.getUTCMonth() + offset);
  const from = first.toISOString().slice(0, 10);
  first.setUTCMonth(first.getUTCMonth() + 1);
  return { from, to: shiftDeadlineDay(first.toISOString().slice(0, 10), -1) };
}

function showAmount(minor: string, currency: string) {
  const value = BigInt(minor);
  return (
    number.format(value / 100n) +
    ',' +
    (value % 100n).toString().padStart(2, '0') +
    ' ' +
    (currency === 'TRY' ? '₺' : currency)
  );
}

function Filters({
  cohort,
  summary,
  onApply,
}: {
  cohort: Cohort;
  summary?: Summary | null;
  onApply: (cohort: Cohort) => void;
}) {
  const [error, setError] = useState(false);
  const dateStart = useRef<HTMLInputElement>(null);
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const next = renewalAnalysisQuery.safeParse({
      period: cohort.period,
      from: fields.get('from'),
      to: fields.get('to'),
      branch: fields.get('branch') || undefined,
      insurer: fields.get('insurer') || undefined,
    });
    if (!next.success) {
      setError(true);
      dateStart.current?.focus();
      return;
    }
    setError(false);
    onApply(next.data);
  }
  return (
    <form className="renewal-analysis-filters" onSubmit={apply} aria-label="Analiz filtreleri">
      <label>
        Başlangıç
        <input
          ref={dateStart}
          name="from"
          type="date"
          defaultValue={cohort.from}
          required
          aria-describedby={error ? 'analysis-date-error' : undefined}
          aria-invalid={error}
        />
      </label>
      <label>
        Bitiş
        <input
          name="to"
          type="date"
          defaultValue={cohort.to}
          required
          aria-describedby={error ? 'analysis-date-error' : undefined}
          aria-invalid={error}
        />
      </label>
      <label>
        Branş
        <select name="branch" defaultValue={cohort.branch ?? ''}>
          <option value="">Tüm branşlar</option>
          {cohort.branch && !summary?.branchOptions.some(({ id }) => id === cohort.branch) && (
            <option value={cohort.branch}>Seçili branş</option>
          )}
          {summary?.branchOptions.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Sigorta şirketi
        <select name="insurer" defaultValue={cohort.insurer ?? ''}>
          <option value="">Tüm şirketler</option>
          {cohort.insurer && !summary?.insurerOptions.some(({ id }) => id === cohort.insurer) && (
            <option value={cohort.insurer}>Seçili şirket</option>
          )}
          {summary?.insurerOptions.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <Button type="submit">Uygula</Button>
      {error && (
        <p id="analysis-date-error" role="alert">
          Başlangıç tarihi bitiş tarihinden sonra olamaz.
        </p>
      )}
    </form>
  );
}

function AnalysisRecords({
  query,
  cohort,
  count,
  reason,
  heading,
  navigation,
  pageLink,
}: {
  query: RenewalAnalysisQuery & { metric: AnalysisMetric };
  cohort: Cohort;
  count?: number;
  reason?: string;
  heading?: string;
  navigation?: ReactNode;
  pageLink?: (cursor?: string) => string;
}) {
  const location = useLocation();
  const { data, loading, error, reload } = useCustomerResource(
    RENEWAL_ANALYSIS_API + asSearch(query),
    renewalAnalysisRecordsSchema,
  );
  const { page, tableRegion, rememberPosition, listUrl, listPositionKey } = useListReturn(!!data);
  const title = useRef<HTMLHeadingElement>(null);
  const returning = typeof location.state?.listPositionKey === 'string';
  const filterIdentity = asSearch(query);
  useEffect(() => {
    if (returning) return;
    title.current?.focus({ preventScroll: true });
    title.current?.scrollIntoView({ block: 'start' });
  }, [filterIdentity, returning]);
  const resultName = heading ?? reason ?? analysisMetricLabels[query.metric];
  const linkPage = pageLink ?? ((cursor) => asSearch({ ...query, cursor }));
  return (
    <div className="renewal-analysis-card renewal-analysis-records" ref={page}>
      <div className="renewal-analysis-section-heading">
        <h2 ref={title} tabIndex={-1}>
          {resultName}
          {count !== undefined ? ` · ${number.format(count)} kayıt` : ''}
        </h2>
        <Link className="back-link" to={asSearch(cohort)} preventScrollReset>
          Özete dön
        </Link>
      </div>
      {navigation}
      {query.currency && <p>Para birimi {query.currency}</p>}
      {loading && <p role="status">Kayıtlar yükleniyor…</p>}
      {error && (
        <div>
          <p role="alert">{error.message}</p>
          <Button variant="outline" onClick={reload}>
            Tekrar dene
          </Button>
        </div>
      )}
      {data && !data.items.length && <p>Bu seçimde kayıt yok.</p>}
      {data && data.items.length > 0 && (
        <div ref={tableRegion} className="renewal-analysis-record-list">
          {data.items.map((item) => (
            <Link
              key={item.id}
              to={`/renewals/${item.id}`}
              state={{ renewalList: listUrl, listPositionKey }}
              data-list-return-target={item.id}
              onClick={rememberPosition}
              className="renewal-analysis-record"
            >
              <span>
                <strong>{item.customer}</strong>
                <small>
                  {item.branch} · {item.policyNumber} · {item.insurer}
                </small>
              </span>
              <span>
                <small>{query.period === 'due' ? 'Vade' : 'Kapanış'}</small>
                {query.period === 'due'
                  ? storedPolicyDate(item.dueOn)
                  : item.closedAt && interactionTime(item.closedAt)}
              </span>
              <span>
                <span
                  className={`renewal-analysis-result renewal-analysis-result--${item.result.toLowerCase()}`}
                >
                  {resultLabels[item.result]}
                </span>
                {item.lossReason && <small>{item.lossReason}</small>}
              </span>
              {item.lossNote && (
                <span className="renewal-analysis-loss-note">
                  <small>Açıklama</small>
                  {item.lossNote}
                </span>
              )}
              <ChevronRight size={18} aria-hidden="true" />
            </Link>
          ))}
        </div>
      )}
      {data && (query.cursor || data.nextCursor) && (
        <nav className="renewal-analysis-pages" aria-label="Analiz kayıt sayfaları">
          {query.cursor && (
            <Link to={linkPage()} preventScrollReset>
              İlk kayıtlar
            </Link>
          )}
          {data.nextCursor && (
            <Link to={linkPage(data.nextCursor)} preventScrollReset>
              Sonraki kayıtlar <ArrowRight size={16} aria-hidden="true" />
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}

function Analysis({
  query,
  comparison,
  owner,
}: {
  query: RenewalAnalysisQuery;
  comparison?: CompareSelection;
  owner: boolean;
}) {
  const [, setSearch] = useSearchParams();
  const { period, from, to, branch, insurer, metric, reason, currency } = query;
  const cohort = { period, from, to, branch, insurer };
  const base = asSearch(cohort);
  const { data, loading, error, reload, revalidate } = useCustomerResource(
    RENEWAL_ANALYSIS_API + base,
    renewalAnalysisSummarySchema,
  );
  // A drill-down can contain an unsaved recovery plan. Leave its form intact.
  useRenewalResume(!metric && !loading, revalidate);
  const counts = data?.counts;
  const recoverySelected = metric === 'recovered' || metric === 'unrecovered';
  const reasonName = data?.reasons.find(({ id }) => id === reason);
  const recordCount = reason
    ? reasonName?.count
    : metric && !currency && counts
      ? metric === 'closed'
        ? counts.won + counts.lost
        : counts[metric as keyof typeof counts]
      : undefined;
  function apply(next: Cohort) {
    setSearch(asSearch(next));
  }
  const comparisonMetric = period === 'due' ? 'total' : 'closed';
  const recoveryLink = (cursor?: string) => asSearch({ ...cohort, metric: 'recovered', cursor });
  const pendingLink = (cursor?: string) => asSearch({ ...cohort, metric: 'unrecovered', cursor });
  const compareLink: ComparisonLink = (id, side, cursor) =>
    asSearch({ ...cohort, metric: comparisonMetric, cursor }) +
    '&' +
    new URLSearchParams({ comparison: side, comparisonBranch: id });
  const currentBranch = data?.branches.find(({ id }) => id === comparison?.comparisonBranch);
  const previousBranch = data?.previous?.branches.find(
    ({ id }) => id === comparison?.comparisonBranch,
  );
  const selectedBranch = currentBranch ?? previousBranch;
  const selectedRange = comparison?.comparison === 'previous' ? data?.previous : cohort;
  const selectedGroup = comparison?.comparison === 'previous' ? previousBranch : currentBranch;
  return (
    <>
      <div className="analysis-controls">
        <div className="renewal-analysis-period">
          <nav aria-label="Dönem türü" className="renewal-section-switch">
            <Link
              to={asSearch({ ...cohort, period: 'due' })}
              aria-current={period === 'due' ? 'page' : undefined}
            >
              Vade dönemi
            </Link>
            <Link
              to={asSearch({ ...cohort, period: 'closed' })}
              aria-current={period === 'closed' ? 'page' : undefined}
            >
              Kapanış dönemi
            </Link>
          </nav>
          <nav className="analysis-months" aria-label="Hızlı ay seçimi">
            {['Geçen ay', 'Bu ay', 'Gelecek ay'].map((label, index) => {
              const month = calendarMonth(index - 1);
              return (
                <Link
                  key={label}
                  to={asSearch({ ...cohort, ...month })}
                  aria-current={from === month.from && to === month.to ? 'date' : undefined}
                >
                  {label}
                </Link>
              );
            })}
          </nav>
        </div>
        <details className="renewal-analysis-filter-panel" key={base}>
          <summary>
            <span>
              <SlidersHorizontal size={16} aria-hidden="true" /> Filtreler
            </span>
            <span>
              <CalendarDays size={16} aria-hidden="true" />
              {storedPolicyDate(from)} – {storedPolicyDate(to)}
              <ChevronDown size={16} aria-hidden="true" />
            </span>
          </summary>
          <div className="renewal-analysis-filter-fields">
            <Filters cohort={cohort} summary={data} onApply={apply} />
          </div>
        </details>
      </div>
      {(branch || insurer) && (
        <p className="renewal-analysis-active-filters">
          {branch && (
            <Link to={asSearch({ ...cohort, branch: undefined })}>
              Branş: {data?.branchOptions.find(({ id }) => id === branch)?.name ?? '…'}
              <X size={14} aria-hidden="true" />
              <span className="sr-only"> (filtreyi kaldır)</span>
            </Link>
          )}
          {insurer && (
            <Link to={asSearch({ ...cohort, insurer: undefined })}>
              Şirket: {data?.insurerOptions.find(({ id }) => id === insurer)?.name ?? '…'}
              <X size={14} aria-hidden="true" />
              <span className="sr-only"> (filtreyi kaldır)</span>
            </Link>
          )}
        </p>
      )}
      {loading && <p role="status">Analiz hazırlanıyor…</p>}
      {error && (
        <div>
          <p role="alert">{error.message}</p>
          <Button variant="outline" onClick={reload}>
            Analizi yeniden yükle
          </Button>
        </div>
      )}
      {data && counts && (!metric || recoverySelected) && (
        <div className={metric ? 'analysis-switch-recovery' : 'analysis-dashboard'}>
          {!metric && (
            <ResultOverview
              counts={counts}
              period={period}
              link={(key) => asSearch({ ...cohort, metric: key })}
            />
          )}
          {(!metric || recoverySelected) &&
            (data.recoveredCustomers !== null || data.unrecoveredCustomers !== null) && (
              <section className="analysis-retention" aria-label="Müşteri geri kazanımı">
                {!metric && (
                  <h2>
                    <UsersRound aria-hidden="true" size={18} />
                    Geçen yıl aynı dönemde yenilemeyen müşteriler
                  </h2>
                )}
                <div className="renewal-analysis-tiles analysis-recovery">
                  {data.recoveredCustomers !== null && (
                    <Link
                      to={recoveryLink()}
                      preventScrollReset
                      aria-current={metric === 'recovered' ? 'true' : undefined}
                      className="renewal-analysis-tile renewal-analysis-tile--recovered"
                    >
                      <span>Geri kazanılan müşteriler</span>
                      <strong>{number.format(data.recoveredCustomers)}</strong>
                      <ArrowRight size={18} aria-hidden="true" />
                    </Link>
                  )}
                  {data.unrecoveredCustomers !== null && (
                    <Link
                      to={pendingLink()}
                      preventScrollReset
                      aria-current={metric === 'unrecovered' ? 'true' : undefined}
                      className="renewal-analysis-tile renewal-analysis-tile--unrecovered"
                    >
                      <span>Geri kazanılamayan müşteriler</span>
                      <strong>{number.format(data.unrecoveredCustomers)}</strong>
                      <ArrowRight size={18} aria-hidden="true" />
                    </Link>
                  )}
                </div>
              </section>
            )}
          {!metric && (
            <div className="renewal-analysis-signals">
              {period === 'due' && (
                <Link
                  data-late={counts.overdue > 0}
                  to={asSearch({ ...cohort, metric: 'overdue' })}
                  preventScrollReset
                >
                  <Clock3 size={17} aria-hidden="true" /> Dönemde gecikenler
                  <strong>{number.format(counts.overdue)}</strong>
                  <ArrowRight size={16} aria-hidden="true" />
                </Link>
              )}
              {/* The period count above only covers the selected dates; this opens every late renewal. */}
              <Link
                to="/renewals?vade=late"
                aria-label="Tüm gecikenleri gör, analiz filtreleri uygulanmaz"
              >
                Tüm gecikenleri gör
                <ArrowRight size={16} aria-hidden="true" />
              </Link>
              {counts.voided > 0 && (
                <Link to={asSearch({ ...cohort, metric: 'voided' })} preventScrollReset>
                  Geçersiz <strong>{number.format(counts.voided)}</strong>
                  <ArrowRight size={16} aria-hidden="true" />
                </Link>
              )}
              {counts.unverified > 0 && (
                <Link to={asSearch({ ...cohort, metric: 'unverified' })} preventScrollReset>
                  Doğrulanmamış sonuçlar <strong>{number.format(counts.unverified)}</strong>
                  <ArrowRight size={16} aria-hidden="true" />
                </Link>
              )}
            </div>
          )}
        </div>
      )}
      {metric === 'recovered' && !loading && (
        <RecoveredCustomers
          search={recoveryLink(query.cursor)}
          summaryUrl={base}
          count={data?.recoveredCustomers}
          pageLink={recoveryLink}
          byDueDate={period === 'due'}
        />
      )}
      {metric === 'unrecovered' && !loading && (
        <UnrecoveredCustomers
          key={pendingLink(query.cursor)}
          search={pendingLink(query.cursor)}
          summaryUrl={base}
          count={data?.unrecoveredCustomers}
          pageLink={pendingLink}
          filters={cohort}
          owner={owner}
        />
      )}
      {metric && metric !== 'recovered' && metric !== 'unrecovered' && !comparison && !loading && (
        <AnalysisRecords
          query={{ ...query, metric }}
          cohort={cohort}
          count={recordCount}
          reason={reasonName?.name}
        />
      )}
      {data && (
        <>
          {/* One level only (audit "matruşka"): a chosen list replaces the summary sections;
              the comparison table stays while comparing, because it switches that list. */}
          {(!metric || comparison) && (
            <div className="analysis-grid">
              <GroupChart
                title="Branşlara göre"
                groups={
                  comparison
                    ? data.branches.filter((group) => group.id === comparison.comparisonBranch)
                    : data.branches
                }
                previous={
                  comparison && data.previous
                    ? {
                        ...data.previous,
                        branches: data.previous.branches.filter(
                          (group) => group.id === comparison.comparisonBranch,
                        ),
                      }
                    : data.previous
                }
                period={period}
                from={from}
                to={to}
                drill={(id, key) => asSearch({ ...cohort, branch: id, metric: key })}
                compare={compareLink}
              />
              {!metric && (
                <div className="analysis-side">
                  <ReasonChart
                    reasons={data.reasons}
                    link={(id) => asSearch({ ...cohort, metric: 'lost', reason: id })}
                    showAmount={showAmount}
                  />
                  <PremiumSummary
                    premiums={data.premiums}
                    link={(key, code) => asSearch({ ...cohort, metric: key, currency: code })}
                    showAmount={showAmount}
                  />
                </div>
              )}
            </div>
          )}
          {comparison && selectedBranch && selectedRange && (
            <AnalysisRecords
              query={{
                ...cohort,
                from: selectedRange.from,
                to: selectedRange.to,
                branch: selectedBranch.id,
                metric: comparisonMetric,
                cursor: query.cursor,
              }}
              cohort={cohort}
              heading={`${selectedBranch.name} · ${comparison.comparison === 'previous' ? 'Geçen yıl' : 'Bu dönem'}`}
              count={renewalRateDenominator(period, selectedGroup?.counts)}
              pageLink={(cursor) => compareLink(selectedBranch.id, comparison.comparison, cursor)}
              navigation={
                <>
                  <nav
                    className="renewal-section-switch renewal-analysis-comparison-nav"
                    aria-label="Karşılaştırılan kayıt dönemi"
                  >
                    <Link
                      to={compareLink(selectedBranch.id, 'current')}
                      preventScrollReset
                      aria-current={comparison.comparison === 'current' ? 'page' : undefined}
                    >
                      Bu dönem
                    </Link>
                    <Link
                      to={compareLink(selectedBranch.id, 'previous')}
                      preventScrollReset
                      aria-current={comparison.comparison === 'previous' ? 'page' : undefined}
                    >
                      Geçen yıl
                    </Link>
                  </nav>
                  <p>
                    {storedPolicyDate(selectedRange.from)} – {storedPolicyDate(selectedRange.to)}
                  </p>
                </>
              }
            />
          )}
          {comparison && (!selectedBranch || !selectedRange) && (
            <p role="status">
              Bu branş ve dönem için görüntülenebilen kayıt yok. <Link to={base}>Özete dön</Link>
            </p>
          )}
          {!metric && (
            <div className="analysis-grid">
              <GroupChart
                title="Sigorta şirketlerine göre"
                groups={data.insurers}
                period={period}
                from={from}
                to={to}
                drill={(id, key) => asSearch({ ...cohort, insurer: id, metric: key })}
              />
            </div>
          )}
          <p className="renewal-analysis-period-note">
            Branş ve şirket eski poliçeye aittir. Son güncelleme {interactionTime(data.timestamp)}{' '}
            (Türkiye saati).
          </p>
        </>
      )}
    </>
  );
}

export default function RenewalAnalysisPage({ owner }: { owner: boolean }) {
  const [params] = useSearchParams();
  const { comparison, comparisonBranch, ...filters } = Object.fromEntries(params);
  const query = renewalAnalysisQuery.safeParse({ period: 'due', ...calendarMonth(), ...filters });
  const selected =
    comparison !== undefined || comparisonBranch !== undefined
      ? compareSelection.safeParse({ comparison, comparisonBranch })
      : undefined;
  const valid =
    query.success &&
    (!selected ||
      (selected.success &&
        query.data.metric === (query.data.period === 'due' ? 'total' : 'closed')));
  return (
    <div className="customer-modern renewal-analysis">
      <PageHeader
        title="Yenileme Analizi"
        description={
          valid && query.success && query.data.period === 'closed'
            ? 'Sonucun kaydedildiği tarihe göre.'
            : 'Poliçenin bitiş tarihine göre.'
        }
      />
      <RenewalReturnNotice />
      {valid ? (
        <Analysis query={query.data} comparison={selected?.data} owner={owner} />
      ) : (
        <div>
          <p role="alert">Bağlantıdaki analiz filtreleri geçersiz.</p>
          <Link to="?">Bu ayın analizini aç</Link>
        </div>
      )}
    </div>
  );
}
