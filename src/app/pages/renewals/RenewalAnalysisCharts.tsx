import { ArrowRight } from 'lucide-react';
import type { CSSProperties } from 'react';
import { Link } from 'react-router';
import type { z } from 'zod';
import {
  analysisMetricLabels,
  type AnalysisMetric,
  type RenewalAnalysisCounts,
  type RenewalAnalysisQuery,
  type renewalAnalysisSummarySchema,
} from '../../../shared/renewal-analysis';
import { storedPolicyDate } from '../policies/policy-display';
import { istanbulDay } from './renewal-deadline';
import { renewalRateDenominator, type ComparisonLink } from './renewal-rate';

type Summary = z.infer<typeof renewalAnalysisSummarySchema>;
type Group = Summary['branches'][number];
type Period = RenewalAnalysisQuery['period'];
type ResultKey = 'won' | 'open' | 'lost';
type Segment = { key: ResultKey; label: string; value: number };

const number = new Intl.NumberFormat('tr-TR');
const percent = new Intl.NumberFormat('tr-TR', { style: 'percent', maximumFractionDigits: 1 });
const points = new Intl.NumberFormat('tr-TR', {
  maximumFractionDigits: 1,
  signDisplay: 'exceptZero',
});
const resultNames: Record<ResultKey, { one: string; many: string }> = {
  won: { one: 'Yenilenen', many: 'yenilenen' },
  open: { one: 'Açık', many: 'açık' },
  lost: { one: 'Yenilenmeyen', many: 'yenilenmeyen' },
};

/** Order keeps green and red apart (open sits between), so the bar reads under colour blindness. */
export function resultSegments(counts: RenewalAnalysisCounts, period: Period): Segment[] {
  const keys: ResultKey[] = period === 'due' ? ['won', 'open', 'lost'] : ['won', 'lost'];
  return keys.map((key) => ({ key, label: resultNames[key].one, value: counts[key] }));
}

function share(value: number, whole: number) {
  return whole ? percent.format(value / whole) : '';
}

/** A bar split into results. Hidden from assistive tech: the figures beside it carry the data. */
function ResultBar({
  segments,
  scale,
  tall,
}: {
  segments: Segment[];
  scale?: number;
  tall?: boolean;
}) {
  const whole = segments.reduce((sum, { value }) => sum + value, 0);
  const width = scale === undefined ? 100 : Math.max(whole / scale, 0) * 100;
  if (!whole) return <div className="analysis-bar analysis-bar--empty" aria-hidden="true" />;
  return (
    <div
      className={'analysis-bar' + (tall ? ' analysis-bar--tall' : '')}
      style={{ inlineSize: `max(${width}%, 0.75rem)` }}
      aria-hidden="true"
    >
      {segments
        .filter(({ value }) => value > 0)
        .map(({ key, label, value }) => (
          <span
            key={key}
            className={`analysis-segment analysis-segment--${key}`}
            style={{ flexGrow: value } as CSSProperties}
          >
            {tall && value / whole >= 0.12 && (
              <span className="analysis-segment-label">{number.format(value)}</span>
            )}
            <span className="analysis-tip" role="presentation">
              {label}: {number.format(value)} ({share(value, whole)})
            </span>
          </span>
        ))}
    </div>
  );
}

export function ResultOverview({
  counts,
  period,
  link,
  selected,
}: {
  counts: RenewalAnalysisCounts;
  period: Period;
  link: (metric: AnalysisMetric) => string;
  selected?: AnalysisMetric;
}) {
  const denominator = renewalRateDenominator(period, counts);
  const segments = resultSegments(counts, period);
  const totalLabel = period === 'closed' ? 'Sonuçlanan işler' : analysisMetricLabels.total;
  const totalValue = period === 'closed' ? counts.won + counts.lost : counts.total;
  return (
    <section
      className="renewal-analysis-card analysis-overview"
      aria-labelledby="analysis-overview-title"
    >
      <div className="analysis-hero">
        <h2 id="analysis-overview-title">Yenileme oranı</h2>
        <strong className={denominator ? 'analysis-hero-value' : 'analysis-hero-empty'}>
          {denominator ? percent.format(counts.won / denominator) : 'Veri yok'}
        </strong>
        <p>
          {denominator
            ? `${number.format(denominator)} ${period === 'due' ? 'yenilemeden' : 'sonuçlanan işten'} ${number.format(counts.won)} tanesi yenilendi`
            : period === 'due'
              ? 'Bu dönemde vadesi gelen yenileme yok.'
              : 'Bu dönemde sonuçlanan iş yok.'}
        </p>
      </div>
      <div className="analysis-overview-chart">
        <ResultBar segments={segments} tall />
        <div className="renewal-analysis-tiles analysis-legend">
          <Link
            to={link('total')}
            preventScrollReset
            aria-current={selected === 'total' ? 'true' : undefined}
            className="renewal-analysis-tile renewal-analysis-tile--total"
            aria-label={`${totalLabel}, ${totalValue} kayıt`}
          >
            <span>{totalLabel}</span>
            <strong>{number.format(totalValue)}</strong>
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
          {segments.map(({ key, label, value }) => (
            <Link
              key={key}
              to={link(key)}
              preventScrollReset
              aria-current={selected === key ? 'true' : undefined}
              className={`renewal-analysis-tile renewal-analysis-tile--${key}`}
              aria-label={`${label}, ${value} kayıt${totalValue ? ', ' + share(value, totalValue) : ''}`}
            >
              <span>
                <i className={`analysis-swatch analysis-swatch--${key}`} aria-hidden="true" />
                {label}
              </span>
              <strong>{number.format(value)}</strong>
              {totalValue > 0 && <small>{share(value, totalValue)}</small>}
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

function rate(group: Group | undefined, period: Period) {
  const denominator = renewalRateDenominator(period, group?.counts);
  return group && denominator ? { fraction: group.counts.won / denominator, denominator } : null;
}

/**
 * One row per branch or insurer: a bar sized by volume and split by result, the figures as links,
 * and (for branches) this period's renewal rate against the same dates last year.
 */
export function GroupChart({
  title,
  groups,
  previous,
  period,
  from,
  to,
  drill,
  compare,
}: {
  title: string;
  groups: Group[];
  previous?: Summary['previous'];
  period: Period;
  from: string;
  to: string;
  drill: (id: string, metric: AnalysisMetric) => string;
  compare?: ComparisonLink;
}) {
  const current = new Map(groups.map((group) => [group.id, group]));
  const past = new Map(previous?.branches.map((group) => [group.id, group]));
  const names = new Map([...past, ...current]);
  const rows = [...names.values()]
    .map(({ id, name }) => {
      const now = current.get(id);
      const before = compare ? past.get(id) : undefined;
      return {
        id,
        name,
        now,
        nowRate: rate(now, period),
        before,
        beforeRate: rate(before, period),
        volume: now ? renewalRateDenominator(period, now.counts) : 0,
      };
    })
    .filter(
      ({ now, nowRate, beforeRate }) => (now && now.counts.total > 0) || nowRate || beforeRate,
    )
    .sort(
      (a, b) =>
        b.volume - a.volume ||
        (b.beforeRate?.denominator ?? 0) - (a.beforeRate?.denominator ?? 0) ||
        a.name.localeCompare(b.name, 'tr'),
    );
  const scale = Math.max(1, ...rows.map(({ volume }) => volume));
  const titleId = compare ? 'analysis-branch-title' : 'analysis-insurer-title';
  const metrics: ResultKey[] = period === 'due' ? ['won', 'open', 'lost'] : ['won', 'lost'];
  return (
    <section className="renewal-analysis-card analysis-groups" aria-labelledby={titleId}>
      <div className="analysis-card-heading">
        <h2 id={titleId}>{title}</h2>
        <ul className="analysis-key" aria-label="Renkler">
          {metrics.map((key) => (
            <li key={key}>
              <i className={`analysis-swatch analysis-swatch--${key}`} aria-hidden="true" />
              {resultNames[key].one}
            </li>
          ))}
        </ul>
      </div>
      {compare && previous && (
        <p className="analysis-compare-range">
          Bu dönem {storedPolicyDate(from)} – {storedPolicyDate(to)}, geçen yıl{' '}
          {storedPolicyDate(previous.from)} – {storedPolicyDate(previous.to)}
          {to > istanbulDay() && (
            <span className="renewal-analysis-comparison-note">
              {' '}
              · Seçili dönem devam ediyor, sonuçlar değişebilir.
            </span>
          )}
        </p>
      )}
      {rows.length === 0 ? (
        <p>Bu seçimde gösterilecek dağılım yok.</p>
      ) : (
        <ul className="analysis-group-list">
          {rows.map(({ id, name, now, nowRate, before, beforeRate, volume }) => {
            const raw = nowRate && beforeRate ? nowRate.fraction - beforeRate.fraction : null;
            const change =
              raw === null ? null : (Math.sign(raw) * Math.round(Math.abs(raw) * 1000)) / 10;
            return (
              <li key={id} className="analysis-group-row">
                <div className="analysis-group-head">
                  <strong>{name}</strong>
                  {now && volume > 0 && (
                    <Link
                      to={drill(id, 'total')}
                      preventScrollReset
                      aria-label={`${name}, ${period === 'due' ? 'toplam' : 'sonuçlanan'}, ${volume} kayıt`}
                    >
                      {number.format(volume)} {period === 'due' ? 'yenileme' : 'sonuç'}
                    </Link>
                  )}
                </div>
                {now && volume > 0 ? (
                  <ResultBar segments={resultSegments(now.counts, period)} scale={scale} />
                ) : (
                  <p className="analysis-group-none">Bu dönemde kayıt yok.</p>
                )}
                <div className="analysis-group-facts">
                  {now && volume > 0 && (
                    <span className="analysis-group-counts">
                      {metrics.map((metric) =>
                        now.counts[metric] ? (
                          <Link
                            key={metric}
                            to={drill(id, metric)}
                            preventScrollReset
                            aria-label={`${name}, ${analysisMetricLabels[metric]}, ${now.counts[metric]} kayıt`}
                          >
                            <i
                              className={`analysis-swatch analysis-swatch--${metric}`}
                              aria-hidden="true"
                            />
                            {number.format(now.counts[metric])} {resultNames[metric].many}
                          </Link>
                        ) : null,
                      )}
                    </span>
                  )}
                  {compare && (
                    <span className="analysis-group-rates">
                      {nowRate && now ? (
                        <Link
                          to={compare(id, 'current')}
                          preventScrollReset
                          aria-label={`${name}, bu dönem ${percent.format(nowRate.fraction)}, ${nowRate.denominator} kayıt`}
                        >
                          Oran <strong>{percent.format(nowRate.fraction)}</strong>
                        </Link>
                      ) : (
                        <span>Oran —</span>
                      )}
                      {previous &&
                        (beforeRate && before ? (
                          <Link
                            to={compare(id, 'previous')}
                            preventScrollReset
                            aria-label={`${name}, geçen yıl ${percent.format(beforeRate.fraction)}, ${beforeRate.denominator} kayıt`}
                          >
                            Geçen yıl <strong>{percent.format(beforeRate.fraction)}</strong>
                          </Link>
                        ) : (
                          <span>Geçen yıl veri yok</span>
                        ))}
                      {change !== null && (
                        <Link
                          to={compare(id, 'current')}
                          preventScrollReset
                          className={
                            'analysis-change' +
                            (change > 0
                              ? ' analysis-change--up'
                              : change < 0
                                ? ' analysis-change--down'
                                : '')
                          }
                          aria-label={`${name}, ${points.format(change)} yüzde puan fark, iki dönemin kayıtları`}
                        >
                          {change > 0 ? '▲' : change < 0 ? '▼' : ''} {points.format(change)} puan
                        </Link>
                      )}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {compare && (
        <p className="analysis-footnote">
          Oran ={' '}
          {period === 'due' ? 'yenilenen / dönemdeki yenilemeler' : 'yenilenen / sonuçlanan işler'}.
          Çubuk uzunluğu kayıt sayısını gösterir.
        </p>
      )}
    </section>
  );
}

type Amount = Summary['premiums']['newPremium'][number];

export function ReasonChart({
  reasons,
  link,
  showAmount,
}: {
  reasons: Summary['reasons'];
  link: (id: string) => string;
  showAmount: (minor: string, currency: string) => string;
}) {
  const sorted = [...reasons].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'tr'),
  );
  const max = Math.max(1, ...sorted.map(({ count }) => count));
  return (
    <section className="renewal-analysis-card analysis-reasons" aria-labelledby="analysis-reasons">
      <h2 id="analysis-reasons">Yenilenmeme nedenleri</h2>
      {sorted.length ? (
        <ul className="analysis-reason-list">
          {sorted.map(({ id, name, count, amounts }) => (
            <li key={id}>
              <Link to={link(id)} preventScrollReset aria-label={`${name}, ${count} kayıt`}>
                <span className="analysis-reason-name">
                  <strong>{name}</strong>
                  <span>{number.format(count)} kayıt</span>
                </span>
                <span className="analysis-reason-track" aria-hidden="true">
                  <span style={{ inlineSize: `${(count / max) * 100}%` }} />
                </span>
                {amounts.length > 0 && (
                  <small>
                    {amounts.map(({ minor, currency }) => showAmount(minor, currency)).join(' · ')}
                  </small>
                )}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p>Bu seçimde yenilenmeyen poliçe yok.</p>
      )}
    </section>
  );
}

const premiumKeys = ['newPremium', 'preservedPremium', 'lostPremium'] as const;

function kept(preserved: Amount[], lost: Amount[]) {
  if (preserved.length + lost.length === 0) return null;
  const currencies = new Set([...preserved, ...lost].map(({ currency }) => currency));
  if (currencies.size !== 1) return null;
  const sum = (items: Amount[]) => items.reduce((total, { minor }) => total + BigInt(minor), 0n);
  const keep = sum(preserved);
  const whole = keep + sum(lost);
  return whole > 0n ? Number((keep * 10000n) / whole) / 10000 : null;
}

export function PremiumSummary({
  premiums,
  link,
  showAmount,
}: {
  premiums: Summary['premiums'];
  link: (metric: (typeof premiumKeys)[number], currency: string) => string;
  showAmount: (minor: string, currency: string) => string;
}) {
  const keepShare = kept(premiums.preservedPremium, premiums.lostPremium);
  return (
    <section
      className="renewal-analysis-card analysis-premiums"
      aria-labelledby="analysis-premiums"
    >
      <h2 id="analysis-premiums">Primler</h2>
      {keepShare !== null && (
        <div className="analysis-meter">
          <p>
            Eski primin <strong>{percent.format(keepShare)}</strong> kadarı korundu
          </p>
          <span className="analysis-meter-track" aria-hidden="true">
            <span style={{ inlineSize: `${keepShare * 100}%` }} />
          </span>
        </div>
      )}
      <div className="renewal-analysis-premiums">
        {premiumKeys.map((key) => (
          <div key={key}>
            <h3>{analysisMetricLabels[key]}</h3>
            {premiums[key].length ? (
              premiums[key].map((amount) => (
                <Link key={amount.currency} to={link(key, amount.currency)} preventScrollReset>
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
      <p className="analysis-footnote">Her para biriminin toplamı ayrı gösterilir.</p>
    </section>
  );
}
