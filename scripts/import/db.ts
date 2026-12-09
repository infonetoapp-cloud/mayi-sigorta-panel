// İçe aktarma için küçük veritabanı arayüzü: node:sqlite (test/yerel kopya) ve wrangler d1 (yerel/uzak D1).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

export type SqlValue = string | number | null;
export interface Statement {
  readonly sql: string;
  readonly params: readonly SqlValue[];
}
export interface ImportDb {
  all<T>(sql: string, params?: readonly SqlValue[]): Promise<T[]>;
  /** Deyimleri sırayla uygular. Kısmi uygulama mümkündür; içe aktarma deyimleri yeniden çalıştırılabilir yazılır. */
  run(statements: readonly Statement[]): Promise<{ rowsWritten: number | null }>;
}

export class ImportDbError extends Error {
  // Node'un tip ayıklama kipi parametre özelliği desteklemez; alan açık yazılır.
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/** SQLite/D1 hata metnini kişisel veri içermeyen kısa bir koda indirger. */
export function errorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/UNIQUE constraint failed: policies\./u.test(message)) return 'POLICY_CANDIDATE_CONFLICT';
  if (/UNIQUE constraint failed/u.test(message)) return 'UNIQUE_CONFLICT';
  if (/FOREIGN KEY constraint failed/u.test(message)) return 'FOREIGN_KEY_FAILED';
  if (/CHECK constraint failed/u.test(message)) return 'CHECK_FAILED';
  // Tetikleyici RAISE kodları (ör. CROSS_AGENCY_ASSIGNEE_PROHIBITED); motor önekleri kod sayılmaz.
  const raised = [...message.matchAll(/\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/gu)]
    .map((m) => m[1]!)
    .filter((c) => !/^(SQLITE|D1|ERR)_/u.test(c) && c.length <= 64);
  return raised[0] ?? 'WRITE_FAILED';
}

export function sqliteImportDb(db: DatabaseSync): ImportDb {
  db.exec('PRAGMA foreign_keys=ON');
  return {
    async all<T>(sql: string, params: readonly SqlValue[] = []) {
      return db.prepare(sql).all(...params) as T[];
    },
    async run(statements) {
      db.exec('BEGIN');
      try {
        for (const s of statements) db.prepare(s.sql).run(...s.params);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw new ImportDbError(errorCode(error));
      }
      return { rowsWritten: null };
    },
  };
}

/** SQL değerini güvenli literal'e çevirir (wrangler --file/--command bağlanmış parametre kabul etmez). */
export function literal(value: SqlValue): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new ImportDbError('NON_INTEGER_LITERAL');
    return String(value);
  }
  if (value.includes('\u0000')) throw new ImportDbError('NUL_IN_LITERAL');
  return `'${value.replaceAll("'", "''")}'`;
}

export function inline(statement: Statement): string {
  let i = 0;
  const sql = statement.sql.replace(/\?/gu, () => {
    if (i >= statement.params.length) throw new ImportDbError('PARAM_COUNT_MISMATCH');
    return literal(statement.params[i++]!);
  });
  if (i !== statement.params.length) throw new ImportDbError('PARAM_COUNT_MISMATCH');
  return sql.trim().replace(/;?$/u, ';');
}

export interface WranglerTarget {
  readonly database: string;
  readonly mode: 'local' | 'remote';
  readonly env?: string;
  readonly config?: string;
  readonly persistTo?: string;
}

export function wranglerImportDb(target: WranglerTarget, cwd = process.cwd()): ImportDb {
  const cli = resolve(cwd, 'node_modules/wrangler/bin/wrangler.js');
  const base = [
    cli,
    'd1',
    'execute',
    target.database,
    target.mode === 'remote' ? '--remote' : '--local',
    ...(target.env ? ['--env', target.env] : []),
    ...(target.config ? ['--config', target.config] : []),
    ...(target.persistTo ? ['--persist-to', target.persistTo] : []),
    '--json',
    ...(target.mode === 'remote' ? ['--yes'] : []),
  ];
  const exec = (extra: string[]) => {
    const child = spawnSync(process.execPath, [...base, ...extra], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    });
    if (child.status !== 0) throw new ImportDbError(errorCode(`${child.stdout}\n${child.stderr}`));
    const start = child.stdout.indexOf('[');
    return JSON.parse(child.stdout.slice(start)) as Array<{
      results?: unknown[];
      meta?: { rows_written?: number };
    }>;
  };
  return {
    async all<T>(sql: string, params: readonly SqlValue[] = []) {
      return exec(['--command', inline({ sql, params })]).flatMap((r) => r.results ?? []) as T[];
    },
    async run(statements) {
      if (!statements.length) return { rowsWritten: 0 };
      const dir = mkdtempSync(join(tmpdir(), 'mayi-import-'));
      try {
        const file = join(dir, 'chunk.sql');
        writeFileSync(file, statements.map(inline).join('\n') + '\n', 'utf8');
        const out = exec(['--file', file]);
        const written = out.reduce((sum, r) => sum + (r.meta?.rows_written ?? 0), 0);
        return {
          rowsWritten: out.some((r) => r.meta?.rows_written !== undefined) ? written : null,
        };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
