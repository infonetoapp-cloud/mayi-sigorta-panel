// B1 — FK bağımlılık sıralı uzak geri yükleme planı. Sentetik şema ve veri.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  planDependencyOrderedRestore,
  type RestoreStep,
} from '../scripts/recovery/dependency-ordered-restore';

const schema = `
CREATE TABLE "a_child" ("id" text PRIMARY KEY NOT NULL, "parent_id" text NOT NULL REFERENCES "z_parent"("id"));
CREATE TABLE "b_node" ("id" text PRIMARY KEY NOT NULL, "previous_id" text REFERENCES "b_node"("id"));
CREATE TABLE "c_price" ("id" text PRIMARY KEY NOT NULL, "current_revision_id" text NOT NULL REFERENCES "d_revision"("id"));
CREATE TABLE "d_revision" ("id" text PRIMARY KEY NOT NULL, "price_id" text NOT NULL REFERENCES "c_price"("id"));
CREATE TABLE "z_parent" ("id" text PRIMARY KEY NOT NULL);
CREATE TABLE "lonely" ("id" integer PRIMARY KEY AUTOINCREMENT, "v" text);`;

// Dışa aktarım gibi alfabetik: çocuk ebeveynden, sonraki düğüm öncekinden önce gelir.
const data = [
  `INSERT INTO "a_child" ("id","parent_id") VALUES('c1','p1');`,
  `INSERT INTO "b_node" ("id","previous_id") VALUES('n2','n1');`,
  `INSERT INTO "b_node" ("id","previous_id") VALUES('n1',NULL);`,
  `INSERT INTO "c_price" ("id","current_revision_id") VALUES('pr1','rv1');`,
  `INSERT INTO "d_revision" ("id","price_id") VALUES('rv1','pr1');`,
  `INSERT INTO "lonely" ("id","v") VALUES(1,'x');`,
  `INSERT INTO "z_parent" ("id") VALUES('p1');`,
  `DELETE FROM sqlite_sequence;`,
  `INSERT INTO "sqlite_sequence" VALUES('lonely',1);`,
].join('\n');

/** D1 davranışı: dosya adımı ifade ifade anlık FK; toplu adım tek işlemde ertelenmiş FK. */
function apply(steps: readonly RestoreStep[]) {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  db.exec('PRAGMA foreign_keys=ON;');
  for (const step of steps) {
    if (step.kind === 'FILE') for (const sql of step.sql.split('\n')) db.exec(sql);
    else {
      db.exec('BEGIN;');
      db.exec(step.sql);
      db.exec('COMMIT;');
    }
  }
  return db;
}

describe('bağımlılık sıralı geri yükleme planı', () => {
  it('düz alfabetik sıra anlık FK denetiminde başarısız olur (negatif kontrol)', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(schema);
    db.exec('PRAGMA foreign_keys=ON;');
    expect(() => {
      for (const sql of data.split('\n')) db.exec(sql);
    }).toThrow(/FOREIGN KEY/u);
  });

  it('ebeveyni önce yükler; döngü ve kendine başvuru tek ertelemeli toplu adımdadır', () => {
    const steps = planDependencyOrderedRestore(data, schema);
    expect(steps.map((s) => [s.kind, s.tables])).toEqual([
      ['FILE', ['z_parent', 'a_child']],
      ['DEFERRED_BATCH', ['b_node']],
      ['DEFERRED_BATCH', ['c_price', 'd_revision']],
      ['FILE', ['lonely']],
    ]);
    expect(
      steps.every((s) => s.kind === 'FILE' || s.sql.startsWith('PRAGMA defer_foreign_keys=ON;')),
    ).toBe(true);
    expect(steps.reduce((n, s) => n + s.statements, 0)).toBe(9);
    const db = apply(steps);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toHaveLength(0);
    expect(db.prepare('SELECT count(*) AS n FROM b_node').get()?.n).toBe(2);
    expect(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='lonely'").get()?.seq).toBe(1);
  });

  it('ertelemeli birim sınırı aşarsa planı reddeder', () => {
    expect(() => planDependencyOrderedRestore(data, schema, 64)).toThrow('DEFERRED_UNIT_TOO_LARGE');
  });

  it('şemada olmayan tabloya satırı reddeder', () => {
    expect(() =>
      planDependencyOrderedRestore(`INSERT INTO "ghost" ("id") VALUES('g');`, schema),
    ).toThrow('RESTORE_UNKNOWN_TABLE');
  });
});
