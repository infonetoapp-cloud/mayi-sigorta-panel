import { Phone } from 'lucide-react';
import type { PrimaryContactSummary } from '../../../shared/types';
import { Button } from '../../components/ui/button';

export function CustomerCallFact({
  phone,
  primaryContact,
}: {
  phone: string | null;
  primaryContact?: PrimaryContactSummary;
}) {
  const directPhone = primaryContact?.phone?.trim();
  const number = directPhone || phone?.trim();
  const href = number && 'tel:' + number.replace(/[\s().-]+/g, '');
  if (!primaryContact)
    return (
      <div className="customer-call-fact">
        <dt>
          <Phone size={16} aria-hidden="true" /> Telefon
        </dt>
        <dd>
          {href ? (
            <Button asChild variant="outline" className="customer-call-number">
              <a href={href}>{number}</a>
            </Button>
          ) : (
            'Telefon belirtilmedi'
          )}
        </dd>
      </div>
    );

  return (
    <div className="customer-call-fact" data-primary>
      <dt>Ana irtibat</dt>
      <dd className="customer-call-contact">
        <strong>{primaryContact.displayName}</strong>
        {primaryContact.role && <span className="customer-call-role">{primaryContact.role}</span>}
        {href ? (
          <Button asChild variant="outline" className="customer-call-number">
            <a
              href={href}
              aria-label={
                directPhone ? primaryContact.displayName + ' numarasını ara: ' + number : undefined
              }
            >
              <Phone aria-hidden="true" />
              {directPhone ? number : 'Şirketi ara · ' + number}
            </a>
          </Button>
        ) : (
          <span className="customer-call-role">Telefon belirtilmedi</span>
        )}
      </dd>
    </div>
  );
}
