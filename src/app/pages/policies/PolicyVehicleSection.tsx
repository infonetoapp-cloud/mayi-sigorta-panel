import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { PolicyDetailDto } from '../../../shared/types';
import type { CustomerVehicle, VehiclePage } from '../../../shared/vehicles';
import { vehicleIssueLabels } from '../../../shared/vehicle-review';
import { useCan } from '../../access';
import { storedPolicyDate } from './policy-display';
import { vehicleLabel } from '../../../shared/vehicles';
import { Button } from '../../components/ui/button';
import { CustomerNumberGuard } from '../customers/CustomerNumberGuard';
import { VehicleSummary } from '../customers/VehicleFields';
import { useCustomerResource } from '../customers/customer-resource';
import { readPolicyDetail } from './policy-read-schemas';
import { useVehicleWrite } from '../customers/use-vehicle-write';
export function PolicyVehicleSection({
  policy,
  onUpdated,
  visible,
  review = false,
}: {
  review?: boolean;
  policy: PolicyDetailDto;
  onUpdated: (value: PolicyDetailDto) => void;
  visible: boolean;
}) {
  const updateAllowed = useCan('policy.update');
  const healthWrite = useCan('sensitive.health.write');
  const customerRead = useCan('customer.read');
  const supportsVehicles = policy.branch?.supportsVehicleDetails === true;
  const canEdit =
    supportsVehicles &&
    !policy.archivedAt &&
    policy.status === 'ACTIVE' &&
    updateAllowed &&
    customerRead &&
    (policy.branch.dataClassification !== 'HEALTH' || healthWrite);
  const [editing, setEditing] = useState(review && !!policy.vehicleIssue && canEdit),
    [selected, setSelected] = useState(''),
    [remove, setRemove] = useState(false),
    [after, setAfter] = useState(''),
    [rows, setRows] = useState<CustomerVehicle[]>([]);
  const select = useRef<HTMLSelectElement | null>(null);
  useEffect(() => {
    if (editing && !review) select.current?.focus();
  }, [editing, review]);
  const page = useCustomerResource<VehiclePage>(
    editing && canEdit
      ? `/api/customers/${encodeURIComponent(policy.customerId)}/vehicles` +
          (after ? '?after=' + encodeURIComponent(after) : '')
      : null,
  );
  useEffect(() => {
    if (Array.isArray(page.data?.items))
      setRows((old) =>
        after
          ? [...new Map([...old, ...page.data!.items].map((row) => [row.id, row])).values()]
          : [...page.data!.items],
      );
  }, [page.data, after]);
  const write = useVehicleWrite(async (signal) => {
    const fresh = await readPolicyDetail(policy.id, signal);
    onUpdated(fresh);
    setEditing(false);
    setRows([]);
    setSelected('');
    setRemove(false);
    setAfter('');
  });
  const active = rows.filter(
    (row) => row.status === 'ACTIVE' && row.customerId === policy.customerId,
  );
  const chosen = active.find((row) => row.id === selected);
  const [replacement, setReplacement] = useState('');
  const needsConfirmation = !!(policy.vehicle && chosen && chosen.id !== policy.vehicle.vehicleId);
  const unconfirmed = needsConfirmation && replacement !== chosen?.id;
  function reloadVehicles() {
    setReplacement('');
    setRows([]);
    setSelected('');
    setRemove(false);
    if (after) setAfter('');
    else page.reload();
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      write.locked ||
      unconfirmed ||
      !canEdit ||
      page.loading ||
      page.error ||
      (!chosen && !(remove && policy.vehicle))
    )
      return;
    const vehicle = remove ? null : chosen;
    write.send(`/api/policies/${encodeURIComponent(policy.id)}/vehicle`, 'PUT', {
      expectedVersion: policy.version,
      vehicleId: vehicle?.id ?? null,
      vehicleVersion: vehicle?.version ?? null,
    });
  }
  if (!supportsVehicles && !policy.vehicle && !editing && !write.unresolved)
    return review ? <p>Bu branşta araç bağlantısı kullanılamıyor.</p> : null;
  return (
    <>
      <CustomerNumberGuard
        label="Poliçe araç bağlantısı"
        dirty={editing && Boolean(selected || remove)}
        unresolved={write.unresolved}
      />
      <section
        hidden={!visible}
        className="customer-insurer-numbers policy-vehicle-review"
        aria-label="Poliçenin aracı"
      >
        <div className="customer-number-heading">
          <h2>{review ? 'Araç kontrolü' : 'Poliçenin aracı'}</h2>
          {!editing && canEdit && (
            <Button
              variant="outline"
              onClick={() => {
                setSelected(policy.vehicle?.vehicleId ?? '');
                setReplacement('');
                setAfter('');
                setRows([]);
                setRemove(false);
                setEditing(true);
              }}
            >
              Araç seç / değiştir
            </Button>
          )}
        </div>
        {review && (
          <p>
            {policy.insurer.name} · {storedPolicyDate(policy.startDate)} –{' '}
            {storedPolicyDate(policy.endDate)}
          </p>
        )}
        {policy.vehicleIssue && (
          <div className="vehicle-review-help">
            <strong>{vehicleIssueLabels[policy.vehicleIssue]}</strong>
            <p>
              {!canEdit
                ? 'Bağlantıyı düzeltmek için yetkili bir çalışana başvurun.'
                : policy.vehicle
                  ? 'Eski bilgi o dönemde doğruysa olduğu gibi bırakın. Yalnız poliçedeki araçla eşleşen kaydı seçin.'
                  : 'Poliçedeki plakayı müşteri kartındaki araçlarla karşılaştırın.'}
            </p>
          </div>
        )}
        {review && !policy.vehicleIssue && !editing && supportsVehicles && policy.vehicle && (
          <p role="status">Araç bağlantısı güncel. Bu işlem yenileme sonucunu değiştirmez.</p>
        )}
        {policy.vehicle && !(review && editing && chosen) && (
          <>
            <h3>Poliçeye kayıtlı araç</h3>
            <VehicleSummary details={policy.vehicle.details} compact={review} />
          </>
        )}
        {!policy.vehicle && !policy.vehicleIssue && <p>Bu poliçeye araç bağlanmadı.</p>}
        {editing && !canEdit && !write.unresolved && (
          <Button variant="outline" onClick={() => setEditing(false)}>
            Vazgeç
          </Button>
        )}
        {editing && canEdit && (
          <form
            onSubmit={submit}
            action={`/api/policies/${encodeURIComponent(policy.id)}/vehicle`}
            method="post"
            aria-label="Poliçe aracı seçimi"
          >
            <fieldset disabled={write.locked || !!policy.archivedAt}>
              <legend>Müşteri kartındaki araçlar</legend>
              <label>
                Aracı seçin
                <select
                  ref={select}
                  name="vehicleId"
                  value={selected}
                  disabled={remove}
                  onChange={(event) => {
                    setSelected(event.target.value);
                    setReplacement('');
                  }}
                >
                  <option value="">Araç seçin</option>
                  {policy.vehicle &&
                    !rows.some(
                      (row) => row.id === policy.vehicle!.vehicleId && row.status === 'ACTIVE',
                    ) && (
                      <option value={policy.vehicle.vehicleId} disabled>
                        {vehicleLabel(policy.vehicle.details)} · Mevcut tarihsel araç
                      </option>
                    )}
                  {active.map((row) => (
                    <option key={row.id} value={row.id}>
                      {[
                        vehicleLabel(row.details),
                        row.details.plate && row.details.brand,
                        row.details.plate && row.details.model,
                        row.details.plate && row.details.modelYear,
                        row.id === policy.vehicle?.vehicleId ? 'Aynı araç kaydı' : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </option>
                  ))}
                </select>
              </label>
              {chosen && (
                <>
                  <h3>Seçilen araç</h3>
                  <VehicleSummary
                    details={chosen.details}
                    compact
                    previous={policy.vehicle?.details}
                  />
                  {needsConfirmation && (
                    <label className="vehicle-replace-confirm">
                      <input
                        type="checkbox"
                        checked={!unconfirmed}
                        onChange={(e) => setReplacement(e.target.checked ? chosen.id : '')}
                      />{' '}
                      {vehicleLabel(policy.vehicle!.details)} yerine farklı bir araç seçtim.
                      Poliçeyi kontrol ettim.
                    </label>
                  )}
                  <p className="vehicle-review-help">
                    <strong>{vehicleLabel(chosen.details)}</strong> yalnızca {policy.policyNumber}{' '}
                    numaralı poliçeye kaydedilecek. Diğer poliçeler değişmeyecek.
                  </p>
                </>
              )}
              {!active.length && !page.loading && !page.data?.nextCursor && !page.error && (
                <p>Bu müşterinin seçilebilecek aktif aracı yok.</p>
              )}
              {page.loading && <p role="status">Araçlar yükleniyor…</p>}
              {page.error && <p role="alert">{page.error.message}</p>}
              {page.data?.nextCursor && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setAfter(page.data!.nextCursor!)}
                >
                  Diğer araçları göster
                </Button>
              )}
              <div className="vehicle-tools">
                <a
                  href={'/customers/' + encodeURIComponent(policy.customerId) + '?section=vehicles'}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Müşterinin araçlarını aç (yeni sekme)
                </a>
                <Button type="button" variant="ghost" onClick={reloadVehicles}>
                  Araç listesini yeniden yükle
                </Button>
              </div>
              {policy.vehicle && !review && (
                <label>
                  <input
                    type="checkbox"
                    checked={remove}
                    onChange={(e) => {
                      setRemove(e.target.checked);
                      setSelected('');
                    }}
                  />{' '}
                  Bu poliçenin araç bağlantısını kaldır
                </label>
              )}
              <div className="customer-form-actions">
                <Button
                  type="submit"
                  disabled={unconfirmed || (!chosen && !remove) || !!page.error || page.loading}
                >
                  {remove ? 'Bağlantıyı kaldır' : 'Poliçenin aracını kaydet'}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
                  Vazgeç
                </Button>
              </div>
            </fieldset>
          </form>
        )}
        {write.error && <p role="alert">{write.error}</p>}
        {write.message && <p role="status">{write.message}</p>}
        {write.busy && <p role="status">Araç bağlantısı kaydediliyor…</p>}
        {write.pending && (
          <Button variant="outline" disabled={write.busy} onClick={write.retry}>
            Aynı araç bağlantısını yeniden dene
          </Button>
        )}
        {(write.saved || write.blocked) && (
          <Button variant="outline" disabled={write.busy} onClick={write.refresh}>
            Poliçe bilgilerini yeniden yükle
          </Button>
        )}
      </section>
    </>
  );
}
