import { CalendarDays, CircleAlert, Clock3 } from 'lucide-react';
import type { RenewalStateCode, TaskDueBucket } from '../../../shared/types';
import { RecordStatus } from '../../components/ui/record-status';
import { workUrl } from './work-navigation';

export const workStatuses = {
  OVERDUE: {
    label: 'Görev gecikti',
    heading: 'Geciken görevler',
    icon: CircleAlert,
    tone: 'waiting',
  },
  TODAY: { label: 'Bugün', heading: 'Bugün yapılacak', icon: Clock3, tone: 'waiting' },
  UPCOMING: {
    label: 'Yaklaşan',
    heading: 'Yaklaşan takipler',
    icon: CalendarDays,
    tone: 'neutral',
  },
} as const;

export function WorkStatus({ bucket }: { bucket: TaskDueBucket }) {
  const { icon: Icon, label, tone } = workStatuses[bucket];
  return (
    <RecordStatus className="work-status-label" data-bucket={bucket} tone={tone}>
      <Icon size={14} aria-hidden="true" />
      {label}
    </RecordStatus>
  );
}

export function renewalWorkAction(state: RenewalStateCode) {
  if (state === 'CONTACT_PENDING')
    return { section: 'communication', label: 'Görüşmeyi aç' } as const;
  if (state === 'AWAITING_RESPONSE' || state === 'QUOTE_SENT')
    return { section: 'communication', label: 'Müşteri yanıtını aç' } as const;
  return { section: 'communication', label: 'Görüşmeyi aç' } as const;
}

type NavigableWork = { taskId: string } & (
  | { kind: 'GENERAL'; caseId: string | null }
  | { kind?: 'RENEWAL_FOLLOWUP'; renewalState: RenewalStateCode }
);

export function workActionHref(task: NavigableWork) {
  if (task.kind === 'GENERAL')
    return task.caseId
      ? `/sales-cases/${encodeURIComponent(task.caseId)}`
      : `/tasks/${encodeURIComponent(task.taskId)}`;
  return workUrl(task.taskId, 'WORK') + `&work=${renewalWorkAction(task.renewalState).section}`;
}

export function workActionLabel(task: NavigableWork) {
  if (task.kind === 'GENERAL') return task.caseId ? 'Takip detayını aç' : 'Görevi aç';
  return renewalWorkAction(task.renewalState).label;
}
