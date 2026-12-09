import { CarFront, HeartPulse, House, ShieldCheck } from 'lucide-react';
import { useCustomerCoverage } from './CustomerCoverage';
import type { CustomerCoverageSummary } from '../../../shared/customer-coverage';
import { LoadingSkeleton } from '../../components/ui/loading-skeleton';

const branchIcons = [
  [/sağlık/i, HeartPulse],
  [/konut|dask|deprem/i, House],
  [/kasko|trafik|motorlu/i, CarFront],
] as const;

export function CustomerActiveBranches({ customerId }: { customerId: string }) {
  const coverage = useCustomerCoverage(customerId, 'all');
  return <CustomerBranchSummary coverage={coverage} />;
}

export function CustomerBranchSummary({
  coverage: { data, error, loading },
}: {
  coverage: {
    data: Pick<CustomerCoverageSummary, 'available' | 'types'> | null | undefined;
    loading: boolean;
    error?: unknown;
  };
}) {
  const types = data?.available ? data.types : [];
  return (
    <div className="today-contact-branches">
      <h2>Yürürlükteki branşlar</h2>
      {types.length > 0 ? (
        <ul role="list" aria-label="Yürürlükteki branşlar">
          {types.map(({ label }) => {
            const Icon = branchIcons.find(([pattern]) => pattern.test(label))?.[1] ?? ShieldCheck;
            return (
              <li key={label}>
                <Icon aria-hidden="true" />
                <span>{label}</span>
              </li>
            );
          })}
        </ul>
      ) : loading ? (
        <LoadingSkeleton label="Branşlar yükleniyor…" lines={1} />
      ) : (
        <p>
          {error || !data?.available
            ? 'Branş özeti görüntülenemiyor.'
            : 'Yürürlükte poliçe bulunmuyor.'}
        </p>
      )}
    </div>
  );
}
