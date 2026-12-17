import { FinanceSummary } from '../finance/FinanceSummary';
import { useEffect, useMemo, useRef } from 'react';
import { Link, useLocation } from 'react-router';
import { CheckCircle2, FileText, UserRound } from 'lucide-react';
import { z } from 'zod';
import type { PolicyDetailDto } from '../../../shared/types';
import { useCan } from '../../access';
import { Button } from '../../components/ui/button';
import { useCustomerResource } from '../customers/customer-resource';
import { customerPoliciesUrl } from '../customers/customer-history-navigation';
import { policyDetailFor } from './policy-read-schemas';
import { storedPolicyDate } from './policy-display';
import { vehicleLabel } from '../../../shared/vehicles';

const key = z.string().regex(/^(?!\.{1,2}$)[A-Za-z0-9_.:-]{1,128}$/);
const reference = z.object({ policyId: key, customerId: key });
export type SavedPolicy = z.infer<typeof reference>;

export function useSelectedPolicy(policyId: unknown, customerId: string) {
  const id = key.safeParse(policyId).data;
  const decoder = useMemo(
    () => policyDetailFor(id ?? '').refine((policy) => policy.customerId === customerId),
    [id, customerId],
  );
  const read = useCustomerResource(id ? '/api/policies/' + encodeURIComponent(id) : null, decoder);
  return { ...read, data: read.data?.customerId === customerId ? read.data : undefined };
}

export function useRenewalOpening(policy?: PolicyDetailDto) {
  const canReadRenewals = useCan('renewal.read');
  const start = policy?.renewalAvailableOn;
  if (
    !canReadRenewals ||
    !policy ||
    policy.status !== 'ACTIVE' ||
    policy.archivedAt ||
    !start ||
    start >= policy.endDate ||
    !z.iso.date().safeParse(policy.endDate).success
  )
    return;
  return start;
}

function PolicyLinks({
  policy,
  detail,
  workReturn,
}: {
  policy: PolicyDetailDto;
  detail?: boolean;
  workReturn?: string;
}) {
  const canReadCustomer = useCan('customer.read');
  const start = useRenewalOpening(policy);
  const state = workReturn ? { workReturn } : undefined;
  return (
    <>
      <div className="policy-next-row">
        {!detail && (
          <div className="policy-next-identity">
            <strong>
              Poliçe <span>{policy.policyNumber}</span>
            </strong>
            <span>
              {policy.customer.displayName} · {policy.branch.name}
            </span>
          </div>
        )}
        <dl>
          {policy.vehicle && (
            <div>
              <dt>Araç</dt>
              <dd>{vehicleLabel(policy.vehicle.details)}</dd>
            </div>
          )}
          <div>
            <dt>Poliçe bitişi</dt>
            <dd>
              <time dateTime={policy.endDate}>{storedPolicyDate(policy.endDate)}</time>
            </dd>
          </div>
          {start && (
            <div>
              <dt>Yenileme açılışı</dt>
              <dd>
                <time dateTime={start}>{storedPolicyDate(start)}</time>
              </dd>
            </div>
          )}
        </dl>
        <div className="policy-next-actions">
          {!detail && (
            <Button asChild>
              <Link to={'/policies/' + encodeURIComponent(policy.id)} state={state}>
                <FileText size={16} aria-hidden="true" /> Poliçeyi aç
              </Link>
            </Button>
          )}
          {canReadCustomer && (
            <Button asChild variant="outline">
              <Link
                to={customerPoliciesUrl(policy.customerId)}
                state={{ ...state, selectedPolicyId: policy.id }}
              >
                <UserRound size={16} aria-hidden="true" /> Müşteri kartı
              </Link>
            </Button>
          )}
        </div>
      </div>
      <FinanceSummary
        customerId={policy.customerId}
        policyId={policy.id}
        active={policy.status === 'ACTIVE' && !policy.archivedAt}
      />
    </>
  );
}

function Receipt({
  message,
  children,
  linked,
}: {
  message?: string;
  children: React.ReactNode;
  linked?: boolean;
}) {
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!message) return;
    notice.current?.focus({ preventScroll: true });
    notice.current?.scrollIntoView?.({ block: 'nearest' });
  }, [message]);
  return (
    <section
      className="policy-next"
      aria-label={message ? 'Kaydedilen poliçe' : linked ? 'Bağlı poliçe' : 'Poliçe takvimi'}
    >
      {message && (
        <p ref={notice} tabIndex={-1} role="status">
          <CheckCircle2 aria-hidden="true" size={18} />
          {message}
        </p>
      )}
      {children}
    </section>
  );
}

export function PolicyNextSteps({
  policy,
  message,
}: {
  policy: PolicyDetailDto;
  message?: string;
}) {
  return (
    <Receipt message={message}>
      <PolicyLinks policy={policy} detail />
    </Receipt>
  );
}

// Only carry IDs between screens. Re-read under the current session and verify both IDs.
export function SavedPolicyReceipt({
  policyId,
  customerId,
  message,
  workReturn,
}: SavedPolicy & {
  message?: string;
  workReturn?: string;
}) {
  const { data, error, reload } = useSelectedPolicy(policyId, customerId);
  return (
    <Receipt message={message} linked>
      {data ? (
        <PolicyLinks policy={data} workReturn={workReturn} />
      ) : error ? (
        <div className="policy-next-row">
          <span>{error.message}</span>
          {error.status >= 500 && (
            <Button type="button" variant="outline" onClick={reload}>
              Poliçe bilgilerini tekrar getir
            </Button>
          )}
        </div>
      ) : (
        <span>Poliçe bilgileri getiriliyor…</span>
      )}
    </Receipt>
  );
}

export function RenewalReturnNotice() {
  const { state } = useLocation();
  if (typeof state?.renewalNotice !== 'string') return null;
  const saved = reference.safeParse(state.savedPolicy);
  return saved.success ? (
    <SavedPolicyReceipt {...saved.data} message={state.renewalNotice} />
  ) : (
    <p role="status">{state.renewalNotice}</p>
  );
}
