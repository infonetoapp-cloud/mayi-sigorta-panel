import {
  ArrowRight,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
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
import {
  RenewalYearComparison,
  renewalRateDenominator,
  type ComparisonLink,
} from './RenewalYearComparison';

type Summary = z.infer<typeof renewalAnalysisSummarySchema>;
type Cohort = Pick<RenewalAnalysisQuery, 'period' | 'from' | 'to' | 'branch' | 'insurer'>;
const compareSelection = z.object({
  comparison: z.enum(['current', 'previous']),
  comparisonBranch: renewalAnalysisQuery.shape.branch.unwrap(),
});
type CompareSelection = z.infer<typeof compareSelection>;
const premiumMetrics = ['newPremium', 'preservedPremium', 'lostPremium'] as const;
const resultLabels = {
  WON: 'Yenilendi',
  LOST: 'Yenilenmedi',
  OPEN: 'Açık',
  VOIDED: 'Geçersiz',
  UNVERIFIED: 'Doğrulanamadı',
};
const number = new Intl.NumberFormat('tr-TR');
const percent = new Intl.NumberFormat('tr-TR', { style: 'percent', maximumFractionDigits: 1 });

function asSearch(values: RenewalAnalysisQuery) {
  const entries = Object.entries(values).filter((entry): entry is [string, string] => !!entry[1]);
  return '?' + new URLSearchParams(entries).toString();
}

function thisMonth() {
  const today = istanbulDay();
  const from = today.slice(0, 7) + '-01';
  const first = new Date(from + 'T00:00:00Z');
  first.setUTCMonth(first.getUTCMonth() + 1);
  return { from, to: shiftDeadlineDay(first.toISOString().slice(0, 10), -1) };
}

function showAmount(minor: string, currency: string) {
  const value = BigInt(minor);
  return (
    number.format(value / 100n) + ',' + (value % 100n).toString().padStart(2, '0') + ' ' + currency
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
          aria-invalid={error}
        />
      </label>
      <label>
        Bitiş
        <input name="to" type="date" defaultValue={cohort.to} required aria-invalid={error} />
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
      {error && <p role="alert">Başlangıç tarihi bitiş tarihinden önce veya aynı gün olmalı.</p>}
    </form>
  );
}

function Breakdown({
  title,
  label,
  groups,
  cohort,
  field,
}: {
  title: string;
  label: string;
  groups: Summary['branches'];
  cohort: Cohort;
  field: 'branch' | 'insurer';
}) {
  const metrics =
    cohort.period === 'due'
      ? (['total', 'won', 'lost', 'open'] as const)
      : (['total', 'won', 'lost'] as const);
  const visible = groups.filter(({ counts }) => counts.total > 0);
  return (
    <section className="renewal-analysis-card">
      <h2>{title}</h2>
      {visible.length === 0 ? (
        <p>Bu seçimde gösterilecek dağılım yok.</p>
      ) : (
        <div className="renewal-analysis-table-scroll">
          <table className="renewal-analysis-table">
            <thead>
              <tr>
                <th scope="col">{label}</th>
                {metrics.map((metric) => (
                  <th scope="col" key={metric}>
                    {metric === 'total' ? 'Toplam' : analysisMetricLabels[metric]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map(({ id, name, counts }) => (
                <tr key={id}>
                  <th scope="row">{name}</th>
                  {metrics.map((metric) => (
                    <td key={metric}>
                      {counts[metric] ? (
                        <Link
                          aria-label={`${name}, ${analysisMetricLabels[metric]}, ${counts[metric]} kayıt`}
                          to={asSearch({ ...cohort, [field]: id, metric })}
                          preventScrollReset
                        >
                          {number.format(counts[metric])}
                        </Link>
                      ) : (
                        '0'
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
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
  const { data, loading, error, reload } = useCustomerResource(
    RENEWAL_ANALYSIS_API + base,
    renewalAnalysisSummarySchema,
  );
  const counts = data?.counts;
  const denominator = renewalRateDenominator(period, counts);
  const tiles =
    period === 'due'
      ? (['total', 'won', 'lost', 'open'] as const)
      : (['total', 'won', 'lost'] as const);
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
      </div>
      <details className="renewal-analysis-filter-panel" key={base}>
        <summary>
          <span>
            <SlidersHorizontal size={16} aria-hidden="true" /> Filtreler
          </span>
          <span>
            {storedPolicyDate(from)} – {storedPolicyDate(to)}
            <ChevronDown size={16} aria-hidden="true" />
          </span>
        </summary>
        <div className="renewal-analysis-filter-fields">
          <Filters cohort={cohort} summary={data} onApply={apply} />
          <Button variant="outline" onClick={() => apply({ period, ...thisMonth() })}>
            <CalendarDays size={16} aria-hidden="true" /> Bu ay
          </Button>
        </div>
      </details>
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
      {data && counts && (
        <>
          <div className="renewal-analysis-tiles">
            {tiles.map((key) => (
              <Link
                key={key}
                to={asSearch({ ...cohort, metric: key })}
                preventScrollReset
                aria-current={
                  metric === key && !reason && !currency && !comparison ? 'true' : undefined
                }
                className={`renewal-analysis-tile renewal-analysis-tile--${key}`}
              >
                <span>
                  {key === 'total' && period === 'closed'
                    ? 'Sonuçlanan işler'
                    : analysisMetricLabels[key]}
                </span>
                <strong>{number.format(counts[key])}</strong>
                <ArrowRight size={18} aria-hidden="true" />
              </Link>
            ))}
            <div className="renewal-analysis-tile renewal-analysis-rate">
              <span>Yenileme oranı</span>
              <strong className={denominator ? undefined : 'renewal-analysis-text-value'}>
                {denominator ? percent.format(counts.won / denominator) : 'Veri yok'}
              </strong>
              <small>
                {period === 'due'
                  ? 'Yenilenen / dönemdeki yenilemeler'
                  : 'Yenilenen / sonuçlanan işler'}
              </small>
            </div>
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
          <div className="renewal-analysis-signals">
            {period === 'due' && (
              <Link to={asSearch({ ...cohort, metric: 'overdue' })} preventScrollReset>
                Bu dönemde vadesi geçip açık kalan <strong>{number.format(counts.overdue)}</strong>
                <ArrowRight size={16} aria-hidden="true" />
              </Link>
            )}
            {/* The period count above only covers the selected dates; this opens every late renewal. */}
            <Link to="/renewals?vade=late">
              Tüm geciken yenilemeler (tarih seçiminden bağımsız)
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
        </>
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
            <RenewalYearComparison
              summary={data}
              period={period}
              from={from}
              to={to}
              link={compareLink}
            />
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
            <>
              <section className="renewal-analysis-card">
                <h2>Primler</h2>
                <p>Her para biriminin toplamı ayrı gösterilir.</p>
                <div className="renewal-analysis-premiums">
                  {premiumMetrics.map((key) => (
                    <div key={key}>
                      <h3>{analysisMetricLabels[key]}</h3>
                      {data.premiums[key].length ? (
                        data.premiums[key].map((amount) => (
                          <Link
                            key={amount.currency}
                            to={asSearch({ ...cohort, metric: key, currency: amount.currency })}
                            preventScrollReset
                          >
                            {showAmount(amount.minor, amount.currency)}{' '}
                            <ArrowRight size={16} aria-hidden="true" />
                          </Link>
                        ))
                      ) : (
                        <span>—</span>
                      )}
                    </div>
                  ))}
                </div>
              </section>
              <section className="renewal-analysis-card">
                <h2>Yenilenmeme nedenleri</h2>
                {data.reasons.length ? (
                  <ul className="renewal-analysis-reasons">
                    {data.reasons.map(({ id, name, count, amounts }) => (
                      <li key={id}>
                        <div>
                          <strong>{name}</strong>
                          <small>
                            {amounts
                              .map(({ minor, currency }) => showAmount(minor, currency))
                              .join(' · ')}
                          </small>
                        </div>
                        <Link
                          to={asSearch({ ...cohort, metric: 'lost', reason: id })}
                          preventScrollReset
                          aria-label={`${name}, ${count} kayıt`}
                        >
                          {number.format(count)} kayıt <ArrowRight size={16} aria-hidden="true" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>Bu seçimde yenilenmeyen poliçe yok.</p>
                )}
              </section>
              <div className="renewal-analysis-breakdowns">
                <Breakdown
                  title="Branşa göre"
                  label="Branş"
                  groups={data.branches}
                  cohort={cohort}
                  field="branch"
                />
                <Breakdown
                  title="Sigorta şirketine göre"
                  label="Şirket"
                  groups={data.insurers}
                  cohort={cohort}
                  field="insurer"
                />
              </div>
            </>
          )}
          <p className="renewal-analysis-period-note">
            Görüntüleme yetkinizdeki kayıtlar · Türkiye saati. Branş ve şirket eski poliçeye aittir.
            Son hesaplama {interactionTime(data.timestamp)}.
          </p>
        </>
      )}
    </>
  );
}

export default function RenewalAnalysisPage({ owner }: { owner: boolean }) {
  const [params] = useSearchParams();
  const { comparison, comparisonBranch, ...filters } = Object.fromEntries(params);
  const query = renewalAnalysisQuery.safeParse({ period: 'due', ...thisMonth(), ...filters });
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
        description="Yenileme sonuçları, geciken işler ve primler."
      />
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
