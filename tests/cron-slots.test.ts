// @vitest-environment node
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  BACKUP_CRON,
  BACKUP_CRONS,
  backupStage,
  scheduledBackup,
} from '../src/server/d1-backup/scheduler';
import { RENEWAL_CONTINUATION_CRON } from '../src/server/renewals/generation';

// O5: Cloudflare Free hesap başına 5 cron tetikleyicisi verir. Dağıtılan işçilerin toplamı en az bir yuva boş bırakmalı.
const FREE_ACCOUNT_CRON_LIMIT = 5;
function configuration(path: string) {
  return JSON.parse(
    readFileSync(path, 'utf8')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,\s*([}\]])/g, '$1'),
  );
}

it('dağıtılan işçilerin cron toplamı Free hesap sınırının altında en az bir yuva bırakır', () => {
  const main = configuration('wrangler.jsonc');
  const deployed: Record<string, string[]> = {
    'mayisigorta-crm (production)': main.env.production.triggers.crons,
    'mayisigorta-crm-foundation': main.env.foundation.triggers.crons,
    'mayisigorta-d1-backup': configuration('wrangler.backup.json').triggers.crons,
    'mayisigorta-document-backup': configuration('wrangler.document-backup.jsonc').triggers.crons,
  };
  const total = Object.values(deployed).reduce((sum, crons) => sum + crons.length, 0);
  expect(total).toBe(3);
  expect(FREE_ACCOUNT_CRON_LIMIT - total).toBeGreaterThanOrEqual(1);
  // Yenileme devamı dakikalık tetikleyicide kalır: bitiş süresi değişmez.
  expect(main.env.production.triggers.crons).toEqual([RENEWAL_CONTINUATION_CRON, '*/5 * * * *']);
  expect(deployed['mayisigorta-d1-backup']).toEqual([...BACKUP_CRONS]);
  expect(BACKUP_CRONS).toEqual(['0 21-23 * * *']);
});

it('yedek aşaması tek ifadeden UTC saatine göre çıkarılır', () => {
  const at = (iso: string) => Date.parse(iso);
  expect(backupStage(BACKUP_CRON, at('2026-12-08T21:00:00Z'))).toBe(0);
  expect(backupStage(BACKUP_CRON, at('2026-12-08T22:00:27Z'))).toBe(1);
  expect(backupStage(BACKUP_CRON, at('2026-12-08T23:00:00Z'))).toBe(2);
  // Cloudflare saatten sonra bir zaman damgası verebilir; aşama saat içinde aynı kalır.
  expect(backupStage(BACKUP_CRON, at('2026-12-08T23:59:59Z'))).toBe(2);
  for (const hour of ['20', '00', '12'])
    expect(backupStage(BACKUP_CRON, at(`2026-12-08T${hour}:00:00Z`))).toBe(-1);
  // Eski üç ifade ve başka cron'lar tanınmaz: yanlış yapılandırma sessizce aşama üretmez.
  for (const legacy of ['0 21 * * *', '0 22 * * *', '0 23 * * *', '*/5 * * * *', undefined])
    expect(backupStage(legacy, at('2026-12-08T21:00:00Z'))).toBe(-1);
  for (const bad of [Number.NaN, -1, 1.5]) expect(backupStage(BACKUP_CRON, bad)).toBe(-1);
});

it('eski ifadeyle gelen çağrı iş akışı oluşturmaz', async () => {
  const create = async () => {
    throw new Error('should not be called');
  };
  await expect(
    scheduledBackup(
      Date.parse('2026-12-08T21:00:00Z'),
      '0 21 * * *',
      { create, get: create },
      { head: async () => null },
    ),
  ).rejects.toThrow();
});
