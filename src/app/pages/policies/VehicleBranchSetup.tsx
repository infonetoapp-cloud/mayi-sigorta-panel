import { useLayoutEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useCan } from '../../access';
import { Button } from '../../components/ui/button';
import { getCsrfToken, invalidateCsrfToken } from '../../csrf';
import { useCustomerResource } from '../customers/customer-resource';

const branches = z.array(
  z.object({
    id: z.string().min(1),
    code: z.string(),
    name: z.string(),
    version: z.number().int(),
    status: z.string(),
    supportsVehicleDetails: z.boolean(),
  }),
);
type Branch = z.infer<typeof branches>[number];
const path = '/api/catalogs/branches';

export function VehicleBranchSetup({ onRefresh }: { onRefresh: () => void }) {
  const canManage = useCan('catalog.manage');
  const catalog = useCustomerResource(path, branches);
  const [pending, setPending] = useState('');
  const [message, setMessage] = useState('');
  const attempts = useRef(new Map<string, string>());
  // A save may finish after a search, pagination or navigation away from this view.
  const refreshList = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    refreshList.current = onRefresh;
    return () => {
      refreshList.current = null;
    };
  }, [onRefresh]);
  const closed = catalog.data?.filter(
    (b) =>
      b.status === 'ACTIVE' && ['KASKO', 'TRAFIK'].includes(b.code) && !b.supportsVehicleDetails,
  );
  async function enable(branch: Branch) {
    if (!canManage || pending) return;
    setPending(branch.id);
    setMessage('');
    const target = branch.id + ':' + branch.version;
    try {
      const key = attempts.current.get(target) ?? crypto.randomUUID();
      attempts.current.set(target, key);
      const response = await fetch(path + '/' + encodeURIComponent(branch.id), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': await getCsrfToken(),
          'Idempotency-Key': key,
        },
        body: JSON.stringify({
          name: branch.name,
          expectedVersion: branch.version,
          supportsVehicleDetails: true,
        }),
      });
      if (response.status === 401) {
        invalidateCsrfToken();
        document.dispatchEvent(new Event('mayi-session-ended'));
      }
      if (!response.ok) {
        if (response.status < 500) attempts.current.delete(target);
        setMessage(
          response.status === 403
            ? 'Branş ayarını değiştirme yetkiniz yok.'
            : 'Branş ayarını yeniden kontrol edin.',
        );
      }
    } catch {
      setMessage('İşlem sonucu alınamadı. Güncel branş ayarını kontrol edin.');
    } finally {
      if (refreshList.current) {
        await catalog.refresh().catch(() => {});
        refreshList.current?.();
      }
      setPending('');
    }
  }
  if (catalog.error)
    return (
      <div className="vehicle-review-help" role="alert">
        Araç kontrolüne hangi branşların dahil olduğu doğrulanamadı.{' '}
        <Button
          variant="outline"
          onClick={() => {
            catalog.reload();
            onRefresh();
          }}
        >
          Tekrar dene
        </Button>
      </div>
    );
  if (!closed?.length) return null;
  return (
    <div className="vehicle-review-help">
      <strong>Araç bağlantısı kapalı olan branşlar</strong>
      <p>
        {closed.map((b) => b.name).join(', ')}. Bu branşlardaki eksik bağlantılar listede görünmez.
      </p>
      {canManage ? (
        <>
          <p>
            Açtığınız branş tüm acentede araç kontrolüne dahil olur. Poliçelere otomatik araç
            bağlanmaz.
          </p>
          <div className="vehicle-tools">
            {closed.map((b) => (
              <Button
                type="button"
                variant="outline"
                key={b.id}
                disabled={!!pending}
                onClick={() => void enable(b)}
              >
                {b.name} için aç
              </Button>
            ))}
          </div>
          {message && <p role="alert">{message}</p>}
        </>
      ) : (
        <p>Açılması için acente sahibine başvurun.</p>
      )}
    </div>
  );
}
