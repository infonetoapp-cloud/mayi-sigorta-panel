// @vitest-environment node
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { restoreMigrationFiles } from '../scripts/recovery/local-restore-proof';
import { rehearsePresence } from '../scripts/recovery/rehearse-presence';

import { rehearseAgency } from '../scripts/recovery/rehearse-agency';
function fixture(deployed = false, version: '0047' | '0048' | '0051' = '0047') {
  const db = new DatabaseSync(':memory:');
  const files = restoreMigrationFiles(version);
  if (deployed) {
    const i = files.indexOf('0042_renewal_internal_note.sql');
    files.splice(i, 2, files[i + 1]!, files[i]!);
  }
  db.exec(
    'CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)',
  );
  for (const f of files) {
    db.exec(readFileSync('db/migrations/' + f, 'utf8'));
    db.prepare('INSERT INTO d1_migrations(name) VALUES(?)').run(f);
  }
  db.prepare('PRAGMA integrity_check').get();
  return db;
}
it.each([true, false])(
  'rehearses 0048 only in memory and removes it again (deployed order %s)',
  async (deployed) => {
    const db = fixture(deployed);
    try {
      const ledger = () => db.prepare('SELECT * FROM d1_migrations ORDER BY id').all();
      const before = ledger();
      expect(before).toHaveLength(49);
      await expect(rehearsePresence(db)).resolves.toMatchObject({
        priorTables: 69,
        rowsExact: true,
        schemaExact: true,
        rolledBack: true,
      });
      expect(ledger()).toEqual(before);
      expect(
        db.prepare("SELECT 1 FROM sqlite_master WHERE name='customer_presence'").get(),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  },
);
it.each([true, false])(
  'validates each agency expansion then rolls all five back (deployed order %s)',
  async (deployed) => {
    const db = fixture(deployed, '0048');
    try {
      db.exec(
        "INSERT INTO agencies(id,status) VALUES('synthetic','PROVISIONING');INSERT INTO insurers(id,agency_id,code,name) VALUES('a','synthetic','ANADOLU','Anadolu Sigorta')",
      );
      const report = await rehearseAgency(db);
      expect(report.priorTables).toBe(71);
      expect(report.results.map((r) => r.version)).toEqual([
        '0049',
        '0050',
        '0051',
        '0052',
        '0053',
        '0054',
      ]);
      expect(report.results.at(-1)?.added.insurers).toBeGreaterThan(0);
      expect(db.prepare('SELECT count(*) n FROM insurers').get()?.n).toBe(1);
      expect(db.prepare('SELECT count(*) n FROM d1_migrations').get()?.n).toBe(50);
      expect(
        db
          .prepare(
            "SELECT 1 FROM pragma_table_info('membership_permissions') WHERE name='finance_approved'",
          )
          .get(),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  },
);
it('rehearses 0052 and 0053 on the current catalog and rolls back without reviving closed products', async () => {
  const db = fixture(true, '0051');
  try {
    db.exec(`
      INSERT INTO agencies(id,status) VALUES('synthetic','PROVISIONING');
      INSERT INTO insurers(id,agency_id,code,name) VALUES ('a','synthetic','AA','Şirket A'),('b','synthetic','BB','Şirket B');
      INSERT INTO insurance_branches(id,agency_id,code,name) VALUES('h','synthetic','HEKIM','Hekim');
      INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name,status)
        VALUES('p','synthetic','a','h','OLD','Eski','INACTIVE');
    `);
    const report = await rehearseAgency(db);
    expect(report.results).toEqual([
      {
        version: '0052',
        added: { insurance_products: 1, d1_migrations: 1 },
        catalog: { insurers: 2, products: 1, missing: 0, inactiveOnly: 1 },
      },
      {
        version: '0053',
        added: { insurance_products: 1, d1_migrations: 2 },
        catalog: { insurers: 2, products: 1, missing: 0, inactiveOnly: 1 },
      },
      {
        version: '0054',
        added: { insurance_products: 1, d1_migrations: 3 },
        catalog: { insurers: 2, products: 1, missing: 0, inactiveOnly: 1 },
      },
    ]);
    expect(report.rolledBack).toBe(true);
    expect(db.prepare('SELECT id,status FROM insurance_products').all()).toEqual([
      { id: 'p', status: 'INACTIVE' },
    ]);
    expect(db.prepare('SELECT count(*) n FROM d1_migrations').get()?.n).toBe(53);
  } finally {
    db.close();
  }
});
it('rejects new rehearsal on an attached database or incomplete source history', async () => {
  const db = fixture(false, '0048');
  try {
    db.exec("ATTACH DATABASE ':memory:' AS other");
    await expect(rehearseAgency(db)).rejects.toThrow('DRILL_MEMORY_REQUIRED');
    db.exec(
      "DETACH DATABASE other;DELETE FROM d1_migrations WHERE name='0048_customer_presence.sql'",
    );
    await expect(rehearseAgency(db)).rejects.toThrow('DRILL_HISTORY_MISMATCH');
  } finally {
    db.close();
  }
});
it('rejects a missing internal note migration even with a matching table shape', async () => {
  const db = fixture();
  try {
    db.exec("DELETE FROM d1_migrations WHERE name='0042_renewal_internal_note.sql'");
    await expect(rehearsePresence(db)).rejects.toThrow('DRILL_HISTORY_MISMATCH');
  } finally {
    db.close();
  }
});
it('rejects schema drift even when the ledger is complete', async () => {
  const db = fixture();
  try {
    db.exec('CREATE TABLE drift(id integer)');
    await expect(rehearsePresence(db)).rejects.toThrow('DRILL_SCHEMA_MISMATCH_0047');
  } finally {
    db.close();
  }
});
it('does not run with attached databases or shadowing temp tables', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("ATTACH DATABASE ':memory:' AS other");
    await expect(rehearsePresence(db)).rejects.toThrow('DRILL_MEMORY_REQUIRED');
    db.exec('DETACH DATABASE other; CREATE TEMP TABLE d1_migrations(name TEXT)');
    await expect(rehearsePresence(db)).rejects.toThrow('DRILL_MEMORY_REQUIRED');
  } finally {
    db.close();
  }
});
