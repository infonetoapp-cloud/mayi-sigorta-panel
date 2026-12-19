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
function ResultBar({ segments, scale }: { segments: Segment[]; scale: number }) {
  const whole = segments.reduce((sum, { value }) => sum + value, 0);
  const width = Math.max(whole / scale, 0) * 100;
  if (!whole) return <div className="analysis-bar analysis-bar--empty" aria-hidden="true" />;
  return (
    <div className="analysis-bar-area">
      <div
        className="analysis-bar"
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
              <span className="analysis-tip" role="presentation">
                {label}: {number.format(value)} ({share(value, whole)})
              </span>
            </span>
          ))}
      </div>
    </div>
  );
}

export function ResultOverview({
  counts,
  period,
  link,
}: {
  counts: RenewalAnalysisCounts;
  period: Period;
  link: (metric: AnalysisMetric) => string;
}) {
  const denominator = renewalRateDenominator(period, counts);
  const pendingOnly = period !== 'closed' && counts.won + counts.lost === 0 && counts.open > 0;
  const segments = resultSegments(counts, period);
  const totalLabel = period === 'closed' ? 'Sonuçlanan işler' : analysisMetricLabels.total;
  const totalValue = period === 'closed' ? counts.won + counts.lost : counts.total;
  return (
    <section
      className="renewal-analysis-card analysis-overview"
      aria-labelledby="analysis-overview-title"
    >
      <div className="analysis-donut">
        <svg
          viewBox="0 0 120 120"
          fill="none"
          strokeWidth="12"
          aria-hidden="true"
          focusable="false"
        >
          <circle cx="60" cy="60" r="52" stroke="var(--analysis-track)" />
          {totalValue > 0 &&
            segments.map(({ key, value }, index) => {
              if (!value) return null;
              const before = segments
                .slice(0, index)
                .reduce((sum, segment) => sum + segment.value, 0);
              return (
                <circle
                  key={key}
                  data-outcome={key}
                  cx="60"
                  cy="60"
                  r="52"
                  pathLength="100"
                  transform="rotate(-90 60 60)"
                  stroke={`var(--analysis-${key})`}
                  strokeDasharray={`${(100 * value) / totalValue} 100`}
                  strokeDashoffset={(-100 * before) / totalValue}
                />
              );
            })}
        </svg>
        <div className="analysis-hero">
          <h2 id="analysis-overview-title">{pendingOnly ? 'Sonuç bekliyor' : 'Yenileme oranı'}</h2>
          <strong className={denominator ? 'analysis-hero-value' : 'analysis-hero-empty'}>
            {pendingOnly
              ? counts.open + ' açık'
              : denominator
                ? percent.format(counts.won / denominator)
                : 'Veri yok'}
          </strong>
        </div>
      </div>
      <div className="analysis-overview-chart">
        <Link
          className="analysis-total"
          to={link(period === 'closed' ? 'closed' : 'total')}
          preventScrollReset
          aria-label={`${totalLabel}, ${totalValue} kayıt`}
        >
          <span>
            {denominator
              ? `${number.format(denominator)} ${period === 'due' ? 'yenilemeden' : 'sonuçlanan işten'} ${number.format(counts.won)} tanesi yenilendi`
              : period === 'due'
                ? 'Bu dönemde vadesi gelen yenileme yok.'
                : 'Bu dönemde sonuçlanan iş yok.'}
          </span>
          <ArrowRight size={16} aria-hidden="true" />
        </Link>
        <div className="renewal-analysis-tiles analysis-legend">
          {segments.map(({ key, label, value }) => (
            <Link
              key={key}
              to={link(key)}
              preventScrollReset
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

function percentWidth(fraction: number) {
  return Math.max(0, Math.min(1, fraction)) * 100 + '%';
}

function rate(group: Group | undefined, period: Period) {
  const denominator = renewalRateDenominator(period, group?.counts);
  return group && group.counts.won + group.counts.lost > 0 && denominator
    ? { fraction: group.counts.won / denominator, denominator }
    : null;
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
        {!compare && (
          <ul className="analysis-key" aria-label="Renkler">
            {metrics.map((key) => (
              <li key={key}>
                <i className={`analysis-swatch analysis-swatch--${key}`} aria-hidden="true" />
                {resultNames[key].one}
              </li>
            ))}
          </ul>
        )}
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
          {rows.map(({ id, name, now, nowRate, beforeRate, volume }) => {
            const raw = nowRate && beforeRate ? nowRate.fraction - beforeRate.fraction : null;
            const change =
              raw === null ? null : (Math.sign(raw) * Math.round(Math.abs(raw) * 1000)) / 10;
            return (
              <li key={id} className="analysis-group-row">
                <div className="analysis-group-head">
                  <strong>{name}</strong>
                  {now && volume > 0 && (
                    <Link
                      to={drill(id, period === 'due' ? 'total' : 'closed')}
                      preventScrollReset
                      aria-label={`${name}, ${period === 'due' ? 'toplam' : 'sonuçlanan'}, ${volume} kayıt`}
                    >
                      {number.format(volume)} {period === 'due' ? 'yenileme' : 'sonuç'}
                    </Link>
                  )}
                </div>
                {!compare && now && volume > 0 && (
                  <ResultBar segments={resultSegments(now.counts, period)} scale={scale} />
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
                      {(
                        [
                          ['current', 'Bu dönem', nowRate],
                          ['previous', 'Geçen yıl', beforeRate],
                        ] as const
                      ).map(([side, label, entry]) => {
                        if (side === 'previous' && !previous) return null;
                        if (!entry)
                          return (
                            <span key={side} className="analysis-rate-empty">
                              {side === 'current' ? 'Bu dönemde kayıt yok.' : 'Geçen yıl veri yok'}
                            </span>
                          );
                        return (
                          <Link
                            key={side}
                            to={compare(id, side)}
                            preventScrollReset
                            className="analysis-rate"
                            data-side={side}
                            aria-label={`${name}, ${side === 'current' ? 'bu dönem' : 'geçen yıl'} ${percent.format(entry.fraction)}, ${entry.denominator} kayıt`}
                          >
                            <span>{label}</span>
                            <span className="analysis-rate-track" aria-hidden="true">
                              <span style={{ inlineSize: percentWidth(entry.fraction) }} />
                            </span>
                            <strong>{percent.format(entry.fraction)}</strong>
                          </Link>
                        );
                      })}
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
          {period === 'due'
            ? 'Açık kayıtlar da yenileme oranına dahildir.'
            : 'Yalnız sonuçlanan işler hesaba katılır.'}{' '}
          Çubuklar yenileme oranını gösterir.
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
