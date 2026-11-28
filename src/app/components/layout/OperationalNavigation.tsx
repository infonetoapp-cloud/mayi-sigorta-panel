import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '../ui/button';

export function ReturnToRecords({
  onClick,
  disabled,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  children: string;
}) {
  return (
    <Button className="page-back-link" variant="outline" onClick={onClick} disabled={disabled}>
      <ArrowLeft aria-hidden="true" />
      {children}
    </Button>
  );
}

export function RecordPagination({ first, next }: { first?: () => void; next?: () => void }) {
  if (!first && !next) return null;
  return (
    <nav className="operation-pagination" aria-label="Liste sayfaları">
      {first && (
        <Button variant="outline" size="icon" aria-label="İlk sayfa" onClick={first}>
          <ChevronLeft aria-hidden="true" />
        </Button>
      )}
      {next && (
        <Button variant="outline" size="icon" aria-label="Sonraki sayfa" onClick={next}>
          <ChevronRight aria-hidden="true" />
        </Button>
      )}
    </nav>
  );
}
