import { Link } from 'react-router';
import type { z } from 'zod';
import type {
  RenewalAnalysisCounts,
  RenewalAnalysisQuery,
  renewalAnalysisSummarySchema,
} from '../../../shared/renewal-analysis';
import { storedPolicyDate } from '../policies/policy-display';
import { istanbulDay } from './renewal-deadline';

type Summary = z.infer<typeof renewalAnalysisSummarySchema>;
type Group = Summary['branches'][number];
export type ComparisonSide = 'current' | 'previous';
export type ComparisonLink = (branch: string, side: ComparisonSide, cursor?: string) => string;

const percent = new Intl.NumberFormat('tr-TR', { style: 'percent', maximumFractionDigits: 1 });
const points = new Intl.NumberFormat('tr-TR', {
  maximumFractionDigits: 1,
  signDisplay: 'exceptZero',
});
const number = new Intl.NumberFormat('tr-TR');

export function renewalRateDenominator(
  period: RenewalAnalysisQuery['period'],
  counts?: RenewalAnalysisCounts,
) {
  if (!counts) return 0;
  return period === 'due' ? counts.total : counts.won + counts.lost;
}

function rate(group: Group | undefined, period: RenewalAnalysisQuery['period']) {
  const denominator = renewalRateDenominator(period, group?.counts);
  return group && denominator ? { fraction: group.counts.won / denominator, denominator } : null;
}

export function RenewalYearComparison({
  summary,
  period,
  from,
  to,
  link,
}: {
  summary: Summary;
  period: RenewalAnalysisQuery['period'];
  from: string;
  to: string;
  link: ComparisonLink;
}) {
  const previous = summary.previous;
  const currentGroups = new Map(summary.branches.map((group) => [group.id, group]));
  const previousGroups = new Map(previous?.branches.map((group) => [group.id, group]));
  const groups = new Map([...previousGroups, ...currentGroups]);
  const rows = [...groups.values()]
    .map(({ id, name }) => {
      const current = currentGroups.get(id);
      const past = previousGroups.get(id);
      return {
        id,
        name,
        current,
        past,
        currentRate: rate(current, period),
        pastRate: rate(past, period),
      };
    })
    .filter(({ currentRate, pastRate }) => currentRate || pastRate)
    .sort(
      (a, b) =>
        (b.currentRate?.denominator ?? 0) - (a.currentRate?.denominator ?? 0) ||
        (b.pastRate?.denominator ?? 0) - (a.pastRate?.denominator ?? 0) ||
        a.name.localeCompare(b.name, 'tr'),
    );
  return (
    <section
      className="renewal-analysis-card renewal-analysis-compare"
      aria-labelledby="year-comparison"
    >
      <h2 id="year-comparison">Geçen yılla karşılaştırma</h2>
      {previous ? (
        <>
          <p>
            {storedPolicyDate(from)} – {storedPolicyDate(to)} ile {storedPolicyDate(previous.from)}{' '}
            – {storedPolicyDate(previous.to)}.
          </p>
          {to > istanbulDay() && (
            <p className="renewal-analysis-comparison-note">
              Seçili dönem devam ediyor. Sonuçlar değişebilir.
            </p>
          )}
          {rows.length ? (
            <table className="renewal-analysis-table renewal-analysis-rate-table">
              <thead>
                <tr>
                  <th scope="col">Branş</th>
                  <th scope="col">Bu dönem</th>
                  <th scope="col">Geçen yıl</th>
                  <th scope="col">
                    Fark <small>(yp)</small>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ id, name, current, past, currentRate, pastRate }) => {
                  const raw =
                    currentRate && pastRate ? currentRate.fraction - pastRate.fraction : null;
                  const change =
                    raw === null ? null : (Math.sign(raw) * Math.round(Math.abs(raw) * 1000)) / 10;
                  return (
                    <tr key={id}>
                      <th scope="row">{name}</th>
                      <td>
                        {currentRate && current ? (
                          <Link
                            to={link(id, 'current')}
                            preventScrollReset
                            aria-label={`${name}, bu dönem ${percent.format(currentRate.fraction)}, ${currentRate.denominator} kayıt`}
                          >
                            <strong>{percent.format(currentRate.fraction)}</strong>
                            <small>
                              {number.format(current.counts.won)} /{' '}
                              {number.format(currentRate.denominator)}
                            </small>
                          </Link>
                        ) : (
                          <span>Veri yok</span>
                        )}
                      </td>
                      <td>
                        {pastRate && past ? (
                          <Link
                            to={link(id, 'previous')}
                            preventScrollReset
                            aria-label={`${name}, geçen yıl ${percent.format(pastRate.fraction)}, ${pastRate.denominator} kayıt`}
                          >
                            <strong>{percent.format(pastRate.fraction)}</strong>
                            <small>
                              {number.format(past.counts.won)} /{' '}
                              {number.format(pastRate.denominator)}
                            </small>
                          </Link>
                        ) : (
                          <span>Veri yok</span>
                        )}
                      </td>
                      <td>
                        {change === null ? (
                          '—'
                        ) : (
                          <Link
                            to={link(id, 'current')}
                            preventScrollReset
                            className={
                              change > 0
                                ? 'renewal-analysis-change-up'
                                : change < 0
                                  ? 'renewal-analysis-change-down'
                                  : undefined
                            }
                            aria-label={`${name}, ${points.format(change)} yüzde puan fark, iki dönemin kayıtları`}
                          >
                            {points.format(change)}
                          </Link>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <p>İki dönemde de bu filtrelerle eşleşen kayıt yok.</p>
          )}
          <p>
            Oran ={' '}
            {period === 'due'
              ? 'yenilenen / dönemdeki yenilemeler'
              : 'yenilenen / sonuçlanan işler'}
            . Fark yüzde puan (yp) olarak gösterilir.
          </p>
        </>
      ) : (
        <p>Bu tarih aralığı için önceki yıl bulunmuyor.</p>
      )}
    </section>
  );
}
