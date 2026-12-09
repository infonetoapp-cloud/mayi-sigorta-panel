/**
 * Y4 — Arka plan işleri için ortak günlük D1 yazma bütçesi.
 *
 * D1 Free planında hesap başına günde 100.000 satır yazımı vardır; sınır dolunca bütün yazımlar
 * 00:00 UTC'ye (03:00 TSİ) kadar hata verir. Yenileme üretimi ve toplu içe aktarma birlikte en fazla
 * BACKGROUND_DAILY_WRITE_CAP kullanır; kalan pay her zaman kullanıcı işlemlerine kalır. Bütçe dolunca
 * iş ertesi UTC gününe devreder; kayıp olmaz.
 *
 * Bu modül Node yerel TS çalıştırmasıyla içe aktarma CLI'sinden de yüklenir: yalnız silinebilir
 * tür sözdizimi kullanılır (enum, parametre özelliği vb. yok).
 */

export const D1_FREE_DAILY_WRITE_LIMIT = 100_000;
export const BACKGROUND_DAILY_WRITE_CAP = 50_000;

export type WriteBudgetSource = 'RENEWAL_GENERATION' | 'IMPORT';

export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

/** Bugünkü kullanım: toplam ve kaynak bazında. */
export const WRITE_BUDGET_USAGE_SQL = `SELECT source, rows_written FROM daily_write_budget WHERE utc_day=?`;

/** Kullanımı ekler; aynı gün ve kaynak için tek satır büyür. */
export const WRITE_BUDGET_RECORD_SQL = `INSERT INTO daily_write_budget(utc_day,source,rows_written,updated_at)
  VALUES(?,?,?,?)
  ON CONFLICT(utc_day,source) DO UPDATE SET
    rows_written=daily_write_budget.rows_written+excluded.rows_written,
    updated_at=excluded.updated_at`;

/** Defter satırının kendi yazımı (satır + birincil anahtar) bütçeye dahildir. */
export const WRITE_BUDGET_RECORD_OVERHEAD = 2;

export interface WriteBudgetSnapshot {
  readonly utcDay: string;
  readonly cap: number;
  readonly used: number;
  readonly remaining: number;
  readonly bySource: Readonly<Record<WriteBudgetSource, number>>;
  /** Bütçenin sıfırlanacağı an (sonraki 00:00 UTC). */
  readonly resetsAt: string;
}

export function summarizeWriteBudget(
  rows: ReadonlyArray<{ source: unknown; rows_written: unknown }>,
  at: Date,
  cap = BACKGROUND_DAILY_WRITE_CAP,
): WriteBudgetSnapshot {
  const bySource: Record<WriteBudgetSource, number> = { RENEWAL_GENERATION: 0, IMPORT: 0 };
  for (const row of rows) {
    const n = Number(row.rows_written);
    if (
      (row.source === 'RENEWAL_GENERATION' || row.source === 'IMPORT') &&
      Number.isSafeInteger(n) &&
      n >= 0
    )
      bySource[row.source] += n;
  }
  const used = bySource.RENEWAL_GENERATION + bySource.IMPORT;
  const reset = new Date(`${utcDay(at)}T00:00:00.000Z`);
  reset.setUTCDate(reset.getUTCDate() + 1);
  return {
    utcDay: utcDay(at),
    cap,
    used,
    remaining: Math.max(0, cap - used),
    bySource,
    resetsAt: reset.toISOString(),
  };
}

export async function readWriteBudget(
  db: D1Database,
  at: Date,
  cap = BACKGROUND_DAILY_WRITE_CAP,
): Promise<WriteBudgetSnapshot> {
  const result = await db
    .prepare(WRITE_BUDGET_USAGE_SQL)
    .bind(utcDay(at))
    .all<{ source: string; rows_written: number }>();
  if (!result.success || !Array.isArray(result.results))
    throw new Error('WRITE_BUDGET_READ_FAILED');
  return summarizeWriteBudget(result.results, at, cap);
}

export async function recordWrites(
  db: D1Database,
  source: WriteBudgetSource,
  rowsWritten: number,
  at: Date,
): Promise<void> {
  const rows = Math.max(0, Math.ceil(rowsWritten)) + WRITE_BUDGET_RECORD_OVERHEAD;
  const result = await db
    .prepare(WRITE_BUDGET_RECORD_SQL)
    .bind(utcDay(at), source, rows, at.toISOString())
    .run();
  if (!result.success) throw new Error('WRITE_BUDGET_RECORD_FAILED');
}

/**
 * D1 bağlamasını sarar ve `run`, `all`, `batch` sonuçlarındaki `meta.rows_written` değerlerini toplar.
 * Üretimde bu değer faturalanan satır yazımıdır (indeks yazımları dahil). `first()` sayılmaz; yazan
 * ifadeler `run`/`batch` ile çağrılmalıdır.
 */
export function meterWrites(db: D1Database): { db: D1Database; rowsWritten: () => number } {
  let rows = 0;
  const originals = new WeakMap<object, D1PreparedStatement>();
  const add = (result: unknown) => {
    const n = (result as { meta?: { rows_written?: unknown } } | null)?.meta?.rows_written;
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) rows += n;
  };
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get(target, property) {
        if (property === 'bind') return (...values: unknown[]) => wrap(target.bind(...values));
        if (property === 'run')
          return async () => {
            const result = await target.run();
            add(result);
            return result;
          };
        if (property === 'all')
          return async () => {
            const result = await target.all();
            add(result);
            return result;
          };
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function'
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    originals.set(proxy, statement);
    return proxy;
  };
  const metered = new Proxy(db, {
    get(target, property) {
      if (property === 'prepare') return (sql: string) => wrap(target.prepare(sql));
      if (property === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(statements.map((s) => originals.get(s) ?? s));
          results.forEach(add);
          return results;
        };
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
  return { db: metered, rowsWritten: () => rows };
}
