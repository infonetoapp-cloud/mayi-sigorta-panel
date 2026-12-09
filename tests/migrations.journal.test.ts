// O6 — Migration dizini = Drizzle günlüğü + belgelenmiş istisnalar; numaralar sıralı ilerler.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const dir = join(import.meta.dirname, '../db/migrations');
/**
 * Uygulanmış dosyaların adı değiştirilmez. 0042_renewal_internal_note.sql canlıda d1_migrations
 * geçmişinde vardır (B1 tatbikatı, 8 Aralık 2026) ama Drizzle günlüğüne hiç yazılmamıştır.
 */
const DOCUMENTED_EXCEPTIONS = new Set(['0042_renewal_internal_note.sql']);

const files = readdirSync(dir)
  .filter((name) => name.endsWith('.sql'))
  .sort();
const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8')) as {
  entries: Array<{ idx: number; tag: string }>;
};
const tags = journal.entries.map((entry) => `${entry.tag}.sql`);

it('her SQL dosyası günlükte ya da belgelenmiş istisna listesinde', () => {
  expect(files.filter((name) => !tags.includes(name) && !DOCUMENTED_EXCEPTIONS.has(name))).toEqual(
    [],
  );
  expect(tags.filter((tag) => !files.includes(tag))).toEqual([]);
  for (const name of DOCUMENTED_EXCEPTIONS) expect(files).toContain(name);
});

it('günlük sırası ve numaralar boşluksuz; yinelenen numara yalnız istisnada', () => {
  expect(journal.entries.map((entry) => entry.idx)).toEqual(journal.entries.map((_, i) => i));
  const numbers = tags.map((tag) => Number(tag.slice(0, 4)));
  expect(numbers).toEqual(numbers.map((_, i) => i));
  const duplicated = files.filter(
    (name) => files.filter((other) => other.slice(0, 4) === name.slice(0, 4)).length > 1,
  );
  expect(duplicated.filter((name) => !tags.includes(name))).toEqual([...DOCUMENTED_EXCEPTIONS]);
});
