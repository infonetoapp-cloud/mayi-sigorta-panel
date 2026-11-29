import { useSearchParams } from 'react-router';
import type { CustomerDetailDto } from '../../../shared/types';
import { BackLink } from '../../components/layout/BackLink';
import { PageHeader } from '../../components/layout/PageContainer';
import { PolicyPanel } from '../../components/PolicyPanel';
import { useCustomerResource } from '../customers/customer-resource';
import { PolicyReadNotice } from './policy-display';
function CustomerHandoff({ id }: { id: string }) {
  const state = useCustomerResource<CustomerDetailDto>(`/api/customers/${encodeURIComponent(id)}`);
  return (
    <>
      <PolicyReadNotice {...state} />
      {state.data &&
        (state.data.archivedAt ? (
          <p role="alert">İşleme kapalı müşteri için yeni poliçe oluşturulamaz.</p>
        ) : (
          <PolicyPanel initialCustomer={state.data} />
        ))}
    </>
  );
}
export default function PolicyLegacyPage() {
  const [params] = useSearchParams();
  const customerId = params.get('customerId');
  return (
    <div className="customer-modern">
      <BackLink to="/policies">Poliçe listesine dön</BackLink>
      <PageHeader title="Poliçe işlemleri" />
      {customerId ? <CustomerHandoff key={customerId} id={customerId} /> : <PolicyPanel />}
    </div>
  );
}
