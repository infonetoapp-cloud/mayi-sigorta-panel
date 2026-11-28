import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';

export function historicalMigrationHash(path: string): string {
  // Git may check out the historical LF files with CRLF on Windows.
  const sql = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  return createHash('sha256').update(sql).digest('hex');
}

export function expectHistoricalMigrationBlob(path: string, revision: string): void {
  const options = { encoding: 'utf8' as const };
  const committed = execFileSync('git', ['rev-parse', `${revision}:${path}`], options).trim();
  // Apply Git's clean filters so checkout line endings do not change the comparison.
  const working = execFileSync('git', ['hash-object', `--path=${path}`, path], options).trim();
  expect(working, path).toBe(committed);
}

export function writeMigrationEvidence(filename: string, result: unknown): void {
  const directory = 'audit-evidence/ux-review-2026-11-17';
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, filename), JSON.stringify(result, null, 2));
}
