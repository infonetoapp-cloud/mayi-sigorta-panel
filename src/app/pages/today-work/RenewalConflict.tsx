import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { TodayTaskDto } from '../../../shared/types';
import { useCustomerResource } from '../customers/customer-resource';
import { storedPolicyDate } from '../policies/policy-display';
import { renewalBrowsePageSchema, renewalDetailFor } from '../renewals/renewal-browse-schemas';
import { interactionTime } from './interaction-model';

export function FollowupChanges({ before, after }: { before: TodayTaskDto; after: TodayTaskDto }) {
  const previous = interactionTime(before.dueAt);
  const current = interactionTime(after.dueAt);
  return (
    <p>
      {previous && current && previous !== current
        ? `Takip zamanı ${previous} yerine ${current} oldu.`
        : current && previous
          ? `Takip zamanı değişmedi. ${current}`
          : 'Takip bilgileri güncellendi.'}
      {before.assigneeMembershipId !== after.assigneeMembershipId && ' Takibin sorumlusu değişti.'}
    </p>
  );
}

function SharedNextCycle({ target }: { target: TodayTaskDto }) {
  // Use the agency's policy dates only. Another employee's call calendar is private.
  const query = new URLSearchParams({
    view: 'PORTFOLIO',
    customerId: target.customerId,
    policyId: target.policyId ?? '',
  });
  const { data } = useCustomerResource(
    target.policyId ? '/api/renewals?' + query : null,
    renewalBrowsePageSchema,
  );
  const next = data?.items.find(
    (row) =>
      row.id === target.renewalId &&
      row.state === 'LOST' &&
      row.policy.id === target.policyId &&
      row.customer.id === target.customerId,
  )?.opportunity;
  if (!next) return null;
  return (
    <div>
      {next.cycleDate && (
        <p>
          {next.dateBasis === 'MANUAL' ? 'Tahmini sonraki vade' : 'Sonraki vade'} ·{' '}
          {storedPolicyDate(next.cycleDate)}
        </p>
      )}
      <a
        href={'/sales-cases/' + encodeURIComponent(next.caseId)}
        target="_blank"
        rel="noopener noreferrer"
      >
        Sonraki dönem kaydını yeni sekmede aç
      </a>
    </div>
  );
}

// Read independently so that checking another employee's result never replaces a dirty editor.
export function RenewalConflict({
  target,
  message,
  masked,
  children,
}: {
  target: TodayTaskDto;
  message: string;
  masked: boolean;
  children: ReactNode;
}) {
  const path = '/renewals/' + encodeURIComponent(target.renewalId);
  const decoder = useMemo(() => renewalDetailFor(target.renewalId), [target.renewalId]);
  const { data, loading } = useCustomerResource(masked ? null : '/api' + path, decoder);
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!loading) notice.current?.focus();
  }, [loading]);
  if (masked) return children;
  const closed =
    data &&
    ['WON', 'LOST', 'VOIDED'].includes(data.state) &&
    !data.isOpen &&
    data.customer.id === target.customerId &&
    data.policy.id === target.policyId
      ? data
      : null;
  const result =
    closed?.state === 'WON'
      ? 'Bu dönem için poliçe zaten kaydedildi.'
      : closed?.state === 'LOST'
        ? 'Bu dönem yenilenmedi olarak kapatıldı.'
        : 'Bu yenileme kapatıldı.';
  const when = interactionTime(closed?.closedAt);
  return (
    <div ref={notice} tabIndex={-1} className="renewal-conflict">
      {loading ? (
        <p role="status">Yenilemenin son durumu kontrol ediliyor…</p>
      ) : closed ? (
        <>
          <p role="alert">{result} İşleminiz kaydedilmedi. Taslağınız bu sekmede duruyor.</p>
          {(closed.closure?.closedByName || when) && (
            <p>{[closed.closure?.closedByName, when].filter(Boolean).join(' · ')}</p>
          )}
          {closed.state === 'LOST' && <SharedNextCycle target={target} />}
        </>
      ) : (
        <>
          <p role="alert">{message}</p>
          {children}
        </>
      )}
      <a href={path} target="_blank" rel="noopener noreferrer">
        Güncel yenilemeyi yeni sekmede aç
      </a>
    </div>
  );
}
