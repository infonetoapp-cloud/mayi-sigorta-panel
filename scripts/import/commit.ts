// Faz 6 / B2 — onaylı planı küçük partilerle yazar; kaldığı yerden devam eder ve günlük yazma tavanına uyar.
// Bütün yazımlar kararlı kimlik + ON CONFLICT ile tekrar çalıştırılabilir; aynı dosya ikinci kez yeni satır üretmez.
import { randomUUID } from 'node:crypto';
// @ts-expect-error Node yerel TS çalıştırması açık uzantı ister.
import { ImportDbError, type ImportDb, type Statement } from './db.ts';
// @ts-expect-error Node yerel TS çalıştırması açık uzantı ister.
import { stableId, type ImportPlan, type PlannedCreate, type PlannedRow } from './plan.ts';
// @ts-expect-error Node yerel TS çalıştırması açık uzantı ister.
import { PARSER_VERSION } from './source.ts';
import {
  BACKGROUND_DAILY_WRITE_CAP,
  summarizeWriteBudget,
  WRITE_BUDGET_RECORD_OVERHEAD,
  WRITE_BUDGET_RECORD_SQL,
  WRITE_BUDGET_USAGE_SQL,
  // @ts-expect-error Node yerel TS çalıştırması açık uzantı ister.
} from '../../src/server/write-budget.ts';

/**
 * D1 satır yazımı: satır + etkilenen indeks başına bir yazım. Bütçe ön kontrolü ve gerçek değer yoksa
 * kullanılan üst tahmin. Ölçüm (8 Aralık 2026, geçici EU D1, 40 sentetik poliçe, 0046 şeması): hazırlık
 * dahil poliçe başına 35,67 yazım. 0047 her yeni müşteri için arama belirteci (ad kelimeleri, e-posta,
 * telefonun üç biçimi; tipik 4–7 satır) ve poliçe no indeksi (+1) ekler: 40 + hazırlık 4 = 44 üst tahmin.
 * 0047 sonrası uzak ölçümle doğrulanmalıdır.
 */
export const ESTIMATED_WRITES_PER_ROW = 40;
export const ESTIMATED_WRITES_PER_CHUNK = 8;
/** import_rows: satır + birincil anahtar + iki indeks. */
export const ESTIMATED_WRITES_PER_STAGED_ROW = 4;
const STAGE_CHUNK = 100;

export interface CommitOptions {
  readonly chunkSize?: number;
  /**
   * UTC günü başına içe aktarmanın kullanabileceği en fazla satır yazımı. Ayrıca yenileme üretimiyle
   * ortak arka plan tavanı (BACKGROUND_DAILY_WRITE_CAP) aşılmaz; D1 Free toplamı 100.000/gün.
   */
  readonly maxRowsWrittenPerDay?: number;
  readonly now?: () => Date;
  readonly log?: (line: string) => void;
  /** Önceki koşuda FAILED işaretlenen satırları (ör. katalog düzeltildikten sonra) yeniden dener. */
  readonly retryFailed?: boolean;
}

export interface CommitResult {
  readonly batchId: string;
  readonly committedThisRun: number;
  readonly failedThisRun: number;
  readonly pending: number;
  readonly stoppedForBudget: boolean;
  readonly rowsWrittenToday: number;
}

export function batchIdFor(plan: ImportPlan): string {
  return stableId(
    plan.context.agencyId,
    'import-batch',
    plan.sourceSha256,
    plan.mappingVersion,
    plan.planSha256,
  );
}

function createStatements(
  plan: ImportPlan,
  c: PlannedCreate,
  batchId: string,
  at: string,
): Statement[] {
  const { agencyId } = plan.context;
  const ns = plan.sourceNamespace;
  const r = c.row;
  const out: Statement[] = [];
  if (c.customerIsNew)
    out.push({
      sql: `INSERT INTO customers(id,agency_id,type,display_name,first_name,last_name,company_title,email,phone,assignee_membership_id)
            VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
      params: [
        c.customerId,
        agencyId,
        r.customer.type,
        r.customer.displayName,
        r.customer.firstName,
        r.customer.lastName,
        r.customer.companyTitle,
        r.customer.email,
        r.customer.phone,
        c.assigneeMembershipId,
      ],
    });
  if (c.customerRefKey)
    out.push({
      sql: `INSERT INTO external_customer_references(id,agency_id,customer_id,source_namespace,external_key)
            VALUES(?,?,?,?,?) ON CONFLICT(agency_id,source_namespace,external_key) DO NOTHING`,
      params: [
        stableId(agencyId, ns, 'cref', c.customerRefKey),
        agencyId,
        c.customerId,
        ns,
        c.customerRefKey,
      ],
    });
  out.push(
    {
      sql: `INSERT INTO policies(id,agency_id,customer_id,insurer_id,product_id,branch_id,payment_method_id,assignee_membership_id,
              policy_number,normalized_policy_number,start_date,end_date,gross_premium_minor,currency,status)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'ACTIVE') ON CONFLICT(id) DO NOTHING`,
      params: [
        c.policyId,
        agencyId,
        c.customerId,
        c.insurerId,
        c.productId,
        c.branchId,
        c.paymentMethodId,
        c.assigneeMembershipId,
        r.policy.policyNumber,
        r.policy.normalizedPolicyNumber,
        r.policy.startDate,
        r.policy.endDate,
        r.policy.grossPremiumMinor,
        r.policy.currency,
      ],
    },
    {
      sql: `INSERT INTO policy_external_references(id,agency_id,policy_id,source_namespace,external_key)
            VALUES(?,?,?,?,?) ON CONFLICT(agency_id,source_namespace,external_key) DO NOTHING`,
      params: [
        stableId(agencyId, ns, 'pref', c.policyRefKey),
        agencyId,
        c.policyId,
        ns,
        c.policyRefKey,
      ],
    },
    {
      // Bağ doğrulaması: poliçe beklenen müşteriye bağlı değilse satır COMMITTED olmaz.
      sql: `UPDATE import_rows SET status='COMMITTED',committed_at=?
             WHERE batch_id=? AND row_no=? AND status='PENDING'
               AND EXISTS(SELECT 1 FROM policies p WHERE p.agency_id=? AND p.id=? AND p.customer_id=?)`,
      params: [at, batchId, r.rowNo, agencyId, c.policyId, c.customerId],
    },
  );
  return out;
}

async function ensureBatchHeader(db: ImportDb, plan: ImportPlan, batchId: string): Promise<void> {
  const existing = await db.all<{ row_count: number }>(
    `SELECT row_count FROM import_batches WHERE agency_id=? AND id=?`,
    [plan.context.agencyId, batchId],
  );
  if (existing.length) {
    if (existing[0]!.row_count !== plan.rows.length) throw new Error('BATCH_ROW_COUNT_MISMATCH');
    return;
  }
  await db.run([
    {
      sql: `INSERT INTO import_batches(id,agency_id,actor_membership_id,source_namespace,source_sha256,mapping_version,
              parser_version,plan_sha256,status,row_count,expected_json)
            VALUES(?,?,?,?,?,?,?,?,'PLANNED',?,?)`,
      params: [
        batchId,
        plan.context.agencyId,
        plan.context.actorMembershipId,
        plan.sourceNamespace,
        plan.sourceSha256,
        plan.mappingVersion,
        PARSER_VERSION,
        plan.planSha256,
        plan.rows.length,
        JSON.stringify(plan.expected),
      ],
    },
  ]);
}

function rowStatement(batchId: string, p: PlannedRow): Statement {
  return {
    sql: `INSERT INTO import_rows(batch_id,row_no,row_sha256,decision,status,reason_codes,customer_key_sha256,policy_key_sha256,customer_id,policy_id)
          VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(batch_id,row_no) DO NOTHING`,
    params: [
      batchId,
      p.rowNo,
      p.rowSha256,
      p.decision,
      p.decision === 'CREATE' ? 'PENDING' : 'NOT_APPLICABLE',
      JSON.stringify(p.reasons),
      p.customerKeySha256,
      p.policyKeySha256,
      p.customerId,
      p.policyId,
    ],
  };
}

export async function commitPlan(
  db: ImportDb,
  plan: ImportPlan,
  options: CommitOptions = {},
): Promise<CommitResult> {
  const chunkSize = Math.max(1, Math.min(options.chunkSize ?? 25, 100));
  const maxPerDay = options.maxRowsWrittenPerDay ?? 40_000;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? (() => {});
  const { agencyId, actorMembershipId, actorUserId } = plan.context;
  const batchId = batchIdFor(plan);
  await ensureBatchHeader(db, plan, batchId);
  if (options.retryFailed)
    await db.run([
      {
        sql: `UPDATE import_rows SET status='PENDING' WHERE batch_id=? AND status='FAILED' AND decision='CREATE'`,
        params: [batchId],
      },
    ]);

  const startedAt = now();
  const day = startedAt.toISOString().slice(0, 10);
  const runId = randomUUID();
  await db.run([
    {
      sql: `UPDATE import_batches SET status='COMMITTING',updated_at=max(created_at,?) WHERE id=? AND status<>'COMMITTED'`,
      params: [startedAt.toISOString(), batchId],
    },
    {
      sql: `INSERT INTO import_runs(id,batch_id,utc_day,started_at,updated_at) VALUES(?,?,?,?,?)`,
      params: [runId, batchId, day, startedAt.toISOString(), startedAt.toISOString()],
    },
  ]);
  // Y4: Bütçe, yenileme üretimiyle ortak günlük defterden okunur (import_runs yalnız koşu geçmişidir).
  const budgetToday = async () =>
    summarizeWriteBudget(
      await db.all<{ source: string; rows_written: number }>(WRITE_BUDGET_USAGE_SQL, [day]),
      startedAt,
    );
  const overBudget = async (estimate: number) => {
    const budget = await budgetToday();
    if (budget.bySource.IMPORT + estimate > maxPerDay) return `içe aktarma tavanı (${maxPerDay})`;
    if (budget.used + estimate > BACKGROUND_DAILY_WRITE_CAP)
      return `ortak arka plan tavanı (${BACKGROUND_DAILY_WRITE_CAP}; yenileme üretimi dahil)`;
    return null;
  };
  const ledger = (rowsWritten: number, at: string): Statement => ({
    sql: WRITE_BUDGET_RECORD_SQL,
    params: [day, 'IMPORT', Math.ceil(rowsWritten) + WRITE_BUDGET_RECORD_OVERHEAD, at],
  });

  const markFailed = (rowNo: number, code: string): Statement => ({
    sql: `UPDATE import_rows SET status='FAILED',reason_codes=json_insert(reason_codes,'$[#]',?)
           WHERE batch_id=? AND row_no=? AND status='PENDING'`,
    params: [code, batchId, rowNo],
  });
  // Yazım başarılı olduğu hâlde COMMITTED'a geçmeyen satır: poliçe başka müşteriye bağlı (ör. elle değiştirilmiş).
  const markUnlinked = async (rowNos: number[]): Promise<number> => {
    const left = await db.all<{ row_no: number }>(
      `SELECT row_no FROM import_rows WHERE batch_id=? AND status='PENDING' AND row_no IN (${rowNos.map(() => '?').join(',')})`,
      [batchId, ...rowNos],
    );
    if (left.length)
      await db.run(left.map((r) => markFailed(r.row_no, 'POLICY_CUSTOMER_LINK_MISMATCH')));
    return left.length;
  };
  let committed = 0;
  let failed = 0;
  let stoppedForBudget = false;
  const stopForBudget = (reason: string) => {
    stoppedForBudget = true;
    log(`Günlük ${reason} doldu. Yarın (UTC) aynı komutla devam edin.`);
  };

  // Satır akıbet kayıtları da yazım bütçesine sayılır; yarıda kalırsa ertesi gün eksikler eklenir.
  const staged = new Set(
    (
      await db.all<{ row_no: number }>(`SELECT row_no FROM import_rows WHERE batch_id=?`, [batchId])
    ).map((r) => r.row_no),
  );
  const toStage = plan.rows.filter((p) => !staged.has(p.rowNo));
  for (let i = 0; i < toStage.length; i += STAGE_CHUNK) {
    const part = toStage.slice(i, i + STAGE_CHUNK);
    const estimate = part.length * ESTIMATED_WRITES_PER_STAGED_ROW;
    const blocked = await overBudget(estimate);
    if (blocked) {
      stopForBudget(blocked);
      break;
    }
    const result = await db.run(part.map((p) => rowStatement(batchId, p)));
    const stagedAt = now().toISOString();
    await db.run([
      {
        sql: `UPDATE import_runs SET rows_written=rows_written+?,updated_at=max(started_at,?) WHERE id=?`,
        params: [result.rowsWritten ?? estimate, stagedAt, runId],
      },
      ledger(result.rowsWritten ?? estimate, stagedAt),
    ]);
    for (const p of part) staged.add(p.rowNo);
  }

  const pendingRows = new Set(
    (
      await db.all<{ row_no: number }>(
        `SELECT row_no FROM import_rows WHERE batch_id=? AND status='PENDING' ORDER BY row_no`,
        [batchId],
      )
    ).map((r) => r.row_no),
  );
  const work = stoppedForBudget
    ? []
    : plan.rows.filter(
        (p): p is PlannedRow & { create: PlannedCreate } => !!p.create && pendingRows.has(p.rowNo),
      );
  for (let i = 0; i < work.length; i += chunkSize) {
    const chunk = work.slice(i, i + chunkSize);
    const estimate = chunk.length * ESTIMATED_WRITES_PER_ROW + ESTIMATED_WRITES_PER_CHUNK;
    const blocked = await overBudget(estimate);
    if (blocked) {
      stopForBudget(blocked);
      break;
    }
    const at = now().toISOString();
    const audit = (
      rows: number,
      outcome: 'SUCCESS' | 'FAILURE',
      extra: Record<string, unknown> = {},
    ): Statement => ({
      sql: `INSERT INTO audit_events(id,agency_id,actor_user_id,actor_membership_id,action,target_type,target_id,correlation_id,outcome,metadata_json)
            VALUES(?,?,?,?,'import.rows_committed','import_batch',?,?,?,?)`,
      params: [
        stableId(
          runId,
          'audit',
          String(chunk[0]!.rowNo),
          outcome,
          extra.isolated ? 'isolated' : 'chunk',
        ),
        agencyId,
        actorUserId,
        actorMembershipId,
        batchId,
        runId,
        outcome,
        JSON.stringify({ rows, firstRow: chunk[0]!.rowNo, lastRow: chunk.at(-1)!.rowNo, ...extra }),
      ],
    });
    const runUpdate = (rowsWritten: number, rowsCommitted: number): Statement[] => [
      {
        sql: `UPDATE import_runs SET rows_written=rows_written+?,rows_committed=rows_committed+?,updated_at=max(started_at,?) WHERE id=?`,
        params: [rowsWritten, rowsCommitted, at, runId],
      },
      ledger(rowsWritten, at),
    ];
    const body = chunk.flatMap((p) => createStatements(plan, p.create, batchId, at));
    try {
      const result = await db.run([...body, audit(chunk.length, 'SUCCESS')]);
      const unlinked = await markUnlinked(chunk.map((p) => p.rowNo));
      await db.run(runUpdate(result.rowsWritten ?? estimate, chunk.length - unlinked));
      committed += chunk.length - unlinked;
      failed += unlinked;
    } catch (error) {
      if (!(error instanceof ImportDbError)) throw error;
      // Partiyi satır satır yeniden dene; hatalı satır FAILED olur, diğerleri yazılır.
      log(
        `Parti ${chunk[0]!.rowNo}-${chunk.at(-1)!.rowNo} hata verdi (${error.code}); satırlar ayrı deneniyor.`,
      );
      let ok = 0;
      let bad = 0;
      for (const p of chunk) {
        try {
          const r = await db.run(createStatements(plan, p.create, batchId, at));
          const unlinked = await markUnlinked([p.rowNo]);
          await db.run(runUpdate(r.rowsWritten ?? ESTIMATED_WRITES_PER_ROW, 1 - unlinked));
          ok += 1 - unlinked;
          bad += unlinked;
        } catch (rowError) {
          if (!(rowError instanceof ImportDbError)) throw rowError;
          bad++;
          await db.run([markFailed(p.rowNo, rowError.code), ...runUpdate(2, 0)]);
        }
      }
      committed += ok;
      failed += bad;
      await db.run([
        audit(ok, bad ? 'FAILURE' : 'SUCCESS', { failed: bad, isolated: true, code: error.code }),
      ]);
    }
  }

  const [{ storedPending = 0 } = {}] = await db.all<{ storedPending: number }>(
    `SELECT count(*) storedPending FROM import_rows WHERE batch_id=? AND status='PENDING'`,
    [batchId],
  );
  // Henüz kayda geçmemiş CREATE satırları da bekleyen sayılır.
  const pending =
    storedPending + plan.rows.filter((p) => p.decision === 'CREATE' && !staged.has(p.rowNo)).length;
  if (pending === 0 && staged.size === plan.rows.length)
    await db.run([
      {
        sql: `UPDATE import_batches SET status='COMMITTED',updated_at=max(created_at,?) WHERE id=?`,
        params: [now().toISOString(), batchId],
      },
    ]);
  return {
    batchId,
    committedThisRun: committed,
    failedThisRun: failed,
    pending,
    stoppedForBudget,
    rowsWrittenToday: (await budgetToday()).bySource.IMPORT,
  };
}

export interface Reconciliation {
  readonly batchId: string;
  readonly status: string;
  readonly byStatus: Record<string, number>;
  readonly byDecision: Record<string, number>;
  readonly expectedPremiumMinorByCurrency: Record<string, number>;
  readonly committedPremiumMinorByCurrency: Record<string, number>;
  readonly brokenLinks: number;
  readonly failedRows: { rowNo: number; reasons: string[] }[];
  readonly ok: boolean;
}

/** Mutabakat: satır akıbetleri, para birimi bazında prim toplamı ve müşteri→poliçe bağları. */
export async function reconcile(
  db: ImportDb,
  agencyId: string,
  batchId: string,
): Promise<Reconciliation> {
  const [batch] = await db.all<{ status: string; expected_json: string }>(
    `SELECT status,expected_json FROM import_batches WHERE agency_id=? AND id=?`,
    [agencyId, batchId],
  );
  if (!batch) throw new Error('BATCH_NOT_FOUND');
  const expected = JSON.parse(batch.expected_json) as {
    premiumMinorByCurrency: Record<string, number>;
  };
  const group = async (column: 'status' | 'decision') =>
    Object.fromEntries(
      (
        await db.all<{ k: string; n: number }>(
          `SELECT ${column} k,count(*) n FROM import_rows WHERE batch_id=? GROUP BY ${column}`,
          [batchId],
        )
      ).map((r) => [r.k, r.n]),
    );
  const premium = Object.fromEntries(
    (
      await db.all<{ currency: string; total: number }>(
        `SELECT p.currency,sum(p.gross_premium_minor) total FROM import_rows r
           JOIN policies p ON p.agency_id=? AND p.id=r.policy_id
          WHERE r.batch_id=? AND r.status='COMMITTED' GROUP BY p.currency`,
        [agencyId, batchId],
      )
    ).map((r) => [r.currency, r.total]),
  );
  const [{ broken = 0 } = {}] = await db.all<{ broken: number }>(
    `SELECT count(*) broken FROM import_rows r
       LEFT JOIN policies p ON p.agency_id=? AND p.id=r.policy_id
       LEFT JOIN customers c ON c.agency_id=? AND c.id=r.customer_id
      WHERE r.batch_id=? AND r.status='COMMITTED' AND (p.id IS NULL OR c.id IS NULL OR p.customer_id<>r.customer_id)`,
    [agencyId, agencyId, batchId],
  );
  const failedRows = (
    await db.all<{ row_no: number; reason_codes: string }>(
      `SELECT row_no,reason_codes FROM import_rows WHERE batch_id=? AND status='FAILED' ORDER BY row_no LIMIT 200`,
      [batchId],
    )
  ).map((r) => ({ rowNo: r.row_no, reasons: JSON.parse(r.reason_codes) as string[] }));
  const byStatus = await group('status');
  const complete = batch.status === 'COMMITTED' && !failedRows.length;
  const premiumMatches =
    JSON.stringify(Object.entries(expected.premiumMinorByCurrency).sort()) ===
    JSON.stringify(Object.entries(premium).sort());
  return {
    batchId,
    status: batch.status,
    byStatus,
    byDecision: await group('decision'),
    expectedPremiumMinorByCurrency: expected.premiumMinorByCurrency,
    committedPremiumMinorByCurrency: premium,
    brokenLinks: broken,
    failedRows,
    ok: complete && broken === 0 && premiumMatches,
  };
}
