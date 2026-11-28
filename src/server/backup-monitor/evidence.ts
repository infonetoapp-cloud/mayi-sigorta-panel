import { BACKUP_SOURCE, generationPrefix, MAX_BACKUP_SQL_BYTES } from '../d1-backup/core';
import {
  GZIP_INTEGRITY,
  GZIP_SQL_FILE,
  LEGACY_SQL_FILE,
  MAX_GZIP_SQL_BYTES,
  MAX_RAW_SQL_BYTES,
  SHA256_HEX,
} from '../d1-backup/format';
export const FRESHNESS_MS = 90 * 60 * 1000;
export const OPERATIONAL_FRESHNESS_MS = 45 * 60 * 1000;
export const DAILY_BACKUP_FRESHNESS_MS = 26 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// The live primary cron is 21:00 UTC, or 00:00 in Istanbul.
const DAILY_BACKUP_UTC_OFFSET_MS = 21 * 60 * 60 * 1000;
export const HEARTBEAT_MS = 15 * 60 * 1000;
export type EvidenceStatus = 'HEALTHY' | 'BACKUP_STALE' | 'QUERY_OR_PROVIDER_FAILURE';
export interface Decision {
  status: EvidenceStatus;
  checkedAt: number;
  reason: string;
  generation?: string;
  exportAt?: number;
  completeAt?: number;
  ageMs?: number;
}
export interface ObjectHead {
  key: string;
  uploaded: Date;
  customMetadata?: Record<string, string>;
  size?: number;
  etag?: string;
}
export interface BackupEvidence {
  manifest: unknown;
  complete: unknown;
  sql: ObjectHead;
  manifestHead: ObjectHead;
  completeHead: ObjectHead;
}
export function backupSqlFilename(manifest: unknown) {
  return object(manifest).version === 'mayi-d1-backup-v2' ? GZIP_SQL_FILE : LEGACY_SQL_FILE;
}
function object(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('INVALID');
  return v as Record<string, unknown>;
}
function check(v: unknown): asserts v {
  if (!v) throw Error('INVALID');
}
/** Metadata-only contract, NOT SQL SHA256, restore, RPO or provider signature proof. */
export function validateBackupEvidence(
  e: BackupEvidence,
  now: number,
  freshnessMs = FRESHNESS_MS,
): Decision {
  try {
    check(Number.isSafeInteger(now) && now >= 0);
    check(
      Number.isSafeInteger(freshnessMs) &&
        freshnessMs > 0 &&
        freshnessMs <= DAILY_BACKUP_FRESHNESS_MS,
    );
    const m = object(e.manifest),
      c = object(e.complete);
    const gzip = m.version === 'mayi-d1-backup-v2';
    check(
      (gzip
        ? c.version === 'mayi-d1-complete-v2'
        : m.version === 'mayi-d1-backup-v1' && c.version === 'mayi-d1-complete-v1') &&
        m.state === 'COMPLETE' &&
        c.state === 'COMPLETE',
    );
    check(
      m.source === BACKUP_SOURCE.databaseId &&
        m.sourceName === BACKUP_SOURCE.databaseName &&
        m.sourceAccount === BACKUP_SOURCE.accountId,
    );
    check(
      typeof m.generation === 'string' &&
        /^d1-backup-(?:slot-[0-9]+|daily-[0-9]{4}-[0-9]{2}-[0-9]{2}(?:-retry)?)$/u.test(
          m.generation,
        ) &&
        typeof m.exportTimestamp === 'string',
    );
    const prefix = generationPrefix(m.exportTimestamp, m.generation),
      exportAt = Date.parse(m.exportTimestamp),
      sql = e.sql,
      mh = e.manifestHead,
      ch = e.completeHead;
    check(Number.isSafeInteger(exportAt) && exportAt <= now);
    const times: [number, number, number] = [
      sql.uploaded.getTime(),
      mh.uploaded.getTime(),
      ch.uploaded.getTime(),
    ];
    check(
      times.every((t) => Number.isSafeInteger(t) && t <= now) &&
        exportAt <= times[0] &&
        times[0] < times[1] &&
        times[1] < times[2],
    );
    check(
      c.generation === m.generation &&
        [sql, mh, ch].every((h) => h.customMetadata?.generation === m.generation),
    );
    check(
      sql.key === prefix + backupSqlFilename(m) &&
        mh.key === prefix + 'manifest.json' &&
        ch.key === prefix + 'COMPLETE.json' &&
        c.manifestKey === mh.key &&
        m.sqlKey === sql.key &&
        c.sqlKey === sql.key,
    );
    if (
      typeof sql.size === 'number' &&
      Number.isSafeInteger(sql.size) &&
      sql.size > (gzip ? MAX_GZIP_SQL_BYTES : MAX_BACKUP_SQL_BYTES)
    )
      return {
        status: 'QUERY_OR_PROVIDER_FAILURE',
        checkedAt: now,
        reason: 'BACKUP_SQL_SIZE_LIMIT_EXCEEDED',
      };
    check(
      Number.isSafeInteger(sql.size) &&
        sql.size! > 0 &&
        m.sqlSize === sql.size &&
        c.sqlSize === sql.size,
    );
    check(
      typeof sql.etag === 'string' &&
        sql.etag.length > 0 &&
        m.sqlEtag === sql.etag &&
        c.sqlEtag === sql.etag &&
        sql.customMetadata?.source === BACKUP_SOURCE.databaseId,
    );
    check(
      m.integrity === (gzip ? GZIP_INTEGRITY : 'R2_HEAD_SIZE_ETAG_METADATA_NOT_SQL_SHA256') &&
        (m.bookmark === null ||
          (typeof m.bookmark === 'string' && /^[A-Za-z0-9_-]{1,256}$/u.test(m.bookmark))),
    );
    if (gzip)
      check(
        m.encoding === 'gzip' &&
          c.encoding === m.encoding &&
          sql.customMetadata?.encoding === m.encoding &&
          typeof m.rawSqlSize === 'number' &&
          Number.isSafeInteger(m.rawSqlSize) &&
          m.rawSqlSize > 0 &&
          m.rawSqlSize <= MAX_RAW_SQL_BYTES &&
          c.rawSqlSize === m.rawSqlSize &&
          sql.customMetadata?.rawSqlSize === String(m.rawSqlSize) &&
          typeof m.storedSha256 === 'string' &&
          SHA256_HEX.test(m.storedSha256) &&
          c.storedSha256 === m.storedSha256 &&
          sql.customMetadata?.storedSha256 === m.storedSha256,
      );
    check(sql.customMetadata?.bookmark === (m.bookmark ?? ''));
    const ageMs = now - exportAt;
    return {
      status: ageMs <= freshnessMs ? 'HEALTHY' : 'BACKUP_STALE',
      checkedAt: now,
      reason: ageMs <= freshnessMs ? 'COHERENT_RECENT_COMPLETE' : 'EXPORT_EVIDENCE_TOO_OLD',
      generation: m.generation,
      exportAt,
      completeAt: times[2],
      ageMs,
    };
  } catch {
    return { status: 'QUERY_OR_PROVIDER_FAILURE', checkedAt: now, reason: 'EVIDENCE_INCOHERENT' };
  }
}
export type MonitorStatus = EvidenceStatus | 'OBSERVER_FAILURE';
export function dailyBackupReadiness(last: Decision | null, now: number) {
  const currentSlot =
    Math.floor((now - DAILY_BACKUP_UTC_OFFSET_MS) / DAY_MS) * DAY_MS + DAILY_BACKUP_UTC_OFFSET_MS;
  const nextScheduledAt = currentSlot + DAY_MS;
  const observed = monitorStatus(last, now, DAILY_BACKUP_FRESHNESS_MS);
  const status =
    observed === 'HEALTHY' && last?.exportAt !== undefined
      ? last.exportAt >= currentSlot
        ? 'OK'
        : now <= currentSlot + DAILY_BACKUP_FRESHNESS_MS - DAY_MS
          ? 'PENDING'
          : 'STALE'
      : observed === 'BACKUP_STALE'
        ? 'STALE'
        : 'UNKNOWN';
  return { status, nextScheduledAt } as const;
}

/** Do not reuse an old healthy result when observation stopped; errors are never healthy. */
export function monitorStatus(
  last: Decision | null,
  now: number,
  freshnessMs = FRESHNESS_MS,
): MonitorStatus {
  if (
    !Number.isSafeInteger(now) ||
    !last ||
    !Number.isSafeInteger(last.checkedAt) ||
    last.checkedAt > now ||
    now - last.checkedAt > HEARTBEAT_MS
  )
    return 'OBSERVER_FAILURE';
  if (last.status !== 'HEALTHY')
    return last.status === 'BACKUP_STALE' ? 'BACKUP_STALE' : 'QUERY_OR_PROVIDER_FAILURE';
  if (
    last.exportAt === undefined ||
    !Number.isSafeInteger(last.exportAt) ||
    last.exportAt < 0 ||
    last.exportAt > last.checkedAt
  )
    return 'QUERY_OR_PROVIDER_FAILURE';
  return now - last.exportAt <= freshnessMs ? 'HEALTHY' : 'BACKUP_STALE';
}
