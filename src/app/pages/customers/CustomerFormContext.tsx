import { useMemo, useState } from 'react';
import { FileText } from 'lucide-react';
import { customerHistoryPage } from '../../../shared/customer-history';
import { CustomerEditDialog } from '../../components/CustomerEditDialog';
import { Button } from '../../components/ui/button';
import { formatMoneyMinor } from '../../lib/monetary';
import { PolicyPeriodBadge, policyDate } from '../policies/policy-display';
import { policyListReadSchema } from '../policies/policy-read-schemas';
import { interactionOutcomes, interactionTime } from '../today-work/interaction-model';
import { useCustomerResource } from './customer-resource';

function CustomerContextPanel({ customerId }: { customerId: string }) {
  const id = encodeURIComponent(customerId);
  const policySchema = useMemo(
    () =>
      policyListReadSchema.refine((page) => page.items.every((p) => p.customerId === customerId)),
    [customerId],
  );
  const policies = useCustomerResource(
    `/api/policies?customerId=${id}&pageSize=5&sort=created_at_desc&includeLabels=true`,
    policySchema,
  );
  const history = useCustomerResource(
    `/api/customers/${id}/history?kind=INTERACTION`,
    customerHistoryPage,
  );
  const last = history.data?.items.find((item) => item.kind === 'INTERACTION');

  return (
    <div className="customer-form-context">
      <section aria-label="Son görüşme">
        <h3>Son görüşme</h3>
        {history.loading && <p role="status">Görüşme yükleniyor…</p>}
        {history.error && (
          <p role="alert">
            Görüşme okunamadı.{' '}
            <Button type="button" variant="outline" onClick={history.reload}>
              Yeniden dene
            </Button>
          </p>
        )}
        {history.data && !last && <p>Görüntülenebilen görüşme kaydı yok.</p>}
        {last && (
          <div className="customer-context-item">
            <strong>{interactionOutcomes[last.outcome]}</strong>
            <small>
              {interactionTime(last.occurredAt)}
              {last.contactName && ` · ${last.contactName}`}
            </small>
            {last.content && <p>{last.content}</p>}
          </div>
        )}
      </section>
      <section aria-label="Son poliçeler">
        <h3>Son poliçeler</h3>
        {policies.loading && <p role="status">Poliçeler yükleniyor…</p>}
        {policies.error && (
          <p role="alert">
            Poliçeler okunamadı.{' '}
            <Button type="button" variant="outline" onClick={policies.reload}>
              Yeniden dene
            </Button>
          </p>
        )}
        {policies.data?.items.length === 0 && <p>Görüntülenebilen poliçe kaydı yok.</p>}
        {!!policies.data?.items.length && (
          <ul>
            {policies.data.items.map((policy) => (
              <li className="customer-context-item" key={policy.id}>
                <div>
                  <strong>{policy.labels?.productName ?? policy.policyNumber}</strong>
                  <PolicyPeriodBadge policy={policy} />
                </div>
                <small>
                  {policy.labels && `${policy.labels.insurerName} · `}
                  {policy.policyNumber}
                </small>
                <dl>
                  <div>
                    <dt>Vade</dt>
                    <dd>{policyDate(policy.endDate)}</dd>
                  </div>
                  <div>
                    <dt>Prim</dt>
                    <dd>{formatMoneyMinor(policy.grossPremiumMinor, policy.currency)}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function CustomerFormContext({ customerId }: { customerId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <FileText aria-hidden="true" /> Poliçe ve görüşme özeti
      </Button>
      {open && (
        <CustomerEditDialog
          title="Poliçe ve görüşme özeti"
          closeLabel="Özeti kapat ve forma dön"
          onDismiss={() => setOpen(false)}
          searchPanel
        >
          <CustomerContextPanel key={customerId} customerId={customerId} />
        </CustomerEditDialog>
      )}
    </>
  );
}
