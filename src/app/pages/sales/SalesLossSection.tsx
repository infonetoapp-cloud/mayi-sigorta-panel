import { useOperationExit } from '../today-work/useOperationExit';
import { NextRenewalChoice, noContactNote } from '../renewals/NextRenewalChoice';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { z } from 'zod';
import {
  beforeCycleDate,
  salesLossCommandSchema,
  salesLossContextSchema,
  salesLossResultSchema,
  type SalesLossResult,
} from '../../../shared/sales-loss';
import { validBirthDate } from '../../../shared/customer-profile';
import {
  estimateNextRenewalDate,
  suggestRenewalReminder,
} from '../today-work/renewal-cycle-context';
import { shiftDeadlineDay } from '../renewals/renewal-deadline';
import type { ApiResponse } from '../../../shared/types';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { RecordEditorLayout } from '../../components/layout/RecordEditorLayout';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import {
  CustomerReadError,
  readCustomerResource,
  useCustomerResource,
} from '../customers/customer-resource';
import { canonicalOccurrence, interactionTime } from '../today-work/interaction-model';
type Risk = { dirty: boolean; unresolved: boolean };
type Attempt = { body: string; key: string; serverAccepted?: boolean; result?: SalesLossResult };
type LossContext = z.infer<typeof salesLossContextSchema>;
const outcomeSchema = z.strictObject({
  resultRevisionId: z.string(),
  reason: z.string(),
  reasonCode: z.string(),
  notes: z.string().nullable(),
  closedAt: z.string(),
  followupCaseId: z.string().nullable(),
  exceptionCode: z.string().nullable(),
});
export function SalesLossSection({
  directLoss,
  returnToList,
  returnLabel = 'Yenilemelere dön',
  caseId,
  recordName,
  tracking = false,
  result,
  canOperate,
  onRisk,
  onChanged,
}: {
  caseId: string;
  recordName?: string;
  tracking?: boolean;
  result: string;
  directLoss?: boolean;
  returnToList?: () => void;
  returnLabel?: string;
  canOperate: () => boolean;
  onRisk: (risk: Risk) => void;
  onChanged: (nextDate?: string | null) => void;
}) {
  const id = useId(),
    base = `/api/sales-cases/${encodeURIComponent(caseId)}`;
  const summary = useCustomerResource<unknown>(result === 'LOST' ? `${base}/loss-result` : null);
  const outcome = outcomeSchema.safeParse(summary.data);
  const [modified, setModified] = useState(false);
  const [editing, setEditing] = useState(false),
    [context, setContext] = useState<LossContext | null>(null),
    [reason, setReason] = useState(''),
    [notes, setNotes] = useState(''),
    [mode, setMode] = useState<'FOLLOW_UP' | 'NO_FOLLOW_UP'>('FOLLOW_UP'),
    [cycle, setCycle] = useState(''),
    [known, setKnown] = useState(false),
    [due, setDue] = useState(''),
    [exception, setException] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [conflict, setConflict] = useState(false),
    [denied, setDenied] = useState(false),
    [error, setError] = useState(''),
    [pending, setPending] = useState<Attempt | null>(null);
  const live = useRef(true),
    saving = useRef(false),
    errorRef = useRef<HTMLParagraphElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    heading = useRef<HTMLHeadingElement>(null);
  const locked = busy || !!pending;
  const estimate = context?.cycleDate ? estimateNextRenewalDate(context.cycleDate) : '';
  const deadline = cycle || (known ? '' : estimate);
  const compact =
    directLoss &&
    context?.canCreateFollowup &&
    context.lossReasons.some((r) => r.id === reason && r.code === 'OTHER');
  const latest = validBirthDate(deadline) ? shiftDeadlineDay(deadline, -1) : '';
  const dateError = 'Takip için vade gününden önce bir tarih seçin.';
  const exit = useOperationExit(directLoss ? 'loss' : undefined, modified, locked, closeEditor);
  function closeEditor() {
    if (locked) return;
    if (directLoss && returnToList) {
      returnToList();
      return;
    }
    setModified(false);
    setEditing(false);
    setError('');
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    onRisk({ dirty: editing && (!directLoss || modified), unresolved: locked });
  }, [editing, locked, onRisk, directLoss, modified]);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);
  useEffect(() => {
    if (editing) heading.current?.focus();
  }, [editing]);
  function failure(e: unknown) {
    if (e instanceof CustomerReadError && [401, 403, 404].includes(e.status)) setDenied(true);
    setError(e instanceof Error ? e.message : 'Kayıt doğrulanamadı.');
  }
  const directOpened = useRef(false);
  useEffect(() => {
    if (directLoss && result === 'OPEN' && !directOpened.current && !locked && canOperate()) {
      directOpened.current = true;
      void load();
    }
  });
  async function load() {
    if (locked || !canOperate()) return;
    setBusy(true);
    setError('');
    try {
      const c = salesLossContextSchema.parse(await readCustomerResource(`${base}/loss-context`));
      if (c.caseId !== caseId) throw Error('Çalışma bilgisi eşleşmedi.');
      if (live.current) {
        setContext(c);
        const neutral =
          directLoss && c.canCreateFollowup && c.lossReasons.find((r) => r.code === 'OTHER');
        if (neutral) setReason(neutral.id);
        if (!context && c.cycleDate && c.canCreateFollowup) {
          setDue(suggestRenewalReminder(estimateNextRenewalDate(c.cycleDate), c.renewalWindowDays));
        }
        setEditing(true);
        setConflict(false);
        setDenied(false);
        setConfirmed(false);
      }
    } catch (e) {
      if (live.current) failure(e);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  async function send(a: Attempt) {
    if (saving.current || denied) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      let accepted = a;
      if (!a.serverAccepted) {
        const csrf = await getCsrfToken();
        const response = await fetch(`${base}/close-lost`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-csrf-token': csrf,
            'idempotency-key': a.key,
          },
          body: a.body,
        });
        if (!live.current) return;
        if (response.ok) {
          accepted = { ...a, serverAccepted: true };
          setPending(accepted);
        }
        const data = (await response.json()) as ApiResponse<unknown>;
        if (!response.ok || !data.success) {
          if ([401, 403].includes(response.status)) {
            invalidateCsrfToken();
            setDenied(true);
            if (response.status === 401) document.dispatchEvent(new Event('mayi-session-ended'));
          }
          if ([400, 409, 413, 415].includes(response.status)) {
            if (!data.success && data.error.code !== 'IDEMPOTENCY_CONFLICT') {
              setPending(null);
              setConflict(true);
            }
          }
          if (!data.success && data.error.code === 'NEXT_CYCLE_ALREADY_COVERED') {
            throw Error(
              'Bu dönemi kapsayan bir poliçe var. Müşterinin poliçelerini kontrol edin. Yeni takip açılmadı.',
            );
          }
          throw Error(!data.success ? data.error.message : 'Kayıt doğrulanamadı.');
        }
        const r = salesLossResultSchema.parse(data.data),
          c = salesLossCommandSchema.parse(JSON.parse(a.body));
        // A success response is never POSTed again, even if its body is malformed.
        if (
          r.caseId !== caseId ||
          r.caseVersion !== c.expectedCaseVersion + 1 ||
          r.taskId !== c.expectedTaskId ||
          r.taskVersion !== c.expectedTaskVersion + 1 ||
          (c.nextCycle.mode === 'FOLLOW_UP'
            ? !r.followup ||
              r.followup.dueAt !== c.nextCycle.dueAt ||
              r.followup.cycleDate !== c.nextCycle.cycleDate ||
              r.followup.dateBasis !== c.nextCycle.dateBasis ||
              r.followup.caseId === caseId ||
              r.followup.taskId === r.taskId
            : r.followup !== null)
        )
          throw Error('Kayıt yanıtı gönderilen bilgilerle eşleşmedi. Yeniden kayıt gönderilmedi.');
        accepted = { ...accepted, result: r };
        setPending(accepted);
      }
      if (!accepted.result)
        throw Error(
          'Sunucu kaydı kabul etti ancak yanıt doğrulanamadı. Yeni kayıt göndermeden işlem kaydının kontrol edilmesi gerekiyor.',
        );
      const proof = salesLossResultSchema.parse(
        await readCustomerResource(
          `${base}/loss-operations/${encodeURIComponent(accepted.result.operationId)}`,
        ),
      );
      if (JSON.stringify(proof) !== JSON.stringify(accepted.result))
        throw Error('Kayıtlı sonuç eşleşmedi.');
      if (live.current) {
        setPending(null);
        setEditing(false);
        setNotes('');
        onRisk({ dirty: false, unresolved: false });
        onChanged(proof.followup?.cycleDate);
      }
    } catch (e) {
      if (live.current) failure(e);
    } finally {
      saving.current = false;
      if (live.current) setBusy(false);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (locked || conflict || denied || !context || !canOperate()) return;
    const when = canonicalOccurrence(compact ? suggestRenewalReminder(deadline, 15) : due);
    if (!confirmed && !compact) {
      setError('Kapanış özetini onaylayın.');
      return;
    }
    if (
      mode === 'FOLLOW_UP' &&
      (!context.canCreateFollowup || !when || when <= new Date().toISOString())
    ) {
      setError('Yeni takip için yetki ve gelecekte bir takip zamanı gerekiyor.');
      return;
    }
    if (mode === 'FOLLOW_UP') {
      if (known && !cycle) {
        setError('Müşterinin poliçe bitiş tarihini girin.');
        return;
      }
      if (deadline && context.cycleDate && deadline <= context.cycleDate) {
        setError('Sonraki dönem için mevcut vadeden daha ileri bir tarih seçin.');
        return;
      }
      if (when && !beforeCycleDate(when, deadline)) {
        setError(dateError);
        return;
      }
    }
    const parsed = salesLossCommandSchema.safeParse({
      expectedCaseVersion: context.caseVersion,
      expectedTaskId: context.taskId,
      expectedTaskVersion: context.taskVersion,
      lossReasonId: reason,
      notes: notes.trim() || null,
      nextCycle:
        mode === 'FOLLOW_UP'
          ? {
              mode,
              cycleDate: deadline || null,
              dateBasis: known ? 'KNOWN_END_DATE' : 'MANUAL',
              dueAt: when,
            }
          : { mode, exceptionCode: exception },
    });
    if (!parsed.success) {
      setError(
        'Nedeni ve takip bilgilerini kontrol edin. Takip açılmayacaksa istisna nedeni ve not zorunludur.',
      );
      return;
    }
    const a = { body: JSON.stringify(parsed.data), key: crypto.randomUUID() };
    setPending(a);
    void send(a);
  }
  function suggest() {
    if (!context || !validBirthDate(deadline)) {
      setError('Önce geçerli bir sonraki dönem tarihi girin.');
      return;
    }
    const suggested = suggestRenewalReminder(deadline, context.renewalWindowDays);
    if (!suggested) {
      setError('Takip için zaman kalmadı. Sonraki dönem tarihini kontrol edin.');
      return;
    }
    setModified(true);
    setDue(suggested);
    setConfirmed(false);
    setError('');
  }
  return (
    <Card className="sales-loss">
      <CardHeader>
        <CardTitle>{result === 'LOST' ? 'Poliçelendirilmedi' : 'Çalışma sonucu'}</CardTitle>
      </CardHeader>
      <CardContent>
        {result === 'LOST' ? (
          <>
            {summary.loading && <p role="status">Sonuç yükleniyor…</p>}
            {(summary.error || (!summary.loading && !outcome.success)) && (
              <p role="alert">
                Kapanış bilgisi okunamadı.{' '}
                <Button type="button" variant="outline" onClick={summary.reload}>
                  Tekrar kontrol et
                </Button>
              </p>
            )}
            {outcome.success && (
              <div className="sales-loss-result">
                <strong>{outcome.data.reason}</strong>
                {outcome.data.notes && <p>{outcome.data.notes}</p>}
                <p>Kapanış: {interactionTime(outcome.data.closedAt)}</p>
                {outcome.data.followupCaseId ? (
                  <Button asChild variant="outline">
                    <Link to={`/sales-cases/${encodeURIComponent(outcome.data.followupCaseId)}`}>
                      Sonraki dönem takibini aç
                    </Link>
                  </Button>
                ) : (
                  <p>Gerekçeli istisna: bu çalışma için yeni takip açılmadı.</p>
                )}
              </div>
            )}
          </>
        ) : result === 'OPEN' ? (
          <>
            {!editing && (
              <>
                <p>
                  {tracking
                    ? 'Müşteri başka yerden aldıysa gelecek yılın takibi hazır gelir. Bitiş tarihini biliyorsanız düzeltebilirsiniz.'
                    : 'Müşteri hâlâ karar veriyorsa takip zamanını güncelleyin. Kesin olarak yaptırmadıysa gerekçesiyle kapatın.'}
                </p>
                <Button
                  ref={trigger}
                  type="button"
                  variant="outline"
                  disabled={locked || !canOperate()}
                  aria-expanded={editing}
                  aria-controls={`${id}-form`}
                  onClick={() => void load()}
                >
                  {tracking ? 'Bu yıl bizden almadı' : 'Poliçelendirilmedi'}
                </Button>
              </>
            )}
            {editing && context && !denied && (
              <RecordEditorLayout
                id={`${id}-heading`}
                title={
                  directLoss
                    ? 'Yenilenmedi olarak kapat'
                    : tracking
                      ? 'Bu yıl bizden almadı'
                      : 'Teklif çalışmasını kapat'
                }
                titleRef={heading}
                back={
                  directLoss && returnToList
                    ? returnLabel
                    : tracking
                      ? 'Takibe dön'
                      : 'Teklif çalışmasına dön'
                }
                onBack={exit.requestExit}
                locked={locked}
                context={<p>{recordName ?? 'Teklif çalışması'}</p>}
              >
                {exit.prompt}
                <form
                  id={`${id}-form`}
                  aria-labelledby={`${id}-heading`}
                  className="customer-edit-form sales-case-form"
                  method="post"
                  action={`${base}/close-lost`}
                  onSubmit={submit}
                  onChangeCapture={() => setModified(true)}
                  onChange={() => {
                    setConfirmed(false);
                    setError('');
                  }}
                >
                  {compact ? (
                    <fieldset disabled={locked || conflict || denied}>
                      <NextRenewalChoice
                        estimate={estimate}
                        date={cycle}
                        previous={context.cycleDate}
                        onDate={(value) => {
                          setCycle(value);
                          setKnown(!!value);
                        }}
                        stopped={mode === 'NO_FOLLOW_UP'}
                        onStop={(stop) => {
                          setMode(stop ? 'NO_FOLLOW_UP' : 'FOLLOW_UP');
                          setException(stop ? 'NO_FURTHER_CONTACT' : '');
                          setNotes(stop ? noContactNote : '');
                        }}
                      />
                    </fieldset>
                  ) : (
                    <>
                      <fieldset disabled={locked || conflict || denied}>
                        <legend>Kapanış ve sonraki takip</legend>
                        <label htmlFor={`${id}-reason`}>Poliçelendirilmedi nedeni (zorunlu)</label>
                        <select
                          id={`${id}-reason`}
                          name="lossReasonId"
                          required
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                        >
                          <option value="">Neden seçin</option>
                          {context.lossReasons.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                        </select>
                        <label htmlFor={`${id}-notes`}>
                          Kısa not {mode === 'NO_FOLLOW_UP' ? '(zorunlu)' : '(isteğe bağlı)'}
                        </label>
                        <textarea
                          id={`${id}-notes`}
                          name="notes"
                          rows={3}
                          maxLength={500}
                          required={mode === 'NO_FOLLOW_UP'}
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                        />
                        <div className="sales-loss-choice">
                          <input
                            id={`${id}-yes`}
                            name="mode"
                            type="radio"
                            value="FOLLOW_UP"
                            checked={mode === 'FOLLOW_UP'}
                            onChange={() => setMode('FOLLOW_UP')}
                          />
                          <label htmlFor={`${id}-yes`}>
                            {tracking ? 'Gelecek yıl tekrar ara' : 'Sonraki dönem tekrar takip et'}
                          </label>
                        </div>
                        <div className="sales-loss-choice">
                          <input
                            id={`${id}-no`}
                            name="mode"
                            type="radio"
                            value="NO_FOLLOW_UP"
                            checked={mode === 'NO_FOLLOW_UP'}
                            onChange={() => setMode('NO_FOLLOW_UP')}
                          />
                          <label htmlFor={`${id}-no`}>Gerekçeli istisna: yeni takip açma</label>
                        </div>
                        {mode === 'FOLLOW_UP' ? (
                          <>
                            {!context.canCreateFollowup && (
                              <p role="note">
                                Yeni takip oluşturma yetkiniz yok veya branş aktif değil. Yetkili
                                çalışan bu işlemi tamamlayabilir.
                              </p>
                            )}
                            <label htmlFor={`${id}-cycle`}>
                              Sonraki dönem tarihi (biliniyorsa)
                            </label>
                            <input
                              id={`${id}-cycle`}
                              name="cycleDate"
                              type="date"
                              value={cycle}
                              required={known}
                              onChange={(e) => {
                                const value = e.target.value;
                                setCycle(value);
                                if (
                                  !due ||
                                  due ===
                                    suggestRenewalReminder(deadline, context.renewalWindowDays)
                                ) {
                                  setDue(
                                    suggestRenewalReminder(
                                      value || estimate,
                                      context.renewalWindowDays,
                                    ),
                                  );
                                }
                              }}
                            />
                            {!cycle && !known && estimate && (
                              <p>
                                Tahmini vade {estimate.split('-').reverse().join('.')}. Önceki
                                vadeyi esas aldık.
                              </p>
                            )}
                            <div className="sales-loss-choice">
                              <input
                                id={`${id}-known`}
                                name="knownEnd"
                                type="checkbox"
                                checked={known}
                                onChange={(e) => setKnown(e.target.checked)}
                              />
                              <label htmlFor={`${id}-known`}>
                                Bu tarih müşterinin bilinen poliçe bitişidir
                              </label>
                            </div>
                            <Button type="button" variant="outline" onClick={suggest}>
                              Tarihe göre takip öner
                            </Button>
                            <label htmlFor={`${id}-due`}>
                              Tekrar aranacak zaman · İstanbul (zorunlu)
                            </label>
                            <input
                              id={`${id}-due`}
                              name="dueAt"
                              type="datetime-local"
                              required
                              max={latest ? latest + 'T23:59' : undefined}
                              aria-invalid={error === dateError || undefined}
                              onInvalid={(e) => {
                                if (e.currentTarget.validity.rangeOverflow) setError(dateError);
                              }}
                              value={due}
                              onChange={(e) => setDue(e.target.value)}
                              aria-describedby={
                                error === dateError ? `${id}-help ${id}-error` : `${id}-help`
                              }
                            />
                            <p id={`${id}-help`}>
                              {latest && (
                                <>En geç {latest.split('-').reverse().join('.')} günü arayın. </>
                              )}
                              Yeni vade Yenilemeler’de görünür.
                            </p>
                          </>
                        ) : (
                          <>
                            <label htmlFor={`${id}-exception`}>
                              Yeni takip açmama nedeni (zorunlu)
                            </label>
                            <select
                              id={`${id}-exception`}
                              name="exceptionCode"
                              required
                              value={exception}
                              onChange={(e) => setException(e.target.value)}
                            >
                              <option value="">İstisna seçin</option>
                              <option value="NO_FURTHER_CONTACT">
                                Müşteri tekrar iletişim istemiyor
                              </option>
                              <option value="DUPLICATE">Mükerrer çalışma</option>
                              <option value="TECHNICAL_ERROR">Yanlış açılmış çalışma</option>
                            </select>
                            <p>
                              Bu seçim yalnız bu çalışmayı kapatır; diğer müşteri kayıtlarını
                              değiştirmez.
                            </p>
                          </>
                        )}
                      </fieldset>
                      <div className="sales-loss-summary">
                        <strong>Kapanış özeti</strong>
                        <p>
                          Mevcut çalışma ve takip işi kapanacak.{' '}
                          {mode === 'FOLLOW_UP'
                            ? `Yeni takip: ${canonicalOccurrence(due) ? interactionTime(canonicalOccurrence(due)!) : 'Henüz seçilmedi'}.`
                            : 'Yeni takip oluşturulmayacak; gerekçeniz kaydedilecek.'}
                        </p>
                        <div className="sales-loss-choice">
                          <input
                            id={`${id}-confirm`}
                            name="confirm"
                            type="checkbox"
                            required
                            checked={confirmed}
                            disabled={locked || conflict || denied}
                            onChange={(e) => {
                              e.stopPropagation();
                              setConfirmed(e.target.checked);
                            }}
                          />
                          <label htmlFor={`${id}-confirm`}>Özeti kontrol ettim, kaydet</label>
                        </div>
                      </div>
                    </>
                  )}
                  <div className="customer-form-actions record-editor-actions">
                    <Button type="submit" disabled={locked || conflict || denied}>
                      {compact
                        ? mode === 'NO_FOLLOW_UP'
                          ? 'Takip açmadan kapat'
                          : 'Yenilenmedi olarak kaydet'
                        : 'Sonucu ve takibi kaydet'}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={locked}
                      onClick={exit.requestExit}
                    >
                      Vazgeç
                    </Button>
                  </div>
                </form>
              </RecordEditorLayout>
            )}
          </>
        ) : null}
        {error && (
          <p
            id={`${id}-error`}
            ref={errorRef}
            tabIndex={-1}
            role="alert"
            className="customer-error"
          >
            {error}
          </p>
        )}
        {busy && <p role="status">Kayıt kontrol ediliyor…</p>}
        {conflict && !pending && (
          <Button type="button" variant="outline" disabled={busy} onClick={() => void load()}>
            Taslağı koru, güncel kaydı kontrol et
          </Button>
        )}
        {denied && (
          <p>
            İşlem erişimi doğrulanamadı. Taslağınız korunuyor; yetkili oturumla yeniden kontrol
            edin.
          </p>
        )}
        {pending && (
          <Button
            type="button"
            variant="outline"
            disabled={busy || denied}
            onClick={() => void send(pending)}
          >
            {pending.serverAccepted ? 'Kaydı kontrol et' : 'Tekrar dene'}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
