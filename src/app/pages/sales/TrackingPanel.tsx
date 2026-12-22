import { useState, useRef, useId, useEffect, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { CalendarClock, Plus } from 'lucide-react';
import { useCan } from '../../access';
import { Button } from '../../components/ui/button';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import { useCustomerResource } from '../customers/customer-resource';
import { CustomerNumberGuard } from '../customers/CustomerNumberGuard';
import { SharedDateEditor } from '../renewals/SharedDateEditor';
import { useRenewalResume } from '../renewals/use-renewal-resume';
import { istanbulDay, shiftDeadlineDay } from '../renewals/renewal-deadline';
import { storedPolicyDate } from '../policies/policy-display';
import { canonicalOccurrence } from '../today-work/interaction-model';
import { verifySalesCommand, SalesWriteError, type SalesAttempt } from './sales-write';
import type { TrackingPage, TrackingItem } from '../../../shared/sales';
import { vehicleLabel, type VehiclePage, type CustomerVehicle } from '../../../shared/vehicles';

type Customer = { id: string; displayName: string };
type Props = {
  customer?: Customer;
  portfolio?: boolean;
  filters?: string;
  back?: { renewalList: string; listPositionKey?: string };
};
type Option = { id: string; name: string; supportsVehicleDetails?: boolean; status?: string };
export function TrackingPanel(props: Props) {
  const read = useCan('quote.read'),
    manage = useCan('quote.manage'),
    task = useCan('task.read'),
    create = useCan('task.create'),
    change = useCan('task.update');
  if (!read) return null;
  return (
    <TrackingList
      key={props.customer?.id ?? String(props.portfolio) + props.filters}
      {...props}
      canCreate={manage && task && create}
      canEdit={manage && task && change}
    />
  );
}

function TrackingList({
  customer,
  portfolio,
  filters,
  back,
  canCreate,
  canEdit,
}: Props & { canCreate: boolean; canEdit: boolean }) {
  const canIssue = useCan('policy.create');
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(!!customer && canCreate && params.get('tracking') === 'new');
  const [editing, setEditing] = useState<TrackingItem>();
  const [legacy, setLegacy] = useState<TrackingItem>();
  const [success, setSuccess] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const q = new URLSearchParams(filters);
  q.set('tracking', customer ? 'customer' : portfolio ? 'external' : 'due');
  if (customer) q.set('customerId', customer.id);
  const after = cursors.at(-1);
  if (after) q.set('cursor', after);
  const list = useCustomerResource<TrackingPage>('/api/sales-cases?' + q.toString());
  useRenewalResume(!editing && !open && !legacy && !list.loading, list.revalidate);
  const items = Array.isArray(list.data?.items)
    ? list.data.items.filter((r) => r.external === 1 || r.external === 0)
    : [];
  const today = istanbulDay();
  function close() {
    setOpen(false);
    setLegacy(undefined);
    if (customer && params.has('tracking')) {
      const next = new URLSearchParams(params);
      next.delete('tracking');
      setParams(next, { replace: true });
    }
  }
  if (editing)
    return (
      <SharedDateEditor
        entry={editing}
        close={() => {
          setEditing(undefined);
          list.reload();
        }}
        saved={(first) => {
          setEditing(undefined);
          setCursors([]);
          setSuccess(
            first > today
              ? 'Tarih kaydedildi. ' +
                  storedPolicyDate(first) +
                  ' itibarıyla Yenilemeler’de görünecek.'
              : 'Tarih kaydedildi.',
          );
          list.reload();
        }}
      />
    );
  if (!customer && !items.length && !list.error && !after) return null;
  if (customer && !canCreate && !items.length && !list.error && !after) return null;
  return (
    <section className="tracking-panel" aria-label="Vade takipleri">
      {!open && !legacy && (
        <div className="tracking-title">
          <h2>
            <CalendarClock size={18} aria-hidden="true" />
            {customer
              ? 'Vade takipleri'
              : portfolio
                ? 'Diğer vade takipleri'
                : 'Yeniden aranacak müşteriler'}
          </h2>
          {customer && canCreate && (
            <Button
              variant="outline"
              onClick={() => {
                setSuccess('');
                setOpen(true);
              }}
            >
              <Plus size={16} aria-hidden="true" />
              Vade takibi ekle
            </Button>
          )}
        </div>
      )}
      {(legacy || (customer && open)) && (
        <TrackingForm
          legacy={legacy}
          customer={
            legacy ? { id: legacy.customerId, displayName: legacy.customerName } : customer!
          }
          windowDays={15}
          close={close}
          saved={(day) => {
            close();
            setSuccess(
              'Takip kaydedildi. ' +
                storedPolicyDate(day) +
                ' itibarıyla Yenilemeler’de görünecek.',
            );
            setCursors([]);
            list.reload();
          }}
        />
      )}
      {success && <p role="status">{success}</p>}
      {list.error ? (
        <p role="alert">
          Takipler yüklenemedi.{' '}
          <Button
            variant="outline"
            onClick={() => {
              setCursors([]);
              list.reload();
            }}
          >
            Yeniden dene
          </Button>
        </p>
      ) : list.loading ? (
        <p role="status">Takipler yükleniyor…</p>
      ) : customer && !open && !legacy && !items.length && !after ? (
        <p>Branş ve tarih ile vade ekleyebilirsiniz.</p>
      ) : null}
      {!open &&
        !legacy &&
        items.map((r) => {
          const day = r.cycleDate;
          return (
            <div key={r.id} className="tracking-row">
              <div>
                {!customer && (
                  <Link to={'/customers/' + encodeURIComponent(r.customerId)} state={back}>
                    {r.customerName}
                  </Link>
                )}
                <strong>
                  {[r.branchName, r.plate, r.trackingLabel].filter(Boolean).join(' · ')}
                </strong>
                <small>
                  {[
                    {
                      EXTERNAL: 'Vade takibi',
                      RENEWAL: 'Bizden yenilemedi',
                      LEGACY: 'Eski kayıt · Vadesini doğrulayın',
                      REVIEW: 'Kapalı poliçe · Kontrol edin',
                      CASE: 'Vade takibi',
                    }[r.origin],
                    r.insurerName,
                    r.policyNumber,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </div>
              <div>
                {day ? (
                  <>
                    <small>
                      {r.dateBasis === 'KNOWN_END_DATE'
                        ? 'Vade'
                        : r.manualDay
                          ? 'Takip tarihi'
                          : 'Tahmini vade'}
                    </small>
                    <time dateTime={day} className={day < today ? 'tracking-overdue' : ''}>
                      {storedPolicyDate(day)}
                      {day < today ? ' · Geçti' : day === today ? ' · Bugün' : ''}
                    </time>
                  </>
                ) : (
                  <small>
                    {r.origin === 'REVIEW' ? 'Vade bilinmiyor' : 'Tarih eksik · Kontrol edin'}
                  </small>
                )}
                {canEdit && r.canCorrectDate === 1 && r.caseVersion ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setSuccess('');
                      setEditing(r);
                    }}
                  >
                    {day ? 'Tarihi düzelt' : 'Tarih ekle'}
                  </Button>
                ) : null}
              </div>
              {r.origin === 'LEGACY' && canCreate ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    setSuccess('');
                    setLegacy(r);
                  }}
                >
                  {day ? 'Vadeyi doğrula' : 'Tarih ekle'}
                </Button>
              ) : r.origin === 'LEGACY' || r.origin === 'REVIEW' ? (
                <Button variant="outline" asChild>
                  <Link to={'/renewals/' + encodeURIComponent(r.id)} state={back}>
                    Kaydı incele
                  </Link>
                </Button>
              ) : canEdit && r.canResolve === 1 && (customer || back) ? (
                <div className="tracking-actions">
                  {canIssue && (
                    <Button asChild>
                      <Link
                        to={'/sales-cases/' + encodeURIComponent(r.id)}
                        state={{
                          ...back,
                          inbox: true,
                          trackingCustomer: customer?.id,
                          salesReturnSection: 'policy',
                        }}
                      >
                        Poliçe ekle
                      </Link>
                    </Button>
                  )}
                  {canCreate && (
                    <Button asChild variant="outline">
                      <Link
                        to={'/sales-cases/' + encodeURIComponent(r.id)}
                        state={{
                          ...back,
                          inbox: true,
                          trackingCustomer: customer?.id,
                          salesReturnSection: 'operations',
                        }}
                      >
                        Yenilenmedi
                      </Link>
                    </Button>
                  )}
                  {!canIssue && !canCreate && (
                    <Link
                      to={'/sales-cases/' + encodeURIComponent(r.id)}
                      state={{ ...back, trackingCustomer: customer?.id }}
                    >
                      Vade bilgileri
                    </Link>
                  )}
                </div>
              ) : (
                <Button variant="outline" asChild>
                  <Link
                    to={'/sales-cases/' + encodeURIComponent(r.id)}
                    state={{
                      ...back,
                      salesReturnSection: 'followup',
                      trackingCustomer: customer?.id,
                    }}
                  >
                    Vade bilgileri
                  </Link>
                </Button>
              )}
            </div>
          );
        })}
      {!open && !legacy && (after || list.data?.nextCursor) && (
        <div className="customer-form-actions">
          {after && (
            <Button variant="outline" onClick={() => setCursors((c) => c.slice(0, -1))}>
              Önceki takipler
            </Button>
          )}
          {list.data?.nextCursor && (
            <Button
              variant="outline"
              onClick={() => setCursors((c) => [...c, list.data!.nextCursor!])}
            >
              Sonraki takipler
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

export function TrackingForm({
  customer,
  windowDays,
  saved,
  close,
  legacy,
}: {
  legacy?: TrackingItem;
  customer: Customer;
  windowDays: number;
  saved: (date: string) => void;
  close: () => void;
}) {
  const editor = useId(),
    heading = useRef<HTMLHeadingElement>(null),
    lock = useRef(false);
  useEffect(() => {
    heading.current?.focus();
    heading.current?.scrollIntoView({ block: 'center' });
  }, []);
  const [branch, setBranch] = useState(legacy?.branchId ?? ''),
    [date, setDate] = useState(legacy?.cycleDate ?? ''),
    [manual, setManual] = useState(false);
  const [vehicle, setVehicle] = useState(legacy?.vehicleId ?? ''),
    [label, setLabel] = useState(''),
    [insurer, setInsurer] = useState('');
  const [busy, setBusy] = useState(false),
    [pending, setPending] = useState<SalesAttempt | null>(null),
    [error, setError] = useState('');
  const branches = useCustomerResource<Option[]>('/api/catalogs/branches');
  const insurers = useCustomerResource<Option[]>('/api/catalogs/insurers');
  const motor =
    Array.isArray(branches.data) &&
    branches.data.find((o) => o.id === branch)?.supportsVehicleDetails;
  const [vehicles, setVehicles] = useState<CustomerVehicle[]>([]),
    [cursor, setCursor] = useState('');
  const page = useCustomerResource<VehiclePage>(
    motor
      ? '/api/customers/' +
          encodeURIComponent(customer.id) +
          '/vehicles' +
          (cursor ? '?after=' + encodeURIComponent(cursor) : '')
      : null,
  );
  useEffect(() => {
    if (page.data?.items)
      setVehicles((prev) => [
        ...new Map([...prev, ...page.data!.items].map((v) => [v.id, v])).values(),
      ]);
  }, [page.data]);
  const today = istanbulDay();
  const start = date ? (manual ? date : shiftDeadlineDay(date, -windowDays)) : '';
  const target = start && start > today ? start : today;
  const locked = busy || !!pending;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (lock.current) return;
    const dueAt = canonicalOccurrence(target + 'T09:00');
    if (!start || !branch || !dueAt) {
      setError('Branş ve geçerli bir tarih seçin.');
      return;
    }
    lock.current = true;
    setBusy(true);
    setError('');
    let attempt = pending ?? {
      key: crypto.randomUUID(),
      url: '/api/customers/' + encodeURIComponent(customer.id) + '/sales-cases',
      body: JSON.stringify({
        context: 'NEW_BUSINESS',
        branchId: branch,
        cycleDate: date,
        dateBasis: manual ? 'MANUAL' : 'KNOWN_END_DATE',
        followup: { dueAt },
        tracking: {
          ...(legacy ? { renewalId: legacy.id } : {}),
          ...((motor || legacy) && vehicle ? { vehicleId: vehicle } : {}),
          ...(insurer ? { insurerId: insurer } : {}),
          ...(label.trim() ? { label: label.trim() } : {}),
        },
      }),
    };
    try {
      await verifySalesCommand(attempt, (accepted) => {
        attempt = accepted;
        setPending(accepted);
      });
      setPending(null);
      saved(target);
    } catch (cause) {
      if (
        !attempt.result &&
        cause instanceof SalesWriteError &&
        (cause.definitive || [403, 404].includes(cause.status))
      ) {
        setPending(null);
        setError(cause.message);
      } else {
        setPending(attempt);
        setError('Kayıt sonucu doğrulanamadı. Aynı kaydı güvenle tekrar kontrol edin.');
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <CustomerNumberGuard
        dirty={!!(branch || date || label || insurer)}
        unresolved={locked}
        label="Vade takibi"
      />
      <RecordEditorLayout
        id={editor}
        title={legacy ? (legacy.cycleDate ? 'Vadeyi doğrula' : 'Tarih ekle') : 'Vade takibi ekle'}
        titleRef={heading}
        back="Vazgeç"
        onBack={close}
        locked={locked}
        context={<p>{customer.displayName}</p>}
      >
        <form className="customer-edit-form tracking-form" onSubmit={submit}>
          {legacy ? (
            <p>
              {[legacy.branchName, legacy.policyNumber, legacy.plate].filter(Boolean).join(' · ')}.
              {legacy.cycleDate
                ? 'Eski bitiş tarihine bir yıl eklendi. Güncel vadeyi kontrol edin.'
                : 'Eski poliçe iptal edildi. Yeni vadeyi biliyorsanız girin veya arama tarihi belirleyin. İptal kaydı değişmez.'}
            </p>
          ) : (
            <p>Prim veya poliçe numarası gerekmez.</p>
          )}
          <fieldset disabled={locked}>
            <legend className="sr-only">Vade bilgileri</legend>
            <div className="customer-form-grid">
              <label>
                Branş
                <select
                  disabled={!!legacy}
                  required
                  value={branch}
                  onChange={(e) => {
                    setBranch(e.target.value);
                    setVehicle('');
                  }}
                >
                  <option value="">Branş seçin</option>
                  {Array.isArray(branches.data) &&
                    branches.data
                      .filter((b) => b.status !== 'INACTIVE')
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                </select>
              </label>
              <label>
                {manual ? 'Aranacak tarih' : 'Poliçenin bitiş tarihi'}
                <input
                  type="date"
                  required
                  value={date}
                  min="1900-01-01"
                  max="9999-12-31"
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
            </div>
            {branches.error && (
              <Button type="button" onClick={branches.reload}>
                Branşları yeniden yükle
              </Button>
            )}
            <label className="tracking-toggle">
              <input
                type="checkbox"
                checked={manual}
                onChange={(e) => setManual(e.target.checked)}
              />
              Vade belli değil, arama tarihi belirle
            </label>
            {start && (
              <p className="tracking-info" role="status">
                {target === today ? 'Bugün' : storedPolicyDate(target) + ' tarihinde'}{' '}
                Yenilemeler’de görünür.
              </p>
            )}
            {motor && !legacy && (
              <>
                <label>
                  Araç (varsa)
                  <select value={vehicle} onChange={(e) => setVehicle(e.target.value)}>
                    <option value="">Kayıtlı araç seçin</option>
                    {vehicles
                      .filter((v) => v.status === 'ACTIVE')
                      .map((v) => (
                        <option key={v.id} value={v.id}>
                          {vehicleLabel(v.details)}
                        </option>
                      ))}
                  </select>
                </label>
                {page.data?.nextCursor && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setCursor(page.data!.nextCursor!)}
                  >
                    Diğer araçları göster
                  </Button>
                )}
                {page.error && (
                  <Button type="button" onClick={page.reload}>
                    Araçları yeniden yükle
                  </Button>
                )}
              </>
            )}
            <label>
              {motor && !vehicle
                ? 'Plaka veya kısa not (isteğe bağlı)'
                : 'Ayırt edici not (isteğe bağlı)'}
              <input
                value={label}
                maxLength={100}
                placeholder={motor ? 'Örn. 34 ABC 123' : 'Örn. Yazlık ev'}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            <details>
              <summary>Mevcut sigorta şirketi (isteğe bağlı)</summary>
              <label>
                Sigorta şirketi
                <select value={insurer} onChange={(e) => setInsurer(e.target.value)}>
                  <option value="">Bilinmiyor</option>
                  {Array.isArray(insurers.data) &&
                    insurers.data.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                </select>
              </label>
            </details>
          </fieldset>
          {error && <p role="alert">{error}</p>}
          <Button type="submit" disabled={busy}>
            {busy ? 'Kontrol ediliyor…' : pending ? 'Kaydı doğrula' : 'Takibi kaydet'}
          </Button>
        </form>
      </RecordEditorLayout>
    </>
  );
}
