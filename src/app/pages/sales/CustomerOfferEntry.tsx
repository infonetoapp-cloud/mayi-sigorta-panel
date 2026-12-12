import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import type { InsuranceBranchDto } from '../../../shared/types';
import type { SalesCaseDto } from '../../../shared/sales';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { CustomerNumberGuard } from '../customers/CustomerNumberGuard';
import { readCustomerResource, useCustomerResource } from '../customers/customer-resource';
import { registrationInsurer } from '../customers/customer-creation';
import { FollowupTimeChoices } from '../today-work/FollowupTimeChoices';
import { canonicalOccurrence } from '../today-work/interaction-model';
import { OfferAmountForm } from './OfferAmountForm';
import { SalesWriteError, verifySalesCommand, type SalesAttempt } from './sales-write';
import type { PriceRisk } from './SalesPricesSection';

export function CustomerOfferEntry({
  customer,
}: {
  customer: { id: string; displayName: string };
}) {
  const route = useLocation();
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const customerUrl = '/customers/' + encodeURIComponent(customer.id);
  const branches = useCustomerResource<InsuranceBranchDto[]>('/api/catalogs/branches');
  const [branchChoice, setBranchChoice] = useState('');
  const choices = branches.data?.filter((branch) => branch.status === 'ACTIVE') ?? [];
  const branchId = branchChoice || (choices.length === 1 ? choices[0]!.id : '');
  const [due, setDue] = useState('');
  const [similar, setSimilar] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [workId, setWorkId] = useState('');
  const [savedId, setSavedId] = useState('');
  const [risk, setRisk] = useState<PriceRisk>({ dirty: false, unresolved: false });
  const admission = useRef<SalesAttempt | null>(null);
  useEffect(() => heading.current?.focus(), []);

  async function resolveCase() {
    const dueAt = canonicalOccurrence(due);
    if (!branchId || !dueAt)
      throw new SalesWriteError(400, 'INCOMPLETE', 'Branşı ve takip zamanını kontrol edin.');
    if (similar && !confirmed)
      throw new SalesWriteError(400, 'CONFIRM_SIMILAR', 'Ayrı bir teklif kaydını onaylayın.');
    let caseId = workId;
    if (!caseId) {
      const command = admission.current ?? {
        url: `/api${customerUrl}/sales-cases`,
        body: JSON.stringify({
          context: 'NEW_BUSINESS',
          branchId,
          cycleDate: null,
          dateBasis: 'MANUAL',
          followup: { dueAt },
          confirmSimilar: confirmed,
        }),
        key: crypto.randomUUID(),
      };
      admission.current = command;
      try {
        const result = await verifySalesCommand(command, (accepted) => {
          admission.current = accepted;
        });
        caseId = result.caseId;
        setWorkId(caseId);
        admission.current = null;
      } catch (error) {
        if (error instanceof SalesWriteError && error.definitive) {
          admission.current = null;
          if (error.code === 'SIMILAR_OPEN_CASES') setSimilar(true);
        }
        throw error;
      }
    }
    const recorded = await readCustomerResource<SalesCaseDto>(
      '/api/sales-cases/' + encodeURIComponent(caseId),
    );
    if (
      recorded.id !== caseId ||
      recorded.customerId !== customer.id ||
      recorded.branchId !== branchId ||
      recorded.context !== 'NEW_BUSINESS' ||
      !Number.isSafeInteger(recorded.version) ||
      recorded.version < 1
    )
      throw new Error('Teklif çalışması doğrulanamadı. Bilgilerinizi koruduk.');
    return recorded;
  }

  return (
    <Card className="customer-quick-offer">
      <CustomerNumberGuard
        label="Teklif"
        protectSearch
        dirty={risk.dirty || (!savedId && !!(branchChoice || due))}
        unresolved={risk.unresolved}
      />
      <CardHeader>
        <CardTitle ref={heading} tabIndex={-1}>
          Yeni teklif
        </CardTitle>
      </CardHeader>
      <CardContent>
        {branches.loading && <p role="status">Branşlar yükleniyor…</p>}
        {branches.error && (
          <p role="alert">
            Branşlar okunamadı.{' '}
            <Button type="button" variant="outline" onClick={branches.reload}>
              Yeniden dene
            </Button>
          </p>
        )}
        {workId && !savedId && !risk.unresolved && (
          <p role="status">Takip kaydedildi. Teklif tutarını aynı formdan kaydedebilirsiniz.</p>
        )}
        <OfferAmountForm
          customerId={customer.id}
          registrationCompany={registrationInsurer(route.state, customer.id, 'offer')}
          enabled={!savedId}
          canOperate={() => true}
          resolveCase={resolveCase}
          onRisk={setRisk}
          onSaved={setSavedId}
          branchField={
            <div className="customer-offer-branch">
              <label htmlFor={id + '-branch'}>Branş</label>
              <select
                id={id + '-branch'}
                value={branchId}
                required
                disabled={!!workId}
                onChange={(event) => {
                  setBranchChoice(event.target.value);
                  setSimilar(false);
                  setConfirmed(false);
                }}
              >
                {choices.length !== 1 && <option value="">Branş seçin</option>}
                {choices.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </div>
          }
          setup={
            <div className="customer-offer-setup">
              <FollowupTimeChoices
                id={id + '-due'}
                label="Ne zaman arayacaksınız?"
                fieldLabel="Takip zamanı (İstanbul)"
                value={due}
                required
                disabled={!!workId}
                onChange={setDue}
              />
              {similar && (
                <label className="company-primary-choice customer-form-wide">
                  <input
                    type="checkbox"
                    required
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  Bu branşta açık bir teklif çalışması var. Ayrı bir teklif kaydet.
                </label>
              )}
            </div>
          }
        />
        <div className="customer-form-actions">
          {savedId && (
            <Button asChild variant="outline">
              <Link
                to={'/sales-cases/' + encodeURIComponent(savedId)}
                state={{ salesOriginCustomerId: customer.id }}
              >
                Teklifi aç
              </Link>
            </Button>
          )}
          <Button asChild variant="ghost">
            <Link to={customerUrl + '?section=sales'} state={route.state}>
              Teklif listesine dön
            </Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
