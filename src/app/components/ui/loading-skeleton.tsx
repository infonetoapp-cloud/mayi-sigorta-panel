/**
 * Quiet placeholder while a section loads (audit U10): grey bars in the shape of the content
 * instead of a separate "… yükleniyor" sentence per section. Screen readers still hear the label.
 */
export function LoadingSkeleton({
  label,
  lines = 2,
  className,
}: {
  label: string;
  lines?: number;
  className?: string;
}) {
  return (
    <div className={'loading-skeleton' + (className ? ' ' + className : '')} role="status">
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }, (_, index) => (
        <span key={index} className="loading-skeleton-bar" aria-hidden="true" />
      ))}
    </div>
  );
}
