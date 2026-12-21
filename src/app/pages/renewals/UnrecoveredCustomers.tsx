import { ArrowRight, CalendarPlus, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router';
import type { z } from 'zod';
import {
  RENEWAL_ANALYSIS_API,
  recoveryFollowupResultSchema,
  unrecoveredCustomersSchema,
  type recoveryFollowupSchema,
} from '../../../shared/renewal-analysis';
import { useListReturn } from '../../components/layout/use-list-return';
import { Button } from '../../components/ui/button';
import { CustomerNumberGuard } from '../customers/CustomerNumberGuard';
import { readCustomerResource, useCustomerResource } from '../customers/customer-resource';
import { storedPolicyDate } from '../policies/policy-display';
import { SalesWriteError } from '../sales/sales-write';
import { canonicalOccurrence, interactionTime } from '../today-work/interaction-model';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { generalTaskCommandResultSchema } from '../../../shared/task-general';
import type { ApiResponse } from '../../../shared/types';
import { FollowupQueueButton } from '../today-work/FollowupQueueButton';

type Filters = z.infer<typeof recoveryFollowupSchema>['filters'];
type Row = z.infer<typeof unrecoveredCustomersSchema>['items'][number];
type PlanAttempt = {
  body: string;
  key: string;
  result?: z.infer<typeof recoveryFollowupResultSchema>;
};
const number = new Intl.NumberFormat('tr-TR');

function FollowupForm({
  row,
  filters,
  restore,
  onCancel,
  onSaved,
  onChanged,
}: {
  row: Row;
  filters: Filters;
  restore: boolean;
  onCancel: () => void;
  onSaved: () => void;
  onChanged: () => void;
}) {
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<PlanAttempt>();
  const saving = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  useEffect(
    () => (restore ? submitButton.current : field.current)?.focus({ preventScroll: true }),
    [restore],
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current) return;
    const dueAt = restore ? row.restoreDueAt : canonicalOccurrence(date);
    if (restore && (!dueAt || !row.restoreTaskId || !row.restoreTaskVersion)) {
      onChanged();
      return;
    }
    if (!pending && !restore && (!dueAt || Date.parse(dueAt) <= Date.now())) {
      setError('İleri bir tarih ve saat seçin.');
      field.current?.focus();
      return;
    }
    saving.current = true;
    setBusy(true);
    setError('');
    const attempt: PlanAttempt = pending ?? {
      body: JSON.stringify(
        restore
          ? {
              filters,
              customerId: row.id,
              taskId: row.restoreTaskId,
              expectedTaskVersion: row.restoreTaskVersion,
            }
          : { filters, customerId: row.id, branchId: row.branchId, dueAt },
      ),
      key: crypto.randomUUID(),
    };
    setPending(attempt);
    function restoredResult(value: unknown) {
      const task = generalTaskCommandResultSchema.parse(value);
      if (
        task.taskId !== row.restoreTaskId ||
        task.taskVersion !== (row.restoreTaskVersion ?? 0) + 1 ||
        task.status !== 'OPEN' ||
        task.dueAt !== dueAt
      )
        throw new Error('Geri alınan takip önceki kayıtla eşleşmedi.');
      return {
        operationId: task.operationId,
        taskId: task.taskId,
        customerId: row.id,
        dueAt: task.dueAt,
      };
    }
    try {
      let result = attempt.result;
      if (!result) {
        const csrf = await getCsrfToken();
        const response = await fetch(
          RENEWAL_ANALYSIS_API + (restore ? '/followups/restore' : '/followups'),
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-csrf-token': csrf,
              'idempotency-key': attempt.key,
            },
            body: attempt.body,
          },
        );
        const body = (await response.json()) as ApiResponse<unknown>;
        if (!response.ok || !body.success) {
          if (response.status === 401 || response.status === 403) invalidateCsrfToken();
          if (response.status === 401) document.dispatchEvent(new Event('mayi-session-ended'));
          const failure = body.success
            ? { code: 'UNKNOWN', message: 'Takip kaydı doğrulanamadı.' }
            : body.error;
          throw new SalesWriteError(response.status, failure.code, failure.message);
        }
        result = restore
          ? restoredResult(body.data)
          : recoveryFollowupResultSchema.parse(body.data);
        if (result.customerId !== row.id || result.dueAt !== dueAt)
          throw new Error('Takip yanıtı gönderilen bilgilerle eşleşmedi.');
        setPending({ ...attempt, result });
      }
      const operation = encodeURIComponent(result.operationId);
      const proof = restore
        ? restoredResult(
            await readCustomerResource(
              `/api/tasks/${encodeURIComponent(result.taskId)}/operations/${operation}`,
              undefined,
              generalTaskCommandResultSchema,
            ),
          )
        : await readCustomerResource(
            `${RENEWAL_ANALYSIS_API}/followups/${operation}`,
            undefined,
            recoveryFollowupResultSchema,
          );
      if (JSON.stringify(result) !== JSON.stringify(proof))
        throw new Error('Kayıtlı takip sonucu eşleşmedi.');
      setPending(undefined);
      onSaved();
    } catch (cause) {
      if (cause instanceof SalesWriteError && cause.code === 'CONFLICT') {
        setPending(undefined);
        onChanged();
        return;
      }
      if (cause instanceof SalesWriteError && (cause.definitive || cause.status === 403))
        setPending(undefined);
      setError(cause instanceof Error ? cause.message : 'Takip kaydı doğrulanamadı.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      className="renewal-analysis-filters recovery-followup-form"
      onSubmit={submit}
      aria-label={restore ? 'Takip iptalini geri al' : 'Geri kazanım takibi'}
    >
      <CustomerNumberGuard
        label="Geri kazanım takibi"
        dirty={!!date}
        unresolved={!!pending}
        protectSearch
      />
      {restore ? (
        <p>
          Takip <strong>{interactionTime(row.restoreDueAt)}</strong> için yeniden açılacak.
        </p>
      ) : (
        <label>
          Takip tarihi ve saati
          <input
            type="datetime-local"
            ref={field}
            value={date}
            onChange={(event) => setDate(event.target.value)}
            disabled={!!pending}
            required
          />
        </label>
      )}
      <Button ref={submitButton} type="submit" disabled={busy}>
        {busy
          ? 'Kaydediliyor…'
          : pending
            ? 'Kaydı doğrula'
            : restore
              ? 'Takibi geri al'
              : 'Takibi kaydet'}
      </Button>
      <Button type="button" variant="outline" onClick={onCancel} disabled={!!pending}>
        Vazgeç
      </Button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

const followupLabels = {
  OPEN: 'Takip açık',
  OPTED_OUT: 'Müşteri iletişim istemiyor',
  UNAVAILABLE: 'Takip planlanamıyor',
  COMPLETED: 'Tamamlandı',
  CANCELLED: 'İptal edildi',
};

export function UnrecoveredCustomers({
  search,
  summaryUrl,
  count,
  pageLink,
  filters,
  owner,
}: {
  search: string;
  summaryUrl: string;
  count?: number | null;
  pageLink: (cursor?: string) => string;
  filters: Filters;
  owner: boolean;
}) {
  const location = useLocation();
  const { data, error, loading, reload, revalidate } = useCustomerResource(
    RENEWAL_ANALYSIS_API + search,
    unrecoveredCustomersSchema,
  );
  const returnedCustomer: unknown = location.state?.recoveryReturnCustomer;
  const returnedId = typeof returnedCustomer === 'string' ? returnedCustomer : undefined;
  const { page, rememberPosition, listUrl, listPositionKey } = useListReturn(
    !!data,
    undefined,
    returnedId,
  );
  const title = useRef<HTMLHeadingElement>(null);
  const returning = typeof location.state?.listPositionKey === 'string';
  const paged = new URLSearchParams(search).has('cursor');
  const [editor, setEditor] = useState<{ id: string; mode: 'plan' | 'restore' }>();
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (returning || returnedId) return;
    title.current?.focus({ preventScroll: true });
    title.current?.scrollIntoView({ block: 'start' });
  }, [search, returning, returnedId]);

  function finish(row: Row, messageText: string) {
    setEditor(undefined);
    setMessage(messageText);
    revalidate();
    const tab = page.current?.querySelector<HTMLElement>(
      `[data-list-return-target="${CSS.escape(row.id)}"]`,
    );
    tab?.focus({ preventScroll: true });
  }
  return (
    <section
      className="renewal-analysis-card renewal-analysis-records"
      ref={page}
      aria-labelledby="unrecovered-customers"
    >
      <div className="renewal-analysis-section-heading">
        <h2 id="unrecovered-customers" ref={title} tabIndex={-1}>
          Geri kazanılamayan müşteriler{count != null ? ` · ${number.format(count)} müşteri` : ''}
        </h2>
        <Link to={summaryUrl} preventScrollReset>
          Özete dön
        </Link>
        <FollowupQueueButton owner={owner} onOpen={rememberPosition} />
      </div>
      <p>
        Geçen yıl aynı {filters.period === 'due' ? 'vade' : 'kapanış'} döneminde yenilenmeyen ve o
        kayıptan beri aynı branşta yeni poliçesi başlamayan müşteriler.
      </p>
      {message && (
        <p role="status" className="recovery-followup-message">
          {message}
        </p>
      )}
      {loading && <p role="status">Müşteriler yükleniyor…</p>}
      {error && (
        <div>
          <p role="alert">{error.message}</p>
          <Button variant="outline" onClick={reload}>
            Tekrar dene
          </Button>
        </div>
      )}
      {data && !data.items.length && <p>Bu seçimde geri kazanılamayan müşteri yok.</p>}
      {data?.items.map((row) => (
        <div className="recovery-followup-row" key={row.id}>
          <div className="recovery-followup-row-main">
            <div>
              <Link
                to={`/customers/${encodeURIComponent(row.id)}`}
                state={{ analysisCustomerList: listUrl, listPositionKey }}
                data-list-return-target={row.id}
                onClick={rememberPosition}
              >
                {row.name}
              </Link>
              <small>
                {row.branch} · {storedPolicyDate(row.lostOn)}
              </small>
            </div>
            {row.followup !== 'AVAILABLE' && (
              <span
                className={`recovery-followup-status recovery-followup-${row.followup.toLowerCase()}`}
              >
                {followupLabels[row.followup]}
              </span>
            )}
            {row.followup === 'OPEN' && row.openTaskId && (
              <Button asChild variant="outline">
                <Link
                  to={`/tasks/${encodeURIComponent(row.openTaskId)}`}
                  state={{
                    recoveryTaskOrigin: { to: listUrl, listPositionKey, customerId: row.id },
                  }}
                  data-list-return-target={row.id}
                  onClick={(event) => {
                    const customer = event.currentTarget
                      .closest('.recovery-followup-row')
                      ?.querySelector<HTMLElement>('[data-list-return-target]');
                    rememberPosition(event, customer ?? undefined);
                  }}
                >
                  Takibi aç <ArrowRight aria-hidden="true" />
                </Link>
              </Button>
            )}
            {row.followup === 'CANCELLED' && row.restoreTaskId && (
              <Button
                variant="outline"
                disabled={editor !== undefined}
                onClick={() => {
                  setMessage('');
                  setEditor({ id: row.id, mode: 'restore' });
                }}
              >
                <Undo2 size={16} aria-hidden="true" /> İptali geri al
              </Button>
            )}
            {(row.followup === 'AVAILABLE' ||
              ((row.followup === 'COMPLETED' || row.followup === 'CANCELLED') &&
                row.canPlan === 1)) && (
              <Button
                variant="outline"
                disabled={editor !== undefined}
                onClick={() => {
                  setMessage('');
                  setEditor({ id: row.id, mode: 'plan' });
                }}
              >
                <CalendarPlus size={16} aria-hidden="true" />{' '}
                {row.followup === 'AVAILABLE' ? 'Takip planla' : 'Yeniden planla'}
              </Button>
            )}
          </div>
          {editor?.id === row.id && (
            <FollowupForm
              row={row}
              filters={filters}
              restore={editor.mode === 'restore'}
              onCancel={() => setEditor(undefined)}
              onSaved={() =>
                finish(
                  row,
                  editor.mode === 'restore'
                    ? `${row.name} için takip eski tarihi ve saatiyle geri alındı.`
                    : `${row.name} için takip planlandı. Takip listesinde görebilirsiniz.`,
                )
              }
              onChanged={() => finish(row, 'Takip durumu değişti. Liste güncelleniyor.')}
            />
          )}
        </div>
      ))}
      {data && (paged || data.nextCursor) && (
        <nav className="renewal-analysis-pages" aria-label="Müşteri sayfaları">
          {paged && (
            <Link to={pageLink()} preventScrollReset>
              İlk müşteriler
            </Link>
          )}
          {data.nextCursor && (
            <Link to={pageLink(data.nextCursor)} preventScrollReset>
              Sonraki müşteriler
            </Link>
          )}
        </nav>
      )}
    </section>
  );
}
