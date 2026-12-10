import type { RenewalAnalysisCounts, RenewalAnalysisQuery } from '../../../shared/renewal-analysis';

export type ComparisonSide = 'current' | 'previous';
export type ComparisonLink = (branch: string, side: ComparisonSide, cursor?: string) => string;

export function renewalRateDenominator(
  period: RenewalAnalysisQuery['period'],
  counts?: RenewalAnalysisCounts,
) {
  if (!counts) return 0;
  return period === 'due' ? counts.total : counts.won + counts.lost;
}
