import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import miniflare from 'miniflare';
import { z } from 'zod';
import { canonicalizePayload } from '../../src/server/mutations/canonical';
import {
  LOCAL_RESTORE_SCHEMA_VERSION,
  RESTORE_LIMITS,
  restoreMigrationFiles,
} from './local-restore-proof';
import { orderedD1Import, OrderedImportFailure } from './ordered-d1-import';
import { verifyOperationalRecovery } from './operational-data-proof';

// Offline SYNTHETIC proof only: no caller-supplied target, account, remote binding or credentials.
const acceptedSchemas = {
  '0042': {
    last: '0042_shared_customer_visibility.sql',
    historyCount: 43,
    tableCount: 64,
    indexCount: 245,
    triggerCount: 247,
    hash: '3543294fcc612f150b81e96d8eff550502ac049a378b0127d5f94f897279a453',
  },
  '0044': {
    last: '0044_customer_demographics.sql',
    historyCount: 46,
    tableCount: 64,
    indexCount: 247,
    triggerCount: 247,
    hash: '821e67c5f746eeb10e348d65d5ab2483fca7a59292761268d3212853c9623490',
  },
  '0045': {
    last: '0045_import_batches.sql',
    historyCount: 47,
    tableCount: 67,
    indexCount: 255,
    triggerCount: 247,
    hash: '84cafe47ce1d7e09e78bcbdcc81c0d9efc1bb486d0642c18a05a0ade06a97fd4',
  },
  '0046': {
    last: '0046_daily_write_budget.sql',
    historyCount: 48,
    tableCount: 68,
    indexCount: 255,
    triggerCount: 247,
    hash: 'd587f341f9091bb5b66c5eb8cc86f37caacea6697fe6b50f3eda9a1723d46510',
  },
  '0047': {
    last: '0047_customer_search_terms.sql',
    historyCount: 49,
    tableCount: 69,
    indexCount: 256,
    triggerCount: 249,
    hash: '378d43c19a81fc575b20e85793c6ef799c3d0090b5d6251809786ec4b48c214b',
  },
  '0054': {
    last: '0054_customer_name_search.sql',
    historyCount: 56,
    tableCount: 71,
    indexCount: 263,
    triggerCount: 252,
    hash: 'bd56017585de31ef796b2122c0096a40274551b3c9c6bbb289d2750b329190bf',
  },
  '0053': {
    last: '0053_staff_collections.sql',
    historyCount: 55,
    tableCount: 70,
    indexCount: 262,
    triggerCount: 251,
    hash: '3926fb93464fefd0a54c98ae07d241d97b136ae6982455a27711b80177b42b31',
  },
  '0052': {
    last: '0052_branch_coverage.sql',
    historyCount: 54,
    tableCount: 70,
    indexCount: 262,
    triggerCount: 251,
    hash: '3926fb93464fefd0a54c98ae07d241d97b136ae6982455a27711b80177b42b31',
  },
  '0051': {
    last: '0051_finance_tracking.sql',
    historyCount: 53,
    tableCount: 70,
    indexCount: 262,
    triggerCount: 251,
    hash: '3926fb93464fefd0a54c98ae07d241d97b136ae6982455a27711b80177b42b31',
  },
  '0050': {
    last: '0050_external_tracking.sql',
    historyCount: 52,
    tableCount: 70,
    indexCount: 259,
    triggerCount: 251,
    hash: '2043baa12310590b026b7e00c23685c63d1c884c97ee3680a9d679281b864359',
  },
  '0049': {
    last: '0049_insurer_branch_catalog.sql',
    historyCount: 51,
    tableCount: 70,
    indexCount: 257,
    triggerCount: 249,
    hash: 'a0e60f9e2143c3310602ece96c1a57bb5babe5abddeaa7b7b7c0a668adea5b65',
  },
  '0048': {
    last: '0048_customer_presence.sql',
    historyCount: 50,
    tableCount: 70,
    indexCount: 257,
    triggerCount: 249,
    hash: 'a0e60f9e2143c3310602ece96c1a57bb5babe5abddeaa7b7b7c0a668adea5b65',
  },
} as const;
const currentSchema = acceptedSchemas[LOCAL_RESTORE_SCHEMA_VERSION];
type AuthSchemaVersion = keyof typeof acceptedSchemas;
export const AUTH_RESTORE_SCHEMA_HASH = currentSchema.hash;
export const restoreSchemaFingerprint = (version: AuthSchemaVersion) =>
  acceptedSchemas[version].hash;
const SOURCE_ID = 'synthetic-local-auth-source';
const ISO = '2026-09-01T00:00:00.000Z';
export const SYNTHETIC_AUTH_TIME = Date.parse(ISO);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const lexical = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const identifier = z.string().regex(/^[a-z][a-z0-9_]*$/);
const scalar = z.union([z.string(), z.number().int().safe(), z.null()]);
const definition = z.strictObject({
  type: z.enum(['table', 'index', 'trigger', 'view']),
  name: z.string(),
  tbl_name: z.string(),
  sql: z.string().nullable(),
});
const artifactSchema = z.strictObject({
  format: z.literal('mayi-synthetic-auth-export-v1'),
  sourceId: z.literal(SOURCE_ID),
  schema: z.array(definition).max(1000),
  data: z.record(identifier, z.array(z.record(identifier, scalar)).max(1000)),
});
type Artifact = z.infer<typeof artifactSchema>;
export type AuthBackupArtifact = Artifact;
const manifestBase = z.strictObject({
  format: z.literal('mayi-local-auth-manifest-v1'),
  classification: z.literal('SYNTHETIC/LOCAL'),
  createdBy: z.literal('local-auth-restore-proof'),
  sourceId: z.literal(SOURCE_ID),
  appVersion: z.literal('0.1.0'),
  createdAt: z.literal(ISO),
  bookmark: z.literal('synthetic-paused-native-export'),
  schemaHash: digest,
  rowCounts: z.record(identifier, z.number().int().nonnegative()),
  fingerprints: z.record(identifier, digest),
  artifactSha256: digest,
  completion: z.literal('COMPLETE'),
});
function manifestForSchema<Version extends AuthSchemaVersion>(version: Version) {
  const schema = acceptedSchemas[version];
  return manifestBase.extend({
    schemaVersion: z.literal(version),
    highestMigration: z.literal(schema.last),
    history: z
      .array(z.strictObject({ id: z.number().int(), name: z.string(), sourceSha256: digest }))
      .length(schema.historyCount),
    counts: z.strictObject({
      table: z.literal(schema.tableCount),
      index: z.literal(schema.indexCount),
      trigger: z.literal(schema.triggerCount),
      view: z.literal(3),
    }),
  });
}
const manifestSchema = z.discriminatedUnion('schemaVersion', [
  manifestForSchema('0042'),
  manifestForSchema('0044'),
  manifestForSchema('0045'),
  manifestForSchema('0046'),
  manifestForSchema('0047'),
  manifestForSchema('0048'),
  manifestForSchema('0049'),
  manifestForSchema('0053'),
  manifestForSchema(LOCAL_RESTORE_SCHEMA_VERSION),
]);
export type AuthRestoreManifest = z.infer<typeof manifestSchema>;
export interface SyntheticAuthBackup {
  artifactJson: string;
  manifest: AuthRestoreManifest;
  manifestSha256: string;
}
const SCHEMA_SQL =
  "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name<>'sqlite_sequence' ORDER BY type,name";
const migrations = (version: AuthSchemaVersion) =>
  restoreMigrationFiles(version).map((name, i) => ({
    id: i + 1,
    name,
    sourceSha256: sha(readFileSync(resolve('db/migrations', name), 'utf8')),
  }));

// Same narrowly scoped lexical canonicalization as the accepted transport-equivalence proof:
// whitespace/comments and SELECT (CASE ... END) grouping only; identifiers/literals retained.
function sqlTokens(sql: string) {
  const ts =
    sql
      .match(
        /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_][A-Za-z_0-9]*|\S/g,
      )
      ?.filter((t) => !t.startsWith('--') && !t.startsWith('/*')) ?? [];
  const remove = new Set<number>();
  for (let i = 0; i < ts.length; i++) {
    if (
      ts[i]!.toUpperCase() !== 'SELECT' ||
      ts[i + 1] !== '(' ||
      ts[i + 2]?.toUpperCase() !== 'CASE'
    )
      continue;
    let depth = 1,
      j = i + 3;
    for (; j < ts.length; j++) {
      if (ts[j]!.toUpperCase() === 'CASE') depth++;
      else if (ts[j]!.toUpperCase() === 'END' && --depth === 0) break;
    }
    if (ts[j + 1] === ')') {
      remove.add(i + 1);
      remove.add(j + 1);
    }
  }
  return ts.filter((_, i) => !remove.has(i));
}
export function authSchemaHash(schema: Artifact['schema']) {
  const rows = schema
    .filter((r) => r.tbl_name !== 'd1_migrations')
    .map((r) => [r.type, r.name, r.tbl_name, r.sql === null ? null : sqlTokens(r.sql)] as const);
  rows.sort((a, b) => lexical(a[0], b[0]) || lexical(a[1], b[1]));
  return sha(JSON.stringify(rows));
}
function referenceSchema(version: AuthSchemaVersion) {
  const ref = new DatabaseSync(':memory:');
  try {
    for (const name of restoreMigrationFiles(version)) {
      ref.exec(readFileSync(resolve('db/migrations', name), 'utf8'));
    }
    // Exact installed official runner ledger; it is recovery history, not an application migration.
    ref.exec(
      'CREATE TABLE IF NOT EXISTS "d1_migrations"(\n\t\tid         INTEGER PRIMARY KEY AUTOINCREMENT,\n\t\tname       TEXT UNIQUE,\n\t\tapplied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL\n);',
    );
    return ref.prepare(SCHEMA_SQL).all() as Artifact['schema'];
  } finally {
    ref.close();
  }
}
function orderedRows(rows: Artifact['data'][string]) {
  return rows
    .map((row) => JSON.parse(canonicalizePayload(row)) as typeof row)
    .sort((a, b) => lexical(canonicalizePayload(a), canonicalizePayload(b)));
}
function encode(artifact: Artifact) {
  const data: Artifact['data'] = {};
  for (const name of Object.keys(artifact.data).sort())
    data[name] = orderedRows(artifact.data[name]!);
  return JSON.stringify({
    format: artifact.format,
    sourceId: artifact.sourceId,
    schema: [...artifact.schema].sort((a, b) => lexical(a.type, b.type) || lexical(a.name, b.name)),
    data,
  });
}
function summary(artifact: Artifact) {
  const rowCounts: Record<string, number> = {},
    fingerprints: Record<string, string> = {};
  for (const name of Object.keys(artifact.data).sort()) {
    rowCounts[name] = artifact.data[name]!.length;
    fingerprints[name] = sha(JSON.stringify(orderedRows(artifact.data[name]!)));
  }
  return { rowCounts, fingerprints };
}
function assert(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Error(code);
}
function manifestFor(artifact: Artifact, artifactJson: string): AuthRestoreManifest {
  return {
    format: 'mayi-local-auth-manifest-v1',
    classification: 'SYNTHETIC/LOCAL',
    createdBy: 'local-auth-restore-proof',
    sourceId: SOURCE_ID,
    appVersion: '0.1.0',
    createdAt: ISO,
    bookmark: 'synthetic-paused-native-export',
    schemaVersion: LOCAL_RESTORE_SCHEMA_VERSION,
    highestMigration: currentSchema.last,
    history: migrations(LOCAL_RESTORE_SCHEMA_VERSION),
    counts: {
      table: currentSchema.tableCount,
      index: currentSchema.indexCount,
      trigger: currentSchema.triggerCount,
      view: 3,
    },
    schemaHash: authSchemaHash(artifact.schema),
    ...summary(artifact),
    artifactSha256: sha(artifactJson),
    completion: 'COMPLETE',
  };
}
const literal = (v: z.infer<typeof scalar>) =>
  v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replaceAll("'", "''")}'`;
function sqlFor(artifact: Artifact) {
  const sql = ['PRAGMA defer_foreign_keys=ON;'];
  for (const kind of ['table', 'index'] as const)
    for (const row of artifact.schema.filter((r) => r.type === kind && r.sql !== null))
      sql.push(`${row.sql};`);
  for (const [table, rows] of Object.entries(artifact.data))
    for (const row of rows) {
      assert(
        identifier.safeParse(table).success &&
          Object.keys(row).every((k) => identifier.safeParse(k).success),
        'EXPORT_FIELD_INVALID',
      );
      sql.push(
        `INSERT INTO "${table}" (${Object.keys(row)
          .map((k) => `"${k}"`)
          .join(',')}) VALUES(${Object.values(row).map(literal).join(',')});`,
      );
    }
  for (const row of artifact.schema.filter((r) => r.type === 'trigger' || r.type === 'view'))
    sql.push(`${row.sql};`);
  return sql.join('\n');
}
function localCommand(directory: string, args: string[]) {
  // Closed local-only CLI, temp cwd/config; do not inherit any Cloudflare credential.
  assert(!args.includes('--remote'), 'REMOTE_FORBIDDEN');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('CLOUDFLARE_')),
  );
  const persistence =
    args[1] === 'export' ? [] : ['--persist-to', join(directory, '.wrangler', 'state')];
  const result = spawnSync(
    process.execPath,
    [
      resolve('node_modules/wrangler/bin/wrangler.js'),
      ...args,
      '--local',
      '--config',
      join(directory, 'local.json'),
      ...persistence,
    ],
    {
      cwd: directory,
      encoding: 'utf8',
      timeout: 120000,
      env: {
        ...env,
        CI: 'true',
        WRANGLER_SEND_METRICS: 'false',
        CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false',
        WRANGLER_LOG_PATH: join(directory, 'logs'),
      },
    },
  );
  assert(result.status === 0, 'LOCAL_D1_COMMAND_FAILED');
}
async function openLocal(directory: string) {
  const { Miniflare, convertV4MiniflareOptions } = miniflare;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {}',
      cf: false,
      d1Databases: { DB: '00000000-0000-4000-8000-000000000321' },
      resourcePersistencePath: join(directory, '.wrangler', 'state', 'v3'),
    }),
  );
  try {
    return { db: await mf.getD1Database('DB'), dispose: () => mf.dispose() };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}
function directoryFor(role: 'source' | 'target') {
  const directory = mkdtempSync(join(tmpdir(), `mayi-auth-${role}-`));
  writeFileSync(
    join(directory, 'local.json'),
    JSON.stringify({
      name: `synthetic-auth-${role}`,
      compatibility_date: '2026-09-01',
      d1_databases: [
        {
          binding: 'DB',
          database_name: `synthetic-${role}`,
          database_id: '00000000-0000-4000-8000-000000000321',
          migrations_dir: resolve('db/migrations'),
        },
      ],
    }),
  );
  return directory;
}
async function readArtifact(db: D1Database): Promise<Artifact> {
  const schema = (await db.prepare(SCHEMA_SQL).all()).results as Artifact['schema'];
  const data: Artifact['data'] = {};
  for (const row of schema.filter((r) => r.type === 'table')) {
    assert(identifier.safeParse(row.name).success, 'TABLE_INVALID');
    data[row.name] = orderedRows(
      (await db.prepare(`SELECT * FROM "${row.name}"`).all()).results as Artifact['data'][string],
    );
  }
  return { format: 'mayi-synthetic-auth-export-v1', sourceId: SOURCE_ID, schema, data };
}
async function seed(db: D1Database) {
  const n = SYNTHETIC_AUTH_TIME;
  await db.prepare('UPDATE d1_migrations SET applied_at=?').bind(ISO).run();
  await db
    .prepare(
      "INSERT INTO agencies(id,status,created_at,updated_at) VALUES('synthetic-auth-agency','PROVISIONING',?,?)",
    )
    .bind(ISO, ISO)
    .run();
  for (const [id, type, temp] of [
    ['temporary', 'OWNER', true],
    ['permanent', 'MEMBER', false],
  ] as const) {
    await db
      .prepare('INSERT INTO users(id,status,created_at,updated_at) VALUES(?,?,?,?)')
      .bind(`synthetic-${id}`, 'ACTIVE', ISO, ISO)
      .run();
    await db
      .prepare(
        "INSERT INTO auth_identities(id,user_id,issuer,subject,verified_email,email_provenance,bound_at,created_at,updated_at) VALUES(?,?,'urn:mayisigorta:local-auth:v1',?,?,'OWNER_PROVISIONED',?,?,?)",
      )
      .bind(
        `synthetic-identity-${id}`,
        `synthetic-${id}`,
        `synthetic-subject-${id}`,
        `${id}@example.invalid`,
        ISO,
        ISO,
        ISO,
      )
      .run();
    await db
      .prepare(
        "INSERT INTO agency_memberships(id,agency_id,user_id,type,status,permission_version,invitation_email,invitation_expires_at,created_at,updated_at) VALUES(?,'synthetic-auth-agency',?,?,'INVITED',2,?,'2099-01-01T00:00:00.000Z',?,?)",
      )
      .bind(
        `synthetic-membership-${id}`,
        `synthetic-${id}`,
        type,
        `${id}@example.invalid`,
        ISO,
        ISO,
      )
      .run();
    await db
      .prepare(
        "UPDATE agency_memberships SET status='ACTIVE',activated_at=?,version=2,permission_version=3 WHERE id=?",
      )
      .bind(ISO, `synthetic-membership-${id}`)
      .run();
    await db
      .prepare(
        'INSERT INTO local_credentials(user_id,identity_id,login_email,verifier,credential_version,must_change_password,temporary_expires_at,updated_at) VALUES(?,?,?,?,7,?,?,?)',
      )
      .bind(
        `synthetic-${id}`,
        `synthetic-identity-${id}`,
        `${id}@example.invalid`,
        `synthetic-verifier-${id}`,
        temp ? 1 : 0,
        temp ? n + 86400000 : null,
        n,
      )
      .run();
    if (type === 'OWNER')
      await db
        .prepare(
          "UPDATE agencies SET status='ACTIVE',bootstrap_completed_at=?,activated_at=?,version=2 WHERE id='synthetic-auth-agency'",
        )
        .bind(ISO, ISO)
        .run();
  }
  for (const [id, kind, hash, revoked] of [
    ['temporary', 'ACTIVATION', 'a', false],
    ['permanent', 'NORMAL', 'b', false],
    ['permanent', 'NORMAL', 'c', true],
  ] as const) {
    await db
      .prepare(
        'INSERT INTO local_sessions(token_hash,user_id,identity_id,membership_id,credential_version,permission_version,kind,created_at,expires_at,last_seen_at,recent_password_at,revoked_at) VALUES(?,?,?,?,7,3,?,?,?,?,?,?)',
      )
      .bind(
        hash.repeat(64),
        `synthetic-${id}`,
        `synthetic-identity-${id}`,
        `synthetic-membership-${id}`,
        kind,
        n,
        n + (kind === 'ACTIVATION' ? 900000 : 43200000),
        n,
        kind === 'NORMAL' ? n : null,
        revoked ? n + 1 : null,
      )
      .run();
  }
  for (const [id, action, target] of [
    ['provision', 'provision-agency', 'synthetic-auth-agency'],
    ['bootstrap', 'bootstrap', 'synthetic-temporary'],
  ] as const) {
    await db
      .prepare(
        "INSERT INTO system_audit_events(id,agency_id,system_actor_code,action,target_type,target_id,correlation_id,idempotency_key,outcome,reason_code,metadata_json,created_at) VALUES(?,'synthetic-auth-agency','LOCAL_AUTH_OPERATOR',?,'synthetic-auth',?,?,?,'SUCCESS','OPERATOR_CONFIRMED','{}',?)",
      )
      .bind(
        `synthetic-audit-${id}`,
        `auth.admin.${action}`,
        target,
        `synthetic-correlation-${id}`,
        `synthetic-key-${id}`,
        ISO,
      )
      .run();
  }
  await db
    .prepare(
      "INSERT INTO credential_operation_receipts(id,actor_user_id,agency_id,operation_key,fingerprint,actor_membership_id,safe_response_json,target_user_id,created_at) VALUES('synthetic-receipt','synthetic-temporary','synthetic-auth-agency','synthetic-operation',?,'synthetic-membership-temporary','{}','synthetic-permanent',?)",
    )
    .bind('d'.repeat(64), n)
    .run();
}
async function seedOperationalState(db: D1Database) {
  const agency = 'synthetic-auth-agency',
    customer = 'synthetic-customer';
  const noteId = '11111111-1111-4111-8111-111111111111';
  const content = 'Sentetik müşteri notu.\nİkinci satır: “alıntı”.';
  await db
    .prepare(
      "UPDATE users SET display_name='Sentetik İlk Ad',version=version+1,updated_at=? WHERE id='synthetic-permanent'",
    )
    .bind(ISO)
    .run();
  await db.batch([
    db
      .prepare(
        "INSERT INTO customers(id,agency_id,type,display_name,first_name,last_name,assignee_membership_id,created_at,updated_at,birth_date,reference_membership_id,reference_name,reference_search_key) VALUES(?,?,'INDIVIDUAL','Synthetic','Syn','Thetic','synthetic-membership-temporary',?,?,'1990-02-28','synthetic-membership-permanent','Sentetik İlk Ad','sentetik ilk ad')",
      )
      .bind(customer, agency, ISO, ISO),
    db
      .prepare(
        "INSERT INTO insurers(id,agency_id,code,name,created_at,updated_at) VALUES('synthetic-insurer',?,'SYN','Synthetic',?,?)",
      )
      .bind(agency, ISO, ISO),
    db
      .prepare(
        "INSERT INTO insurance_branches(id,agency_id,code,name,data_classification,created_at,updated_at) VALUES('synthetic-branch',?,'SYN','Synthetic','GENERAL',?,?)",
      )
      .bind(agency, ISO, ISO),
    db
      .prepare(
        "INSERT INTO insurance_products(id,agency_id,insurer_id,branch_id,code,name,created_at,updated_at) VALUES('synthetic-product',?,'synthetic-insurer','synthetic-branch','SYN','Synthetic',?,?)",
      )
      .bind(agency, ISO, ISO),
    db
      .prepare(
        "INSERT INTO payment_methods(id,agency_id,code,name,supports_installments,max_installments,created_at,updated_at) VALUES('synthetic-payment',?,'SYN','Synthetic',0,12,?,?)",
      )
      .bind(agency, ISO, ISO),
    db
      .prepare(
        "INSERT INTO operation_receipts(id,agency_id,actor_user_id,actor_membership_id,action,idempotency_key,payload_fingerprint,status,response_status,response_body,created_at,updated_at) VALUES('synthetic-note-receipt',?,'synthetic-permanent','synthetic-membership-permanent','customer.note.create','synthetic-note-key',?,'COMPLETED',201,?,?,?)",
      )
      .bind(
        agency,
        sha(canonicalizePayload({ action: 'customer.note.create', customerId: customer, content })),
        JSON.stringify({ id: noteId }),
        ISO,
        ISO,
      ),
    db
      .prepare(
        "INSERT INTO customer_notes(id,agency_id,customer_id,content,author_user_id,author_membership_id,author_name,operation_receipt_id,created_at) VALUES(?,?,?,?,'synthetic-permanent','synthetic-membership-permanent','Sentetik İlk Ad','synthetic-note-receipt',?)",
      )
      .bind(noteId, agency, customer, content, ISO),
    db
      .prepare(
        "INSERT INTO audit_events(id,agency_id,actor_user_id,actor_membership_id,action,target_type,target_id,correlation_id,idempotency_key,outcome,metadata_json,created_at) VALUES('synthetic-note-audit',?,'synthetic-permanent','synthetic-membership-permanent','customer.note.created','customer_notes',?,'synthetic-note-correlation','synthetic-note-key','SUCCESS',?,?)",
      )
      .bind(
        agency,
        noteId,
        JSON.stringify({ customerId: customer, changedFields: ['content'] }),
        ISO,
      ),
  ]);
  await db
    .prepare(
      "UPDATE users SET display_name='Sonraki Ad',version=version+1,updated_at=? WHERE id='synthetic-permanent'",
    )
    .bind(ISO)
    .run();
  for (let i = 0; i < 6; i++) {
    const suffix = String(i).padStart(2, '0'),
      policy = `synthetic-policy-${suffix}`,
      renewal = `synthetic-renewal-${suffix}`;
    await db
      .prepare(
        "INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency,created_at,updated_at) VALUES(?,?,?,'synthetic-insurer','synthetic-product','synthetic-branch','synthetic-payment','synthetic-membership-temporary',?,?,'2026-01-01','2026-09-15',10000,'TRY',?,?)",
      )
      .bind(policy, agency, customer, policy, policy, ISO, ISO)
      .run();
    if (i === 0) {
      const details = {
        plate: '34 SYN 001',
        brand: 'Sentetik',
        model: 'İlk model',
        modelYear: 2020,
        vin: null,
        engineNumber: '000123',
        registrationSerial: null,
      };
      await db
        .prepare(
          'INSERT INTO customer_vehicles(id,agency_id,customer_id,details_json,normalized_plate,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
        )
        .bind('synthetic-vehicle', agency, customer, JSON.stringify(details), '34SYN001', ISO, ISO)
        .run();
      await db
        .prepare(
          'INSERT INTO policy_vehicle_snapshots(policy_id,agency_id,customer_id,vehicle_id,vehicle_version,details_json,created_at,updated_at) VALUES(?,?,?,?,1,?,?,?)',
        )
        .bind(policy, agency, customer, 'synthetic-vehicle', JSON.stringify(details), ISO, ISO)
        .run();
      await db
        .prepare('UPDATE customer_vehicles SET details_json=?,version=2 WHERE id=?')
        .bind(JSON.stringify({ ...details, model: 'Güncel model' }), 'synthetic-vehicle')
        .run();
      await db
        .prepare(
          'INSERT INTO customer_vehicles(id,agency_id,customer_id,details_json,normalized_plate,created_at,updated_at) VALUES(?,?,?,?,NULL,?,?)',
        )
        .bind(
          'synthetic-empty-vehicle',
          agency,
          customer,
          JSON.stringify({
            ...details,
            plate: null,
            brand: null,
            model: null,
            modelYear: null,
            engineNumber: null,
          }),
          ISO,
          ISO,
        )
        .run();
    }
    if (i >= 4) continue;
    await db.batch([
      db
        .prepare(
          "INSERT INTO renewal_opportunities(id,agency_id,expiring_policy_id,assignee_membership_id,created_at,updated_at) VALUES(?,?,?,'synthetic-membership-temporary',?,?)",
        )
        .bind(renewal, agency, policy, ISO, ISO),
      db
        .prepare(
          "INSERT INTO renewal_state_history(id,agency_id,renewal_id,from_state,to_state,actor_kind,reason_code,created_at) VALUES(?,?,?,NULL,'CONTACT_PENDING','SYSTEM','POLICY_EXPIRING',?)",
        )
        .bind(`synthetic-history-${suffix}`, agency, renewal, ISO),
      db
        .prepare(
          "INSERT INTO tasks(id,agency_id,customer_id,renewal_id,kind,title,due_at,assignee_membership_id,actor_kind,created_at,updated_at) VALUES(?,?,?,?,'RENEWAL_FOLLOWUP','Synthetic','2026-09-01T06:00:00.000Z','synthetic-membership-temporary','SYSTEM',?,?)",
        )
        .bind(`synthetic-task-${suffix}`, agency, customer, renewal, ISO, ISO),
      db
        .prepare(
          "INSERT INTO system_audit_events(id,agency_id,system_actor_code,action,target_type,target_id,correlation_id,idempotency_key,outcome,reason_code,metadata_json,created_at) VALUES(?,?,'renewal-generation','renewal.generate','renewal_opportunities',?,'synthetic-generation',?,'SUCCESS','POLICY_EXPIRING','{}',?)",
        )
        .bind(`synthetic-generation-${suffix}`, agency, renewal, `renewal-policy:${policy}`, ISO),
    ]);
  }
  await db
    .prepare(
      "INSERT INTO renewal_generation_cursors(agency_id,last_successful_local_date,continuation_json,last_attempt_order,version,updated_at) VALUES(?,'2026-08-31',?,7,3,?)",
    )
    .bind(
      agency,
      JSON.stringify({
        through: '2026-09-01',
        lowerDate: '2026-08-31',
        upperDate: '2026-10-01',
        timezone: 'Europe/Istanbul',
        windowDays: 30,
        key: { endDate: '2026-09-15', policyId: 'synthetic-policy-03' },
      }),
      ISO,
    )
    .run();
}

/** Optional explicit test-only seed remains confined to the freshly created local source. */
export async function createSyntheticAuthBackup(
  seedLocal?: (db: D1Database) => Promise<void>,
  afterSeedLocal?: (db: D1Database) => Promise<void>,
) {
  const directory = directoryFor('source');
  let platform: Awaited<ReturnType<typeof openLocal>> | undefined;
  try {
    localCommand(directory, ['d1', 'migrations', 'apply', 'DB']);
    platform = await openLocal(directory);
    if (seedLocal) await seedLocal(platform.db);
    else {
      await seed(platform.db);
      await seedOperationalState(platform.db);
    }
    await afterSeedLocal?.(platform.db);
    // Source is offline/quiescent. Native export is the consistent snapshot boundary, not row-by-row live reads.
    await platform.dispose();
    platform = undefined;
    const start = performance.now(),
      dump = join(directory, 'native.sql');
    localCommand(directory, ['d1', 'export', 'DB', '--output', dump]);
    const native = readFileSync(dump, 'utf8');

    const decoded = new DatabaseSync(':memory:', {
      enableForeignKeyConstraints: false,
      allowExtension: false,
    });
    let artifact: Artifact;
    try {
      decoded.exec(orderedD1Import(native));
      const schema = decoded.prepare(SCHEMA_SQL).all() as Artifact['schema'];
      const data: Artifact['data'] = {};
      for (const row of schema.filter((r) => r.type === 'table'))
        data[row.name] = orderedRows(
          decoded.prepare(`SELECT * FROM "${row.name}"`).all() as Artifact['data'][string],
        );
      artifact = { format: 'mayi-synthetic-auth-export-v1', sourceId: SOURCE_ID, schema, data };
    } finally {
      decoded.close();
    }
    const artifactJson = encode(artifact),
      manifest = manifestFor(artifact, artifactJson);
    const backup = { artifactJson, manifest, manifestSha256: sha(canonicalizePayload(manifest)) };
    const exportElapsedMs = performance.now() - start;
    platform = await openLocal(directory);
    assert(encode(await readArtifact(platform.db)) === artifactJson, 'SOURCE_EXPORT_MISMATCH');
    const source = platform;
    return {
      backup,
      // SYNTHETIC bytes only, retained for same-source native transport regression.
      nativeExportSql: native,
      db: source.db,
      exportElapsedMs,
      async dispose() {
        await source.dispose();
        rmSync(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await platform?.dispose();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
export async function restoreSyntheticAuthBackup(input: SyntheticAuthBackup) {
  const verificationStart = performance.now();
  input = z
    .strictObject({
      artifactJson: z.string().max(RESTORE_LIMITS.exportBytes),
      manifest: manifestSchema,
      manifestSha256: digest,
    })
    .parse(input);
  const manifest = manifestSchema.parse(input.manifest);
  assert(sha(canonicalizePayload(manifest)) === input.manifestSha256, 'MANIFEST_HASH_MISMATCH');
  assert(Buffer.byteLength(input.artifactJson) <= RESTORE_LIMITS.exportBytes, 'EXPORT_LIMIT');
  assert(sha(input.artifactJson) === manifest.artifactSha256, 'ARTIFACT_HASH_MISMATCH');
  const artifact = artifactSchema.parse(JSON.parse(input.artifactJson));
  assert(encode(artifact) === input.artifactJson, 'EXPORT_NOT_CANONICAL');
  const reference = referenceSchema(manifest.schemaVersion);
  const expectedSchemaHash = acceptedSchemas[manifest.schemaVersion].hash;
  assert(authSchemaHash(reference) === expectedSchemaHash, 'LOCAL_REFERENCE_DRIFT');
  assert(
    authSchemaHash(artifact.schema) === expectedSchemaHash &&
      manifest.schemaHash === expectedSchemaHash,
    'SCHEMA_MISMATCH',
  );
  const schemaIdentity = (rows: Artifact['schema']) =>
    JSON.stringify(
      rows.map((r) => [r.type, r.name, r.tbl_name, r.sql === null ? null : sqlTokens(r.sql)]),
    );
  assert(schemaIdentity(artifact.schema) === schemaIdentity(reference), 'SCHEMA_MISMATCH');
  const migrationHistory = migrations(manifest.schemaVersion);
  assert(
    canonicalizePayload(manifest.history) === canonicalizePayload(migrationHistory),
    'MIGRATION_HISTORY_MISMATCH',
  );
  const ledger = artifact.data.d1_migrations;
  assert(
    ledger &&
      canonicalizePayload(
        ledger.map((r) => ({ id: r.id, name: r.name })).sort((a, b) => Number(a.id) - Number(b.id)),
      ) === canonicalizePayload(migrationHistory.map(({ id, name }) => ({ id, name }))),
    'MIGRATION_HISTORY_MISMATCH',
  );
  const expectedTables = reference
    .filter((r) => r.type === 'table')
    .map((r) => r.name)
    .sort();
  assert(
    JSON.stringify(Object.keys(artifact.data).sort()) === JSON.stringify(expectedTables),
    'TABLE_SET_MISMATCH',
  );
  const totals = { table: 0, index: 0, trigger: 0, view: 0 };
  for (const row of artifact.schema) if (row.tbl_name !== 'd1_migrations') totals[row.type]++;
  assert(
    canonicalizePayload(totals) === canonicalizePayload(manifest.counts),
    'SCHEMA_COUNTS_MISMATCH',
  );
  const actual = summary(artifact);
  assert(
    canonicalizePayload(actual.rowCounts) === canonicalizePayload(manifest.rowCounts) &&
      canonicalizePayload(actual.fingerprints) === canonicalizePayload(manifest.fingerprints),
    'DATA_FINGERPRINT_MISMATCH',
  );
  let sql: string;
  try {
    sql = orderedD1Import(sqlFor(artifact));
  } catch (error) {
    // Preserve this accepted synthetic harness's error contract while the shared
    // decoder now detects FK violations earlier, before any target is created.
    if (error instanceof OrderedImportFailure && error.message === 'FOREIGN_KEY_INVALID')
      throw new Error('DB_FK_FAILED', { cause: error });
    throw error;
  }
  const pre = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  try {
    pre.exec(sql);
    assert(pre.prepare('PRAGMA foreign_key_check').all().length === 0, 'DB_FK_FAILED');
    // Restoring before triggers is necessary for faithful historical state; validate local auth bindings retrospectively.
    assert(
      pre
        .prepare(
          "SELECT c.user_id FROM local_credentials c JOIN auth_identities i ON i.id=c.identity_id WHERE c.user_id<>i.user_id OR i.issuer<>'urn:mayisigorta:local-auth:v1' OR i.email_provenance<>'OWNER_PROVISIONED' OR c.login_email<>i.verified_email",
        )
        .all().length === 0,
      'AUTH_RELATION_MISMATCH',
    );
    assert(
      pre
        .prepare(
          "SELECT s.token_hash FROM local_sessions s WHERE NOT EXISTS(SELECT 1 FROM local_credentials c JOIN agency_memberships m ON m.id=s.membership_id JOIN auth_identities i ON i.id=c.identity_id AND i.user_id=c.user_id JOIN users u ON u.id=c.user_id JOIN agencies a ON a.id=m.agency_id WHERE c.user_id=s.user_id AND c.identity_id=s.identity_id AND m.user_id=s.user_id AND (s.revoked_at IS NOT NULL OR (s.credential_version=c.credential_version AND s.permission_version=m.permission_version AND c.login_enabled=1 AND i.status='ACTIVE' AND u.status='ACTIVE' AND m.status='ACTIVE' AND a.status='ACTIVE' AND ((s.kind='NORMAL' AND c.must_change_password=0) OR (s.kind='ACTIVATION' AND c.must_change_password=1 AND c.temporary_expires_at>s.created_at AND s.expires_at<=c.temporary_expires_at)))))",
        )
        .all().length === 0,
      'AUTH_RELATION_MISMATCH',
    );
    assert(
      pre
        .prepare(
          'SELECT r.id FROM credential_operation_receipts r WHERE r.actor_membership_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM agency_memberships m WHERE m.id=r.actor_membership_id AND m.user_id=r.actor_user_id AND m.agency_id=r.agency_id)',
        )
        .all().length === 0,
      'AUTH_RELATION_MISMATCH',
    );
    // Every principal in this populated synthetic F-27 proof needs its complete local graph.
    assert(
      pre
        .prepare(
          'SELECT u.id FROM users u WHERE NOT EXISTS(SELECT 1 FROM local_credentials c JOIN auth_identities i ON i.id=c.identity_id JOIN agency_memberships m ON m.user_id=u.id WHERE c.user_id=u.id AND i.user_id=u.id)',
        )
        .all().length === 0,
      'AUTH_RELATION_MISMATCH',
    );
    await verifyOperationalRecovery((sql) => pre.prepare(sql).all());
  } finally {
    pre.close();
  }
  const preverificationMs = performance.now() - verificationStart;
  const directory = directoryFor('target');
  let platform: Awaited<ReturnType<typeof openLocal>> | undefined;
  try {
    const path = join(directory, 'restore.sql');
    writeFileSync(path, sql);
    const restoreStart = performance.now();
    localCommand(directory, ['d1', 'execute', 'DB', '--file', path, '--yes']);
    platform = await openLocal(directory);
    const restoreElapsedMs = performance.now() - restoreStart;
    const verifyStart = performance.now(),
      restored = await readArtifact(platform.db);
    assert(encode(restored) === input.artifactJson, 'RESTORED_STATE_MISMATCH');
    const foreignKeys = (await platform.db.prepare('PRAGMA foreign_key_check').all()).results;
    assert(foreignKeys.length === 0, 'DB_FK_FAILED');
    const report = {
      code: 'VERIFIED_SEALED' as const,
      publication: 'SEALED_EXTERNAL_CONTROL_PLANE_PENDING' as const,
      schemaHash: authSchemaHash(restored.schema),
      fingerprints: summary(restored).fingerprints,
      foreignKeys: foreignKeys.length,
      restoreElapsedMs,
      verificationElapsedMs: preverificationMs + performance.now() - verifyStart,
      reconciliationRequired: [
        'current-offboarding',
        'current-permissions',
        'deletion-tombstones',
        'session-revocation',
        'recent-password-assurance',
        'sensitive-action-grants',
      ],
    };
    const target = platform;
    return {
      db: target.db,
      report,
      assertPublication() {
        throw new Error('SEALED_EXTERNAL_CONTROL_PLANE_PENDING');
      },
      async dispose() {
        await target.dispose();
        rmSync(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await platform?.dispose();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
