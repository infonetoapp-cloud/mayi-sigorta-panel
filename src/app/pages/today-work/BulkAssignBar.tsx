// O4 — Sahip, kuyrukta seçtiği yenileme takiplerini tek işlemle bir çalışana atar.
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import type { TodayTaskDto } from '../../../shared/types';
import { Button } from '../../components/ui/button';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { readCustomerResource } from '../customers/customer-resource';

const optionsSchema = z.array(
  z.object({
    membershipId: z.string().min(1),
    label: z.string(),
    membershipType: z.enum(['OWNER', 'MEMBER']),
  }),
);
type Option = z.infer<typeof optionsSchema>[number];

interface Attempt {
  readonly body: string;
  readonly key: string;
}

export function BulkAssignBar({
  selected,
  loaded,
  onSelectAll,
  onClear,
  onDone,
}: {
  selected: readonly TodayTaskDto[];
  loaded: number;
  onSelectAll: (all: boolean) => void;
  onClear: () => void;
  onDone: (message: string) => void;
}) {
  const [options, setOptions] = useState<Option[] | null>(null);
  const [assignee, setAssignee] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<Attempt | null>(null);
  const firstTask = selected[0]?.taskId;
  const firstRenewal = selected[0]?.renewalId;

  // Uygun çalışanlar ilk seçili takibe göre listelenir; sunucu her kalemi ayrıca doğrular.
  useEffect(() => {
    if (!firstTask || !firstRenewal) {
      setOptions(null);
      return;
    }
    const c = new AbortController();
    setOptions(null);
    readCustomerResource(
      `/api/renewals/${encodeURIComponent(firstRenewal)}/tasks/${encodeURIComponent(firstTask)}/assignment-options`,
      c.signal,
      optionsSchema,
    )
      .then((list) => {
        setOptions(list);
        setAssignee((current) => (list.some((o) => o.membershipId === current) ? current : ''));
      })
      .catch(() => {
        if (!c.signal.aborted) setError('Çalışan listesi alınamadı. Yeniden deneyin.');
      });
    return () => c.abort();
  }, [firstTask, firstRenewal]);

  async function submit(csrfRetried = false): Promise<void> {
    if (!assignee || !selected.length) return;
    const body = JSON.stringify({
      assigneeMembershipId: assignee,
      items: selected.map((t) => ({
        renewalId: t.renewalId,
        taskId: t.taskId,
        expectedRenewalVersion: t.renewalVersion,
        expectedTaskVersion: t.taskVersion,
      })),
    });
    // Aynı seçim yeniden gönderilirse aynı işlem anahtarı: sonuç tekrar yazılmaz.
    if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/tasks/bulk-assign', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': await getCsrfToken(),
          'Idempotency-Key': attempt.current.key,
        },
        body,
      });
      const envelope = (await response.json().catch(() => null)) as {
        success?: boolean;
        data?: { count: number };
        error?: { code?: string; message?: string };
      } | null;
      if (response.status === 403 && !csrfRetried && envelope?.error?.code?.startsWith('CSRF_')) {
        invalidateCsrfToken();
        return submit(true);
      }
      if (!response.ok || !envelope?.success || !envelope.data) {
        setError(
          response.status >= 500 || response.status === 429
            ? 'Atama sonucu doğrulanamadı. Aynı atamayı güvenle yeniden deneyebilirsiniz.'
            : (envelope?.error?.message ?? 'Atama yapılamadı.'),
        );
        return;
      }
      const label = options?.find((o) => o.membershipId === assignee)?.label ?? 'seçilen çalışan';
      attempt.current = null;
      onDone(`${envelope.data.count} takip ${label} kişisine atandı.`);
    } catch {
      setError('Bağlantı kurulamadı. Aynı atamayı güvenle yeniden deneyebilirsiniz.');
    } finally {
      setBusy(false);
    }
  }

  const allSelected = loaded > 0 && selected.length === loaded;
  return (
    <div className="followup-bulk-bar" role="group" aria-label="Toplu atama">
      <label className="followup-bulk-all">
        <input
          type="checkbox"
          checked={allSelected}
          onChange={(event) => onSelectAll(event.target.checked)}
        />
        Yüklenen {loaded} takibin tümü
      </label>
      {selected.length > 0 && (
        <>
          <span aria-live="polite">{selected.length} takip seçildi</span>
          <select
            aria-label="Atanacak çalışan"
            value={assignee}
            disabled={!options || busy}
            onChange={(event) => setAssignee(event.target.value)}
          >
            <option value="">{options ? 'Çalışan seçin' : 'Çalışanlar yükleniyor…'}</option>
            {options?.map((o) => (
              <option key={o.membershipId} value={o.membershipId}>
                {o.label}
                {o.membershipType === 'OWNER' ? ' (sahip)' : ''}
              </option>
            ))}
          </select>
          <Button type="button" disabled={!assignee || busy} onClick={() => void submit()}>
            {busy ? 'Atanıyor…' : 'Seçilenleri ata'}
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={onClear}>
            Seçimi temizle
          </Button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
