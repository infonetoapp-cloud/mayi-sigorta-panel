import { useCallback } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { App, type TabType } from '../App';
import { BackLink } from '../components/layout/BackLink';
import { Button } from '../components/ui/button';

/** Temporary adapter: keep domain forms, mutation protocols and task privacy
 * intact. Only replace tab navigation and the redundant legacy header. */
export default function CompatibilityPage({
  page,
  customerMode,
}: {
  page: TabType;
  customerMode?: 'advanced' | 'new' | 'legacy';
}) {
  const navigate = useNavigate();
  const { customerId } = useParams();
  const onCustomerCreate = useCallback(() => {
    void navigate('/customers/new');
  }, [navigate]);
  return (
    <>
      {customerMode && (
        <div className="customer-legacy-notice">
          <BackLink to={customerId ? `/customers/${encodeURIComponent(customerId)}` : '/customers'}>
            {customerId ? 'Müşteri profiline dön' : 'Müşteri listesine dön'}
          </BackLink>
          {customerMode === 'advanced' && <h2>Atama, arşiv ve kimlik işlemleri</h2>}
          {customerMode === 'advanced' && customerId && (
            <>
              <Button asChild variant="outline">
                <Link to={`/customers/${encodeURIComponent(customerId)}?section=contact`}>
                  İletişim bilgilerine git
                </Link>
              </Button>
            </>
          )}
        </div>
      )}
      <App
        page={page}
        initialCustomerId={customerMode === 'advanced' ? customerId : undefined}
        onCustomerCreate={onCustomerCreate}
        createCustomer={customerMode === 'new'}
        onPolicyCreate={(customer) => {
          void navigate(`/policies/legacy?customerId=${encodeURIComponent(customer.id)}`);
        }}
        onNavigate={(tab) => {
          void navigate(
            tab === 'overview' ? '/' : tab === 'policies' ? '/policies/legacy' : `/${tab}`,
          );
        }}
      />
    </>
  );
}
