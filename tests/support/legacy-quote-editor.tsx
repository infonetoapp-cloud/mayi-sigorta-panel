import { useState, type ComponentProps } from 'react';
import type { TodayRenewalOffers as History } from '../../src/app/pages/today-work/TodayRenewalOffers';
import { RenewalQuotesSection } from '../../src/app/pages/today-work/RenewalQuotesSection';

// Exercise the retired quote editor's real write, retry and navigation guards
// independently from the read-only history shown on current call screens.
export function TodayRenewalOffers({
  task,
  active,
  onRisk,
  compareRenewal,
  canOperate,
  onBlocked,
}: ComponentProps<typeof History>) {
  const [opened, setOpened] = useState(false);
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) setOpened(true);
      }}
    >
      <summary>Eski teklif belgeleri</summary>
      {opened && (
        <RenewalQuotesSection
          active={active}
          renewalId={task.renewalId}
          renewalVersion={task.renewalVersion}
          renewalOpen={!['WON', 'LOST', 'VOIDED'].includes(task.renewalState)}
          onRisk={onRisk}
          compareRenewal={compareRenewal}
          canOperate={() => {
            if (canOperate()) return true;
            onBlocked();
            return false;
          }}
        />
      )}
    </details>
  );
}
