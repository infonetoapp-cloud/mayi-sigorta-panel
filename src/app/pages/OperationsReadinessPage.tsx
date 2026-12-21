import {
  Activity,
  CalendarClock,
  ChevronDown,
  Database,
  Files,
  Gauge,
  HardDrive,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { BackLink } from '../components/layout/BackLink';
import { PageHeader } from '../components/layout/PageContainer';
import { Button } from '../components/ui/button';
import { RecordStatus, type RecordTone } from '../components/ui/record-status';

const responseSchema = z.object({
  data: z.object({
    database: z.enum(['OK', 'UNKNOWN']),
    schema: z.enum(['OK', 'MISMATCH', 'UNKNOWN']),
    renewals: z.enum(['PENDING', 'IDLE', 'UNKNOWN']),
    renewalLastCompletedDate: z.iso.date().nullable().optional(),
    backup: z.enum(['OK', 'PENDING', 'STALE', 'UNKNOWN']),
    backupCompletedAt: z.iso.datetime().nullable().optional(),
    backupNextScheduledAt: z.iso.datetime().optional(),
    backupObservationConfigured: z.boolean().optional(),
    backupEvidenceMismatch: z.boolean().optional(),
    documentJobs: z.enum(['INACTIVE', 'IDLE', 'PENDING', 'ATTENTION', 'UNKNOWN']),
    documentAccessEnabled: z.boolean(),
    documentWorkerEnabled: z.boolean(),
    documentScheduleEnabled: z.boolean(),
    documentLastSuccessAt: z.iso.datetime().nullable(),
    writeBudget: z
      .discriminatedUnion('status', [
        z.object({
          status: z.enum(['OK', 'LOW', 'EXHAUSTED']),
          used: z.number().int().nonnegative(),
          cap: z.number().int().positive(),
          remaining: z.number().int().nonnegative(),
          renewalGeneration: z.number().int().nonnegative(),
          import: z.number().int().nonnegative(),
          resetsAt: z.iso.datetime(),
        }),
        z.object({ status: z.literal('UNKNOWN') }),
      ])
      .optional(),
    checkedAt: z.iso.datetime(),
  }),
});
type Status = z.infer<typeof responseSchema>['data'];

const dateTime = new Intl.DateTimeFormat('tr-TR', {
  timeZone: 'Europe/Istanbul',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const localDate = new Intl.DateTimeFormat('tr-TR', { timeZone: 'UTC', dateStyle: 'medium' });
const count = new Intl.NumberFormat('tr-TR');
const clock = new Intl.DateTimeFormat('tr-TR', {
  timeZone: 'Europe/Istanbul',
  timeStyle: 'short',
});
const istanbulDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' });

function writeBudgetCheck(budget: NonNullable<Status['writeBudget']>) {
  if (budget.status === 'UNKNOWN')
    return {
      title: 'Otomatik işlem sınırı',
      icon: Gauge,
      tone: 'waiting' as const,
      label: 'Doğrulanamadı',
      detail: 'Bugünkü kullanım okunamadı.',
    };
  const resets = clock.format(new Date(budget.resetsAt));
  return {
    title: 'Otomatik işlem sınırı',
    icon: Gauge,
    tone: budget.status === 'OK' ? ('success' as const) : ('info' as const),
    label: { OK: 'Yeterli', LOW: 'Azalıyor', EXHAUSTED: 'Bugünlük doldu' }[budget.status],
    detail: (
      <>
        <span className="block">
          Bugün {count.format(budget.used)} / {count.format(budget.cap)} kayıt işlemi kullanıldı
          (yenileme {count.format(budget.renewalGeneration)}, içe aktarma{' '}
          {count.format(budget.import)}).
        </span>
        <span className="block">
          {budget.status === 'EXHAUSTED'
            ? `Kalan yenileme ve içe aktarma işleri ${resets}'te devam eder.`
            : `Sınır her gün ${resets}'te yenilenir.`}{' '}
          Bu sınır çalışanların işlemlerini etkilemez.
        </span>
      </>
    ),
  };
}

function ReadinessReport({ data }: { data: Status }) {
  const database = data.database === 'OK' && data.schema === 'OK';
  const checkedAt = new Date(data.checkedAt);
  // The daily run starts at 03.00 in Istanbul. Only yesterday's confirmed run
  // covers the gap before then. Never infer completion from an idle worker.
  const completedToday =
    data.renewals !== 'UNKNOWN' && data.renewalLastCompletedDate === istanbulDate.format(checkedAt);
  const awaitingSchedule =
    data.renewals === 'IDLE' &&
    !completedToday &&
    data.renewalLastCompletedDate === istanbulDate.format(checkedAt.getTime() - 3 * 60 * 60 * 1000);
  const renewalVerified = completedToday || awaitingSchedule;
  const needsAttention =
    !database ||
    data.backup === 'STALE' ||
    data.backup === 'UNKNOWN' ||
    !renewalVerified ||
    data.documentJobs === 'UNKNOWN' ||
    data.documentJobs === 'ATTENTION';
  const documentLabels = {
    INACTIVE: {
      tone: 'neutral',
      label: 'Kapalı',
      detail: 'Otomatik belge işleri çalıştırılmıyor.',
    },
    IDLE: {
      tone: 'neutral',
      label: 'Bekleyen iş yok',
      detail: data.documentAccessEnabled
        ? 'Belge iş sırası boş.'
        : 'Belge yükleme kapalı. İş sırası boş.',
    },
    PENDING: {
      tone: 'info',
      label: 'Açık iş var',
      detail: 'İşlem sırasındaki belge işleri bulunuyor.',
    },
    ATTENTION: {
      tone: 'danger',
      label: 'Kontrol gerekli',
      detail: 'Geciken veya başarısız belge işi var.',
    },
    UNKNOWN: { tone: 'waiting', label: 'Doğrulanamadı', detail: 'Belge iş sırası okunamadı.' },
  } as const;
  const documentCheck = documentLabels[data.documentJobs];
  const backupLabels = {
    OK: { tone: 'success', label: 'Tamamlandı' },
    PENDING: { tone: 'info', label: 'Bekleniyor' },
    STALE: { tone: 'danger', label: 'Gecikmiş' },
    UNKNOWN: { tone: 'waiting', label: 'Doğrulanamadı' },
  } as const;
  const checks = [
    {
      title: 'Veritabanı',
      icon: Database,
      tone: database ? 'success' : data.schema === 'MISMATCH' ? 'danger' : 'waiting',
      label: database
        ? 'Doğrulandı'
        : data.schema === 'MISMATCH'
          ? 'Sürüm uyuşmuyor'
          : 'Doğrulanamadı',
      detail: `${data.database === 'OK' ? 'Bağlantı çalışıyor' : 'Bağlantı doğrulanamadı'} · ${
        {
          OK: 'Kayıt yapısı güncel',
          MISMATCH: 'Kayıt yapısının güncellenmesi gerekiyor',
          UNKNOWN: 'Kayıt yapısı doğrulanamadı',
        }[data.schema]
      }`,
    },
    {
      title: 'Günlük yedek',
      icon: HardDrive,
      ...backupLabels[data.backup],
      detail: (
        <>
          <span className="block">
            Son doğrulanan yedek{' '}
            {data.backupCompletedAt ? (
              <time dateTime={data.backupCompletedAt}>
                {dateTime.format(new Date(data.backupCompletedAt))}
              </time>
            ) : (
              '—'
            )}
          </span>
          {data.backupNextScheduledAt && (
            <span className="block">
              Sıradaki yedek{' '}
              <time dateTime={data.backupNextScheduledAt}>
                {dateTime.format(new Date(data.backupNextScheduledAt))}
              </time>
            </span>
          )}
          {data.backup === 'PENDING' && (
            <span className="block">Bugünkü yedek henüz tamamlanmadı.</span>
          )}
          {data.backup === 'STALE' && (
            <span className="block">Günlük yedek beklenen sürede tamamlanmadı.</span>
          )}
          {data.backup === 'UNKNOWN' && (
            <span className="block">
              {data.backupObservationConfigured === false
                ? 'Yedek durumu için bağlantı kurulmamış.'
                : data.backupEvidenceMismatch
                  ? 'Depodaki yedek kayıtları birbiriyle eşleşmedi.'
                  : 'Yedek durum bilgisi alınamadı.'}
            </span>
          )}
        </>
      ),
    },
    {
      title: 'Yenileme taraması',
      icon: CalendarClock,
      tone:
        data.renewals === 'PENDING' || awaitingSchedule
          ? 'info'
          : completedToday
            ? 'success'
            : 'waiting',
      label:
        data.renewals === 'PENDING'
          ? 'Devamı bekliyor'
          : awaitingSchedule
            ? 'Bugünkü tarama 03.00’te başlayacak'
            : completedToday
              ? 'Bugün tamamlandı'
              : data.renewalLastCompletedDate
                ? 'Bugün henüz doğrulanmadı'
                : 'Doğrulanamadı',
      detail: data.renewalLastCompletedDate ? (
        <>
          Son tamamlanan tarama{' '}
          <time dateTime={data.renewalLastCompletedDate}>
            {localDate.format(new Date(data.renewalLastCompletedDate))}
          </time>
        </>
      ) : (
        'Son tamamlanan taramanın tarihi alınamadı.'
      ),
    },
    ...(data.writeBudget ? [writeBudgetCheck(data.writeBudget)] : []),
    {
      title: 'Belge işleri',
      icon: Files,
      tone: documentCheck.tone,
      label: documentCheck.label,
      detail:
        data.documentLastSuccessAt && data.documentJobs === 'IDLE' ? (
          <>
            Son tamamlanan iş{' '}
            <time dateTime={data.documentLastSuccessAt}>
              {dateTime.format(new Date(data.documentLastSuccessAt))}
            </time>
          </>
        ) : (
          documentCheck.detail
        ),
    },
  ] satisfies {
    title: string;
    icon: typeof Activity;
    tone: RecordTone;
    label: string;
    detail: React.ReactNode;
  }[];

  return (
    <>
      <div className="ops-summary" data-attention={needsAttention} role="status">
        <Activity size={20} aria-hidden="true" />
        <strong>
          {needsAttention ? 'Kontrol gerektiren alanlar var' : 'Kontroller tamamlandı'}
        </strong>
        <span>
          Son kontrol <time dateTime={data.checkedAt}>{dateTime.format(checkedAt)}</time>
        </span>
      </div>
      {needsAttention && (
        <p className="ops-message">
          Yeniden kontrol edin. Uyarı sürerse aşağıdaki durumu ve son kontrol saatini teknik desteğe
          iletin.
          {!renewalVerified &&
            ' Bugünkü tarama doğrulanana kadar yaklaşan vadeleri Poliçeler bölümünden de kontrol edin.'}
        </p>
      )}
      <ul className="ops-checks" aria-label="İşletim kontrolleri">
        {checks.map(({ title, icon: Icon, tone, label, detail }) => (
          <li key={title} className="ops-check">
            <h2>
              <Icon size={18} aria-hidden="true" /> {title}
            </h2>
            <RecordStatus tone={tone}>{label}</RecordStatus>
            <p>{detail}</p>
          </li>
        ))}
      </ul>
      <details className="ops-details">
        <summary>
          Belge ayarları <ChevronDown size={16} aria-hidden="true" />
        </summary>
        {!data.documentAccessEnabled && (
          <p>
            Dosya yükleme ve indirme şu anda kapalı. Personel izinlerini değiştirmek bu özelliği
            açmaz. Otomatik yedekleme ve denetimler ayrı çalışır.
          </p>
        )}
        <dl>
          {[
            ['Çalışan belge erişimi', data.documentAccessEnabled],
            ['Otomatik belge işlemleri', data.documentWorkerEnabled],
            ['Planlı belge kontrolleri', data.documentScheduleEnabled],
          ].map(([label, enabled]) => (
            <div key={String(label)}>
              <dt>{label}</dt>
              <dd>{enabled ? 'Açık' : 'Kapalı'}</dd>
            </div>
          ))}
        </dl>
      </details>
    </>
  );
}

export default function OperationsReadinessPage() {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ revision: number; value: Status | null } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const check = async () => {
      try {
        const response = await fetch('/api/ops/readiness', {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok && response.status !== 503)
          throw new Error('Unexpected readiness response');
        const { data } = responseSchema.parse(await response.json());
        if (!controller.signal.aborted) setState({ revision, value: data });
      } catch {
        if (!controller.signal.aborted) setState({ revision, value: null });
      }
    };
    void check();
    return () => controller.abort();
  }, [revision]);
  const checking = state?.revision !== revision;
  return (
    <div className="ops-page" aria-busy={checking}>
      <BackLink to="/agency-settings">Acente Ayarları’na dön</BackLink>
      <PageHeader
        title="Sistem Durumu"
        action={
          <Button variant="outline" disabled={checking} onClick={() => setRevision(revision + 1)}>
            <RefreshCw aria-hidden="true" /> Yeniden kontrol et
          </Button>
        }
      />
      {checking && (
        <p className="ops-message" role="status">
          Kontroller yapılıyor…
        </p>
      )}
      {state?.value ? (
        <ReadinessReport data={state.value} />
      ) : !checking ? (
        <p className="ops-message" role="alert">
          İşletim durumu alınamadı.
        </p>
      ) : null}
    </div>
  );
}
