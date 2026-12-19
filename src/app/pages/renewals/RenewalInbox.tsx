import { TrialHint } from '../../components/TrialHint';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { BarChart3, Search } from 'lucide-react';
import { useCan } from '../../access';
import { PageHeader } from '../../components/layout/PageContainer';
import { useListReturn } from '../../components/layout/use-list-return';
import { Button } from '../../components/ui/button';
import { RENEWAL_ANALYSIS_PATH } from '../../../shared/renewal-analysis';
import type { TrackingItem } from '../../../shared/sales';
import { useCustomerResource } from '../customers/customer-resource';
import { storedPolicyDate } from '../policies/policy-display';
import { RenewalReturnNotice } from '../policies/PolicyNextSteps';
import { FollowupQueueButton } from '../today-work/FollowupQueueButton';
import { TrackingForm } from '../sales/TrackingPanel';
import { SharedDateEditor } from './SharedDateEditor';
import { RenewalContact } from './RenewalContact';
import { RenewalDeadlineStatus } from './RenewalDeadlineStatus';
import { renewalInboxSchema } from './renewal-browse-schemas';
import { deadlinePresentation, istanbulDay, isEarlyForRenewal } from './renewal-deadline';
import { useRenewalAccess } from './use-renewal-access';
import { useRenewalResume } from './use-renewal-resume';

export function RenewalInbox({ owner }: { owner: boolean }) {
  const [params, setParams] = useSearchParams();
  const q = params.get('q')?.trim() ?? '',
    after = params.get('after'),
    skipLate = params.has('today'),
    customerId = params.get('customerId');
  const [draft, setDraft] = useState(q);
  const [editing, setEditing] = useState<TrackingItem>();
  const [legacy, setLegacy] = useState<TrackingItem>();
  const [notice, setNotice] = useState('');
  const today = istanbulDay();
  const allowed = useRenewalAccess(),
    taskRead = useCan('task.read'),
    taskCreate = useCan('task.create'),
    issue = useCan('policy.create');
  const query = new URLSearchParams({ inbox: skipLate ? 'today' : '1', limit: '20' });
  if (q) query.set('q', q);
  if (after) query.set('cursor', after);
  if (customerId) query.set('customerId', customerId);
  const short = draft.trim().length === 1;
  const pending = draft.trim() !== q;
  const { data, loading, error, reload, revalidate } = useCustomerResource(
    short || pending ? null : '/api/renewals?' + query,
    renewalInboxSchema,
  );
  function navigate(search: string, cursor?: string, skip = false, replace = false) {
    const next = new URLSearchParams();
    if (search) next.set('q', search);
    if (cursor) next.set('after', cursor);
    if (skip) next.set('today', '1');
    if (customerId) next.set('customerId', customerId);
    setParams(next, { replace });
  }
  useEffect(() => {
    setDraft(q);
  }, [q]);
  useEffect(() => {
    if (!pending || short) return;
    const timer = setTimeout(() => navigate(draft.trim(), undefined, false, true), 300);
    return () => clearTimeout(timer);
  }, [draft, short, pending, params]);
  useEffect(() => {
    if (after && error?.status === 400 && !pending) navigate(q, undefined, skipLate, true);
  }, [after, error, pending]);
  useRenewalResume(!loading && !legacy && !editing, () => {
    if (after && today !== istanbulDay()) navigate(q, undefined, false, true);
    else revalidate();
  });
  const { page, tableRegion, listUrl, listPositionKey, rememberPosition } = useListReturn(
    !!data,
    undefined,
    undefined,
    undefined,
    true,
  );
  const state = { renewalList: listUrl, listPositionKey, inbox: true };
  const rows = [
    ...(data?.items ?? []).map((item) => ({
      id: item.id,
      date: item.policy.endDate,
      customer: item.customer,
      policy: item,
      track: undefined,
    })),
    ...(data?.previews ?? []).map((item) => ({
      id: item.policy.id,
      date: item.policy.endDate,
      customer: item.customer,
      policy: { ...item, preview: true as const },
      track: undefined,
    })),
    ...(data?.tracking ?? []).map((track) => ({
      id: track.id,
      date: track.cycleDate ?? '',
      customer: { id: track.customerId, displayName: track.customerName },
      track,
      policy: undefined,
    })),
  ].sort((a, b) => {
    const order = (a.date || '9999-12-31').localeCompare(b.date || '9999-12-31');
    if (order || !a.policy || !b.policy) return order;
    return a.policy.policy.id < b.policy.policy.id
      ? -1
      : a.policy.policy.id > b.policy.policy.id
        ? 1
        : 0;
  });
  const canJump =
    !q && !skipLate && !!data?.nextCursor && rows.every((row) => row.date && row.date < today);
  return (
    <div className="customer-modern renewal-browsing renewal-inbox" ref={page}>
      <PageHeader
        title="Yenilemeler"
        description={
          q
            ? 'Arama tüm tarihlerdeki açık kayıtları kapsar.'
            : skipLate
              ? 'Bugün ve önümüzdeki 15 gün'
              : 'Vadesi geçenler, bugün ve önümüzdeki 15 gün'
        }
        action={
          <div className="renewal-list-heading-actions" data-compact="true">
            <Button variant="outline" asChild>
              <Link to={RENEWAL_ANALYSIS_PATH} aria-label="Yenileme Analizi">
                <BarChart3 size={16} aria-hidden="true" /> Analiz
              </Link>
            </Button>
            <FollowupQueueButton owner={owner} onOpen={rememberPosition} />
          </div>
        }
      />
      <RenewalReturnNotice />
      {notice && <p role="status">{notice}</p>}
      {editing ? (
        <SharedDateEditor
          entry={editing}
          close={() => {
            setEditing(undefined);
            reload();
          }}
          saved={(first) => {
            setEditing(undefined);
            setNotice(
              first > today
                ? 'Tarih kaydedildi. ' + storedPolicyDate(first) + ' itibarıyla listede görünecek.'
                : 'Tarih kaydedildi.',
            );
            if (after) navigate(q, undefined, false, true);
            else reload();
          }}
        />
      ) : legacy ? (
        <TrackingForm
          customer={{ id: legacy.customerId, displayName: legacy.customerName }}
          legacy={legacy}
          windowDays={15}
          close={() => setLegacy(undefined)}
          saved={(day) => {
            setLegacy(undefined);
            setNotice(
              'Vade kaydedildi. ' + storedPolicyDate(day) + ' itibarıyla listede görünecek.',
            );
            if (after) navigate(q, undefined, false, true);
            else reload();
          }}
        />
      ) : (
        <>
          <form
            className="inbox-search"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              if (!short) navigate(draft.trim());
            }}
          >
            <input
              type="search"
              aria-label="Ad, telefon, plaka veya poliçe numarası"
              placeholder="Ad, telefon, plaka veya poliçe no"
              maxLength={80}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <Button type="submit" aria-label="Ara">
              <Search size={17} aria-hidden="true" />
              Ara
            </Button>
          </form>
          {(draft || q || skipLate || customerId || canJump) && (
            <div className="inbox-links">
              {(draft || q || skipLate || customerId) && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setDraft('');
                    setParams({});
                  }}
                >
                  Listeye dön
                </Button>
              )}
              {canJump && (
                <Button variant="outline" onClick={() => navigate('', undefined, true)}>
                  Bugüne geç
                </Button>
              )}
            </div>
          )}
          {short ? (
            <p role="status">En az iki karakter yazın.</p>
          ) : loading || pending ? (
            <p role="status">Yenilemeler yükleniyor…</p>
          ) : error ? (
            <div role="alert">
              {error.message}{' '}
              <Button variant="outline" onClick={reload}>
                Yeniden dene
              </Button>
            </div>
          ) : rows.length ? (
            <div
              className="inbox-list"
              ref={tableRegion}
              role="region"
              aria-label="Yenilemeler"
              tabIndex={0}
            >
              <table role="table">
                <caption className="sr-only">Yenileme kayıtları</caption>
                <thead role="rowgroup">
                  <tr role="row">
                    {['Müşteri', 'Branş ve poliçe', 'Tarih', 'İşlem'].map((h) => (
                      <th key={h} role="columnheader" scope="col">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {rows.map(({ policy, track, id, date, customer }) => {
                    const preview = policy && 'preview' in policy;
                    const key = policy ? 'policy:' + policy.policy.id : 'tracking:' + id;
                    const path = (preview ? '/policies/' : '/renewals/') + encodeURIComponent(id);
                    const sales = '/sales-cases/' + encodeURIComponent(id);
                    const early = policy && isEarlyForRenewal(policy.renewalAvailableOn, today);
                    const manual = !!track?.manualDay;
                    const badge = deadlinePresentation(date, today);
                    const label = manual
                      ? 'Hatırlatma'
                      : track?.dateBasis === 'MANUAL'
                        ? 'Tahmini vade'
                        : 'Vade';
                    const legacyRecord = track?.origin === 'LEGACY' || track?.origin === 'REVIEW';
                    const link = (text: string, to: string, primary = false, section?: string) => (
                      <Button variant={primary ? 'default' : 'outline'} asChild>
                        <Link
                          to={to}
                          state={{ ...state, salesReturnSection: section }}
                          data-list-return-target={key + ':' + text}
                          onClick={rememberPosition}
                        >
                          {text}
                        </Link>
                      </Button>
                    );
                    return (
                      <tr role="row" key={key}>
                        <th scope="row" role="rowheader">
                          <Link
                            className="customer-name"
                            to={'/customers/' + encodeURIComponent(customer.id)}
                            state={state}
                            data-list-return-target={key + ':customer'}
                            onClick={rememberPosition}
                          >
                            {customer.displayName}
                          </Link>
                          <TrialHint
                            name={customer.displayName}
                            number={policy ? policy.policy.number : track.policyNumber}
                          />
                          <RenewalContact customer={customer} />
                        </th>
                        <td role="cell">
                          <strong>
                            {policy ? (
                              <>
                                {policy.policy.branchName}
                                {policy.policy.vehicleLabel && (
                                  <>
                                    {' '}
                                    · <span>{policy.policy.vehicleLabel}</span>
                                  </>
                                )}
                              </>
                            ) : (
                              [track.branchName, track.plate, track.trackingLabel]
                                .filter(Boolean)
                                .join(' · ')
                            )}
                          </strong>
                          <small>
                            {policy
                              ? [policy.policy.number, policy.policy.insurerName].join(' · ')
                              : [track.policyNumber, track.insurerName].filter(Boolean).join(' · ')}
                          </small>
                          {policy?.policy.vehicleIssue && (
                            <Link
                              to={path}
                              state={state}
                              onClick={rememberPosition}
                              data-list-return-target={key + ':vehicle'}
                            >
                              Araç bağlantısını kontrol et
                            </Link>
                          )}
                        </td>
                        <td role="cell" className="inbox-date">
                          {date ? (
                            <>
                              <time dateTime={date}>
                                <span className={label === 'Vade' ? 'sr-only' : ''}>{label} </span>
                                {storedPolicyDate(date)}
                              </time>
                              <RenewalDeadlineStatus
                                {...badge}
                                text={manual && date === today ? 'Bugün' : badge.text}
                              />
                            </>
                          ) : (
                            <span>
                              {track?.origin === 'LEGACY'
                                ? 'İptal edildi · Tarih eksik'
                                : 'Tarih eksik'}
                            </span>
                          )}
                          {track?.caseVersion &&
                          track.canCorrectDate === 1 &&
                          !legacyRecord &&
                          allowed.editQuotes &&
                          taskRead &&
                          allowed.followup ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setNotice('');
                                setEditing(track);
                              }}
                            >
                              {date ? 'Tarihi düzelt' : 'Tarih ekle'}
                            </Button>
                          ) : null}
                        </td>
                        <td role="cell">
                          <div className="inbox-actions">
                            {preview ? (
                              <>
                                <small>
                                  {early
                                    ? 'Yenileme ' +
                                      storedPolicyDate(policy.renewalAvailableOn!) +
                                      ' tarihinde açılır.'
                                    : 'Yenileme henüz açılmadı.'}
                                </small>
                                {link('Poliçeyi gör', path)}
                              </>
                            ) : policy ? (
                              <>
                                {early && (
                                  <small>
                                    Yenileme {storedPolicyDate(policy.renewalAvailableOn!)}{' '}
                                    tarihinde açılır.
                                  </small>
                                )}
                                {!early &&
                                  allowed.renew &&
                                  link('Yenile', path + '?section=renew', true)}
                                {!early &&
                                  allowed.lost &&
                                  link('Yenilenmedi', path + '?section=lost')}
                                {(early || (!allowed.renew && !allowed.lost)) &&
                                  link('Poliçeyi gör', path)}
                              </>
                            ) : legacyRecord ? (
                              track.origin === 'LEGACY' &&
                              allowed.editQuotes &&
                              taskRead &&
                              taskCreate ? (
                                <Button variant="outline" onClick={() => setLegacy(track)}>
                                  {date ? 'Vadeyi doğrula' : 'Tarih ekle'}
                                </Button>
                              ) : (
                                link('Kaydı incele', path)
                              )
                            ) : track.canResolve === 0 ? (
                              <>
                                <small>
                                  Sonuç için yetkili çalışan veya acente sahibi gerekir.
                                </small>
                                {link(
                                  'Müşteriyi gör',
                                  '/customers/' + encodeURIComponent(customer.id),
                                )}
                              </>
                            ) : (
                              <>
                                {allowed.editQuotes &&
                                  taskRead &&
                                  issue &&
                                  link('Poliçe ekle', sales, true, 'policy')}
                                {allowed.editQuotes &&
                                  taskRead &&
                                  link('Yenilenmedi', sales, false, 'operations')}
                                {(!allowed.editQuotes || !taskRead) &&
                                  link('Kaydı incele', sales, false, 'followup')}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p role="status">
              {after
                ? 'Bu sayfada başka kayıt kalmadı.'
                : q
                  ? 'Bu aramayla eşleşen açık kayıt bulunamadı.'
                  : 'Bu tarih aralığında açık kayıt yok.'}
            </p>
          )}
          {!pending && !short && (after || data?.nextCursor) && (
            <nav aria-label="Yenileme listesi sayfaları" className="customer-list-pagination">
              {after && (
                <Button variant="outline" onClick={() => navigate(q, undefined, skipLate)}>
                  İlk sayfa
                </Button>
              )}
              {data?.nextCursor && (
                <Button variant="outline" onClick={() => navigate(q, data.nextCursor!, skipLate)}>
                  Sonraki yenilemeler
                </Button>
              )}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
