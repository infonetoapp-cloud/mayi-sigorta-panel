import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils';

export type RecordTone = 'neutral' | 'info' | 'waiting' | 'success' | 'danger';

export function RecordStatus({
  tone = 'neutral',
  className,
  ...props
}: ComponentProps<'span'> & { tone?: RecordTone }) {
  return <span {...props} className={cn('record-status', className)} data-tone={tone} />;
}
