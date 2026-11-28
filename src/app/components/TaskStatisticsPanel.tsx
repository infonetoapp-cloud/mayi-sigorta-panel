import { useCallback, useEffect, useRef, useState } from 'react';
import { UserRound } from 'lucide-react';
import { CustomerReadError, readCustomerResource } from '../pages/customers/customer-resource';
import type { TaskStatisticsCounts, TaskStatisticsData } from '../../shared/task-statistics';
import { Button } from './ui/button';

function Counts({ counts }: { readonly counts: TaskStatisticsCounts }) {
  return (
    <dl className="workload-counts">
      {(
        [
          ['Geciken', counts.overdue],
          ['Bugün', counts.dueToday],
          ['Yaklaşan', counts.upcoming],
          ['Son 30 günde tamamlanan', counts.completedLast30Days],
        ] as const
      ).map(([label, count]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{count}</dd>
        </div>
      ))}
    </dl>
  );
}
function Statistics({
  refreshKey,
  summaryOnly = false,
  standalone = false,
}: {
  readonly refreshKey: number;
  readonly summaryOnly?: boolean;
  readonly standalone?: boolean;
}) {
  const [view, setView] = useState<'self' | 'team'>('self');
  const [data, setData] = useState<TaskStatisticsData | null>(null);
  const [canSeeTeam, setCanSeeTeam] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedCursor, setFailedCursor] = useState<string | null>(null);
  const generation = useRef(0);
  const reader = useRef<AbortController | null>(null);
  const load = useCallback(
    async (cursor: string | null) => {
      const request = ++generation.current;
      reader.current?.abort();
      const controller = new AbortController();
      reader.current = controller;
      setLoading(true);
      setError(null);
      setFailedCursor(cursor);
      if (!cursor) setData(null);
      try {
        const parameters = new URLSearchParams();
        if (view === 'team') parameters.set('view', 'team');
        if (cursor) parameters.set('cursor', cursor);
        const query = parameters.toString();
        const fresh = await readCustomerResource<TaskStatisticsData>(
          `/api/tasks/statistics${query ? `?${query}` : ''}`,
          controller.signal,
        );
        if (fresh.view !== view) throw new Error('STATISTICS_UNAVAILABLE');
        if (request !== generation.current) return;
        setCanSeeTeam(fresh.canSeeTeam);
        setData((previous) =>
          cursor && previous?.view === view
            ? {
                ...fresh,
                employees: [
                  ...previous.employees,
                  ...fresh.employees.filter(
                    (row) =>
                      !previous.employees.some((old) => old.membershipId === row.membershipId),
                  ),
                ],
              }
            : fresh,
        );
        setFailedCursor(null);
      } catch (caught) {
        if (request !== generation.current) return;
        const status = caught instanceof CustomerReadError ? caught.status : 0;
        const denied = [401, 403, 404].includes(status);
        if (!cursor || denied) setData(null);
        if (denied) {
          setCanSeeTeam(false);
          setFailedCursor(null);
        }
        setError(
          'Görev istatistikleri yüklenemedi. Oturum ve yetkinizi denetleyip yeniden deneyin.',
        );
      } finally {
        if (request === generation.current) setLoading(false);
      }
    },
    [view],
  );
  useEffect(() => {
    void load(null);
    return () => {
      generation.current++;
      reader.current?.abort();
    };
  }, [load, refreshKey]);
  const visible = data?.view === view ? data : null;
  return (
    <section aria-label="Görev istatistikleri" className="workload-summary">
      {!standalone && <h3>İş yükü özeti</h3>}
      <div className="workload-actions">
        {canSeeTeam && (
          <div className="workload-scope" role="group" aria-label="İstatistik kapsamı">
            <Button
              variant="outline"
              aria-pressed={view === 'self'}
              onClick={() => setView('self')}
            >
              Kendi özetim
            </Button>
            <Button
              variant="outline"
              aria-pressed={view === 'team'}
              onClick={() => setView('team')}
            >
              Ekip özeti
            </Button>
          </div>
        )}
        <Button variant="outline" disabled={loading} onClick={() => void load(failedCursor)}>
          {error ? 'İstatistikleri yeniden dene' : 'İstatistikleri yenile'}
        </Button>
      </div>
      {loading && <p role="status">İstatistikler yükleniyor…</p>}
      {error && <p role="alert">{error}</p>}
      {visible && (
        <>
          <p className="workload-timestamp">
            Son güncelleme · İstanbul{' '}
            {new Intl.DateTimeFormat('tr-TR', {
              timeZone: 'Europe/Istanbul',
              dateStyle: 'medium',
              timeStyle: 'short',
            }).format(new Date(visible.now))}
          </p>
          <h4>
            {view === 'team'
              ? summaryOnly
                ? 'Tüm ekip'
                : 'Tüm ekip (atanmamış dahil)'
              : 'Kendi görev özetim'}
          </h4>
          <Counts counts={visible.summary} />
          <details className="workload-definitions">
            <summary>Metrik tanımları ve kapsam</summary>
            <p>
              Açık takipler: Geciken, bugünün 00:00 sınırından önce vadeli açık görevler; bugün,
              00:00–ertesi gün 00:00 aralığı; yaklaşan, ertesi gün ve sonrası. İş listesi ise geçmiş
              saatli takipleri de gecikmiş gösterebilir.
            </p>
            <p>
              Tamamlayan çalışana göre: Bugün dahil son 30 İstanbul takvim gününde, hesaplama anına
              kadar tamamlanan görevler. Başlangıç:{' '}
              {new Intl.DateTimeFormat('tr-TR', {
                timeZone: 'Europe/Istanbul',
                dateStyle: 'medium',
              }).format(new Date(visible.completionStart))}{' '}
              00:00. Kayıtlı işlem geçmişi esas alınır.
            </p>
            <p>
              Yalnız mevcut kayıt ve hassasiyet izinleri kapsamındaki görevler sayılır. Açık işlerde
              arşivli müşteri/poliçe, aktif olmayan poliçe ve kapanmış yenileme dışarıdadır.
              Tamamlanan faaliyet geçmişi, kayıt sonradan arşivlense veya personel pasifleşse de
              yetki kapsamındaysa korunur.
            </p>
          </details>
          {view === 'team' && !summaryOnly && (
            <>
              <h4>Çalışan bazında</h4>
              {visible.employees.map((employee) => (
                <article
                  key={employee.membershipId}
                  aria-label={employee.displayName ?? 'Çalışan adı mevcut değil'}
                  className="workload-employee"
                >
                  <h5>
                    <UserRound aria-hidden="true" size={17} />
                    {employee.displayName ?? 'Çalışan adı mevcut değil'} ·{' '}
                    {employee.status === 'SUSPENDED'
                      ? 'Askıda'
                      : employee.status === 'INACTIVE'
                        ? 'Pasif'
                        : employee.status === 'INVITED'
                          ? 'Davetli'
                          : 'Aktif'}
                    {!employee.userActive && ' · Kullanıcı pasif'}
                  </h5>
                  {(employee.status !== 'ACTIVE' || !employee.userActive) && (
                    <p>
                      Açık işler bu kişide korunur; yeniden atama gerekir. Tamamlanmış faaliyet
                      geçmişi korunur.
                    </p>
                  )}
                  <Counts counts={employee} />
                </article>
              ))}
              {visible.employees.length === 0 && <p>Bu sayfada çalışan yok.</p>}
              {visible.unassigned && (
                <>
                  <h4>Atanmamış açık işler (ekip toplamına dahil)</h4>
                  <p>
                    Geciken: {visible.unassigned.overdue} · Bugün: {visible.unassigned.dueToday} ·
                    Yaklaşan: {visible.unassigned.upcoming}
                  </p>
                </>
              )}
              {visible.nextCursor && (
                <Button
                  variant="outline"
                  disabled={loading}
                  onClick={() => void load(visible.nextCursor)}
                >
                  Diğer çalışanları göster
                </Button>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
export function TaskStatisticsPanel({
  refreshKey,
  embedded = false,
  standalone = false,
}: {
  readonly refreshKey: number;
  readonly embedded?: boolean;
  readonly standalone?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (standalone) return <Statistics refreshKey={refreshKey} standalone />;
  if (embedded) return <Statistics refreshKey={refreshKey} summaryOnly />;
  return (
    <div>
      <Button variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Görev istatistiklerini gizle' : 'Görev istatistiklerini göster'}
      </Button>
      {open && <Statistics refreshKey={refreshKey} />}
    </div>
  );
}
