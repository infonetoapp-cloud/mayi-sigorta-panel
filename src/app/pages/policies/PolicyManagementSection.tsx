import { useEffect, useRef, useState } from 'react';
import type { CustomerAssignmentOptionDto, PolicyDetailDto } from '../../../shared/types';
import { useCustomerResource } from '../customers/customer-resource';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { PolicyReadNotice } from './policy-display';
import { usePolicyLifecycle } from './use-policy-lifecycle';
type Props = {
  policy: PolicyDetailDto;
  onUpdated: (fresh: PolicyDetailDto) => void;
};
type Action = ReturnType<typeof usePolicyLifecycle>;
function Notices({ action }: { action: Action }) {
  return (
    <>
      {action.error && <p role="alert">{action.error}</p>}
      {action.success && <p role="status">{action.success}</p>}
      {action.busy && <p role="status">İşlem sürüyor…</p>}
      {action.pending && (
        <Button variant="outline" disabled={action.busy || action.blocked} onClick={action.retry}>
          Aynı işlemi yeniden dene
        </Button>
      )}
      {action.needsRead && (
        <Button variant="outline" disabled={action.busy} onClick={action.refresh}>
          Kaydedilen poliçeyi yeniden oku
        </Button>
      )}
      {action.needsComparison && !action.needsRead && !action.blocked && (
        <Button variant="outline" disabled={action.busy} onClick={action.refresh}>
          Güncel poliçeyi karşılaştır
        </Button>
      )}
    </>
  );
}
function Assignment({ policy, onUpdated }: Props) {
  const initial = useCustomerResource<CustomerAssignmentOptionDto[]>(
      `/api/policies/${encodeURIComponent(policy.id)}/assignment-options`,
    ),
    action = usePolicyLifecycle(policy, onUpdated);
  const [selected, setSelected] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [validation, setValidation] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (action.opened) heading.current?.focus();
  }, [action.opened]);
  useEffect(() => {
    setConfirmed(false);
  }, [action.comparison]);
  const options = action.snapshot?.options ?? initial.data,
    hidden = action.blocked || !!initial.error;
  const label = options?.find(
    (option) => option.membershipId === action.current.assigneeMembershipId,
  )?.label;
  const valid = !!options?.some((option) => option.membershipId === selected);
  return (
    <Card aria-label="Poliçe sorumlusu">
      <CardHeader>
        <CardTitle>Poliçe sorumlusu</CardTitle>
      </CardHeader>
      <CardContent>
        <PolicyReadNotice
          loading={!action.snapshot && initial.loading}
          error={initial.error?.status === 403 ? undefined : initial.error}
          reload={initial.reload}
        />
        <Notices action={action} />
        {!hidden && options && (
          <>
            <p>
              {label
                ? `Mevcut sorumlu: ${label}`
                : 'Mevcut sorumlu etkin seçenekler arasında bulunmuyor. Tarihsel bağlantı korunuyor; başka kişi otomatik seçilmez.'}
            </p>
            {action.archived ? (
              <p>İşleme kapalı poliçenin sorumlusu değiştirilemez.</p>
            ) : (
              !action.opened && (
                <Button
                  disabled={action.locked}
                  onClick={() => {
                    if (action.open()) {
                      setSelected('');
                      setConfirmed(false);
                      setValidation('');
                    }
                  }}
                >
                  Sorumluyu değiştir
                </Button>
              )
            )}
            {action.opened && !action.archived && (
              <form
                className="policy-contract-form customer-edit-form"
                aria-label="Poliçe sorumlusu atama formu"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!valid || !confirmed) {
                    setValidation('Etkin bir sorumluyu açıkça seçip değişikliği onaylayın.');
                    return;
                  }
                  setValidation('');
                  action.submit({ assigneeMembershipId: selected });
                }}
              >
                <h3 ref={heading} tabIndex={-1}>
                  Sorumlu değişikliği onayı
                </h3>
                <fieldset disabled={action.locked}>
                  <label htmlFor="policy-assignee">Yeni poliçe sorumlusu</label>
                  <select
                    id="policy-assignee"
                    value={selected}
                    onChange={(event) => {
                      setSelected(event.target.value);
                      setConfirmed(false);
                    }}
                  >
                    <option value="">Açıkça sorumlu seçin</option>
                    {selected && !valid && (
                      <option value={selected} disabled>
                        Seçilen sorumlu artık etkin değil
                      </option>
                    )}
                    {options.map((option) => (
                      <option key={option.membershipId} value={option.membershipId}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <label className="company-primary-choice">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(event) => setConfirmed(event.target.checked)}
                    />
                    Sorumlu değişikliğini onaylıyorum
                  </label>
                </fieldset>
                {action.comparison && (
                  <aside className="company-contact-comparison" role="status">
                    <strong>
                      Karşılaştırılan poliçe sürümü: {action.comparison.policy.version}
                    </strong>
                    <p>
                      Güncel sorumlu:{' '}
                      {options.find(
                        (option) =>
                          option.membershipId === action.comparison!.policy.assigneeMembershipId,
                      )?.label ?? 'Etkin seçeneklerde bulunmuyor'}
                    </p>
                    <p>
                      Seçiminiz korundu. Etkin seçenekleri kontrol edip yeniden açıkça onaylayın.
                    </p>
                  </aside>
                )}
                {validation && <p role="alert">{validation}</p>}
                <div className="customer-form-actions">
                  <Button type="submit" disabled={action.locked}>
                    {action.comparison ? 'Karşılaştırdım, atamayı kaydet' : 'Atamayı kaydet'}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={action.busy || !!action.pending || action.needsRead}
                    onClick={action.cancel}
                  >
                    Vazgeç
                  </Button>
                </div>
              </form>
            )}
          </>
        )}
        {initial.error?.status === 403 && (
          <p role="status">Poliçe sorumlusunu değiştirmek için atama yetkiniz olmalı.</p>
        )}
      </CardContent>
    </Card>
  );
}
export function PolicyManagementSection(props: Props) {
  return (
    <div className="policy-management">
      <Assignment key={props.policy.id + ':assign'} {...props} />
    </div>
  );
}
