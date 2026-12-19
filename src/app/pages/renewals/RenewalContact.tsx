import { useId, useMemo, useState } from 'react';
import { Phone, X } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { CustomerCallFact } from '../customers/CustomerCallFact';
import { customerDetailFor } from '../customers/customer-read-schemas';
import { useCustomerResource } from '../customers/customer-resource';
import type { RenewalBrowseItem } from '../../../shared/renewal-browsing';

/** Request just the selected customer through the existing access-checked read. */
export function RenewalContact({ customer }: { customer: RenewalBrowseItem['customer'] }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const decoder = useMemo(() => customerDetailFor(customer.id), [customer.id]);
  const { data, loading, error, reload } = useCustomerResource(
    expanded ? '/api/customers/' + encodeURIComponent(customer.id) : null,
    decoder,
  );
  const primary =
    data?.type === 'COMPANY'
      ? data.contacts?.find((c) => c.isPrimary && c.status === 'ACTIVE')
      : undefined;
  return (
    <div className="renewal-contact">
      <Button
        type="button"
        variant="ghost"
        aria-controls={id}
        aria-expanded={expanded}
        aria-label={customer.displayName + (expanded ? ' telefonunu gizle' : ' telefonunu göster')}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? <X aria-hidden="true" /> : <Phone aria-hidden="true" />}
        {expanded ? 'Gizle' : 'Telefon'}
      </Button>
      <div id={id} hidden={!expanded}>
        {expanded && loading && <span role="status">Yükleniyor…</span>}
        {expanded && error && (
          <div role="alert">
            {error.message}
            {error.status >= 500 && (
              <Button type="button" variant="outline" onClick={reload}>
                Tekrar dene
              </Button>
            )}
          </div>
        )}
        {expanded &&
          data &&
          (data.archivedAt ? (
            <span>Arşivlenmiş müşteri</span>
          ) : (
            <dl>
              <CustomerCallFact
                customerId={data.id}
                phone={data.phone}
                onPhoneAdded={() => reload()}
                primaryContact={
                  primary && {
                    displayName: primary.firstName + ' ' + primary.lastName,
                    role: primary.role,
                    phone: primary.phone,
                  }
                }
              />
            </dl>
          ))}
      </div>
    </div>
  );
}
