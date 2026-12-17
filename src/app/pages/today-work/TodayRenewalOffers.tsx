import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { TodayTaskDto } from '../../../shared/types';
import { RenewalPriceWorkspace } from '../sales/RenewalPriceWorkspace';
import { RenewalQuotesSection, type QuoteRisk } from './RenewalQuotesSection';
import type { SalesPriceRevision } from '../../../shared/sales-prices';

const clean: QuoteRisk = { dirty: false, unresolved: false };

export function TodayRenewalOffers({
  task,
  active,
  canOperate,
  onBlocked,
  compareRenewal,
  onRisk,
  onContinueToOutcome,
  onIssue,
}: {
  task: TodayTaskDto;
  active: boolean;
  canOperate: () => boolean;
  onBlocked: () => void;
  compareRenewal: (signal: AbortSignal) => Promise<number | null>;
  onRisk: (risk: QuoteRisk) => void;
  onContinueToOutcome: () => void;
  onIssue?: (price: SalesPriceRevision) => void;
}) {
  const [history, setHistory] = useState(false);
  const [visited, setVisited] = useState(false);
  const [priceRisk, setPriceRisk] = useState(clean);
  const [legacyRisk, setLegacyRisk] = useState(clean);
  const dirty = priceRisk.dirty || legacyRisk.dirty;
  const unresolved = priceRisk.unresolved || legacyRisk.unresolved;
  const renewalOpen = !['WON', 'LOST', 'VOIDED'].includes(task.renewalState);
  useEffect(() => onRisk({ dirty, unresolved }), [dirty, unresolved, onRisk]);

  return (
    <details className="today-offer-documents" onToggle={(e) => setHistory(e.currentTarget.open)}>
      <summary>
        Teklif geçmişi <ChevronDown aria-hidden="true" />
      </summary>
      <RenewalPriceWorkspace
        active={active && history}
        renewalId={task.renewalId}
        customerId={task.customerId}
        selectedTaskId={task.taskId}
        readOnly
        canOperate={() => canOperate() && !legacyRisk.dirty && !legacyRisk.unresolved}
        onRisk={setPriceRisk}
        onContinue={onContinueToOutcome}
        onIssue={renewalOpen ? onIssue : undefined}
      />
      <details
        className="today-offer-documents"
        onToggle={(event) => {
          if (event.currentTarget.open) setVisited(true);
        }}
      >
        <summary>
          Eski teklif belgeleri
          <ChevronDown aria-hidden="true" />
        </summary>
        {visited && (
          <RenewalQuotesSection
            active={active}
            renewalId={task.renewalId}
            renewalVersion={task.renewalVersion}
            renewalOpen={false}
            compareRenewal={compareRenewal}
            canOperate={() => {
              if (!canOperate()) {
                onBlocked();
                return false;
              }
              return !priceRisk.dirty && !priceRisk.unresolved;
            }}
            onRisk={setLegacyRisk}
          />
        )}
      </details>
    </details>
  );
}
