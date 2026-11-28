import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { TodayTaskDto } from '../../../shared/types';
import { RenewalPriceWorkspace } from '../sales/RenewalPriceWorkspace';
import { RenewalQuotesSection, type QuoteRisk } from './RenewalQuotesSection';

const clean: QuoteRisk = { dirty: false, unresolved: false };

export function TodayRenewalOffers({
  task,
  active,
  canOperate,
  onBlocked,
  compareRenewal,
  onRisk,
  onContinueToOutcome,
}: {
  task: TodayTaskDto;
  active: boolean;
  canOperate: () => boolean;
  onBlocked: () => void;
  compareRenewal: (signal: AbortSignal) => Promise<number | null>;
  onRisk: (risk: QuoteRisk) => void;
  onContinueToOutcome: () => void;
}) {
  const [visited, setVisited] = useState(false);
  const [priceRisk, setPriceRisk] = useState(clean);
  const [legacyRisk, setLegacyRisk] = useState(clean);
  const dirty = priceRisk.dirty || legacyRisk.dirty;
  const unresolved = priceRisk.unresolved || legacyRisk.unresolved;
  const renewalOpen = !['WON', 'LOST', 'VOIDED'].includes(task.renewalState);
  useEffect(() => onRisk({ dirty, unresolved }), [dirty, unresolved, onRisk]);

  return (
    <>
      {active && !canOperate() && (
        <p role="status">Teklif kaydı için önce açık taslağı kapatın veya işlemi doğrulayın.</p>
      )}
      <RenewalPriceWorkspace
        active={active}
        renewalId={task.renewalId}
        customerId={task.customerId}
        selectedTaskId={task.taskId}
        readOnly={!renewalOpen}
        canOperate={() => canOperate() && !legacyRisk.dirty && !legacyRisk.unresolved}
        onRisk={setPriceRisk}
        onContinue={onContinueToOutcome}
      />
      <details
        className="today-offer-documents"
        onToggle={(event) => {
          if (event.currentTarget.open) setVisited(true);
        }}
      >
        <summary>
          Teklif belgeleri ve önceki işlemler
          <ChevronDown aria-hidden="true" />
        </summary>
        {visited && (
          <RenewalQuotesSection
            active={active}
            renewalId={task.renewalId}
            renewalVersion={task.renewalVersion}
            renewalOpen={renewalOpen}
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
    </>
  );
}
