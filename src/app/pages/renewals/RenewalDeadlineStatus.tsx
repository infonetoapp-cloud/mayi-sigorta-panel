import { CalendarCheck, CalendarDays, CircleAlert, Clock3 } from 'lucide-react';
import { RecordStatus, type RecordTone } from '../../components/ui/record-status';

const deadlineIcons = {
  danger: CircleAlert,
  waiting: Clock3,
  info: CalendarDays,
  success: CalendarCheck,
  neutral: null,
} as const;

export function RenewalDeadlineIcon({ tone }: { tone: RecordTone }) {
  const Icon = deadlineIcons[tone];
  return Icon ? (
    <Icon className="renewal-deadline-icon" data-tone={tone} aria-hidden="true" />
  ) : null;
}

export function RenewalDeadlineStatus({
  tone,
  text,
  prominent = false,
}: {
  tone: RecordTone;
  text: string;
  prominent?: boolean;
}) {
  return (
    <RecordStatus
      tone={tone}
      className="renewal-deadline-status"
      data-emphasis={prominent ? 'strong' : undefined}
    >
      <RenewalDeadlineIcon tone={tone} />
      {text}
    </RecordStatus>
  );
}
