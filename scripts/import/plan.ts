// Faz 6 / B2 — kanonik satırları acente kataloğu ve mevcut kayıtlarla eşleyip satır kararı üretir.
// İsim tek başına birleştirme anahtarı değildir; yetersiz kimlik incelemeye kalır.
import type { ImportDb, SqlValue } from './db.ts';
import type { ImportMapping, NormalizedRow, ReasonCode, SourceRow } from './source.ts';
// @ts-expect-error Node yerel TS çalıştırması açık uzantı ister.
import { fold, normalizeRow, sha256Hex } from './source.ts';

export type Decision = 'CREATE' | 'MATCH' | 'SKIP' | 'REJECT' | 'REVIEW' | 'CONFLICT';

export interface PlannedCreate {
  readonly customerId: string;
  readonly customerIsNew: boolean;
  readonly customerRefKey: string | null;
  readonly policyId: string;
  readonly policyRefKey: string;
  readonly insurerId: string;
  readonly branchId: string;
  readonly productId: string;
  readonly paymentMethodId: string;
  readonly assigneeMembershipId: string;
  readonly row: NormalizedRow;
}

export interface PlannedRow {
  readonly rowNo: number;
  readonly rowSha256: string;
  readonly decision: Decision;
  readonly reasons: ReasonCode[];
  readonly customerKeySha256: string | null;
  readonly policyKeySha256: string | null;
  readonly customerId: string | null;
  readonly policyId: string | null;
  readonly create?: PlannedCreate;
}

export interface ImportContext {
  readonly agencyId: string;
  readonly actorMembershipId: string;
  readonly actorUserId: string;
}

export interface ImportPlan {
  readonly context: ImportContext;
  readonly sourceSha256: string;
  readonly mappingVersion: string;
  readonly sourceNamespace: string;
  readonly rows: PlannedRow[];
  readonly expected: ExpectedTotals;
  readonly planSha256: string;
}

export interface ExpectedTotals {
  readonly rows: number;
  readonly byDecision: Record<Decision, number>;
  readonly newCustomers: number;
  readonly newPolicies: number;
  readonly premiumMinorByCurrency: Record<string, number>;
  readonly reasons: Record<string, number>;
}

/** Kaynak anahtarından kararlı UUID biçimli kimlik: aynı satır her koşuda aynı kimliğe gider. */
export function stableId(...parts: string[]): string {
  const h = sha256Hex(parts.join('\u001f'));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

interface CatalogRow {
  id: string;
  code: string;
  name: string;
}

async function chunked<T>(
  db: ImportDb,
  values: string[],
  build: (placeholders: string) => string,
  head: readonly SqlValue[],
): Promise<T[]> {
  const out: T[] = [];
  const unique = [...new Set(values)];
  for (let i = 0; i < unique.length; i += 80) {
    const part = unique.slice(i, i + 80);
    out.push(...(await db.all<T>(build(part.map(() => '?').join(',')), [...head, ...part])));
  }
  return out;
}

export async function resolveContext(
  db: ImportDb,
  agencyId: string,
  actorEmail: string,
): Promise<ImportContext> {
  const actor = await membershipsByEmail(db, agencyId);
  const found = actor.get(actorEmail.toLowerCase());
  if (!found || found.type !== 'OWNER') throw new Error('ACTOR_MUST_BE_ACTIVE_OWNER');
  return { agencyId, actorMembershipId: found.id, actorUserId: found.userId };
}

async function membershipsByEmail(db: ImportDb, agencyId: string) {
  const rows = await db.all<{ id: string; user_id: string; type: string; email: string }>(
    `SELECT m.id,m.user_id,m.type,lower(m.invitation_email) email FROM agency_memberships m
       JOIN users u ON u.id=m.user_id
      WHERE m.agency_id=? AND m.status='ACTIVE' AND u.status='ACTIVE'
     UNION
     SELECT m.id,m.user_id,m.type,lower(c.login_email) email FROM agency_memberships m
       JOIN users u ON u.id=m.user_id JOIN local_credentials c ON c.user_id=m.user_id
      WHERE m.agency_id=? AND m.status='ACTIVE' AND u.status='ACTIVE'`,
    [agencyId, agencyId],
  );
  return new Map(rows.map((r) => [r.email, { id: r.id, userId: r.user_id, type: r.type }]));
}

function matcher(rows: CatalogRow[]) {
  return (value: string | null) => {
    if (!value) return { status: 'MISSING' as const };
    const f = fold(value);
    const hits = rows.filter((r) => fold(r.code) === f || fold(r.name) === f);
    if (hits.length === 1) return { status: 'OK' as const, row: hits[0]! };
    return { status: hits.length ? ('AMBIGUOUS' as const) : ('UNKNOWN' as const) };
  };
}

export async function buildPlan(
  db: ImportDb,
  context: ImportContext,
  mapping: ImportMapping,
  sourceSha256: string,
  sourceRows: SourceRow[],
): Promise<ImportPlan> {
  const { agencyId } = context;
  const ns = mapping.sourceNamespace;
  const [insurers, branches, products, payments, members] = await Promise.all([
    db.all<CatalogRow>(`SELECT id,code,name FROM insurers WHERE agency_id=? AND status='ACTIVE'`, [
      agencyId,
    ]),
    db.all<CatalogRow & { data_classification: string }>(
      `SELECT id,code,name,data_classification FROM insurance_branches WHERE agency_id=? AND status='ACTIVE'`,
      [agencyId],
    ),
    db.all<CatalogRow & { insurer_id: string; branch_id: string }>(
      `SELECT id,code,name,insurer_id,branch_id FROM insurance_products WHERE agency_id=? AND status='ACTIVE'`,
      [agencyId],
    ),
    db.all<CatalogRow>(
      `SELECT id,code,name FROM payment_methods WHERE agency_id=? AND status='ACTIVE'`,
      [agencyId],
    ),
    membershipsByEmail(db, agencyId),
  ]);
  const defaultAssignee = members.get(mapping.defaults.assigneeEmail.toLowerCase());
  if (!defaultAssignee) throw new Error('DEFAULT_ASSIGNEE_NOT_ACTIVE');
  const findInsurer = matcher(insurers);
  const findBranch = matcher(branches);
  const findPayment = matcher(payments);

  const normalized = sourceRows.map((r) => normalizeRow(r, mapping));
  const okRows = normalized.flatMap((n) => (n.ok ? [n.row] : []));

  // Mevcut kayıtlar: daha önce bu kaynaktan gelen poliçe/müşteri referansları ve aynı kimlikli poliçeler.
  // Aynı dosya + eşlemeyle yarıda kalmış partinin yazdığı poliçeler hariç tutulur; böylece yeniden
  // kurulan plan birebir aynı çıkar (aynı plan özeti) ve kaldığı yerden devam edilebilir.
  const notOwnBatch = (column: string) =>
    `${column} NOT IN (SELECT ir.policy_id FROM import_rows ir JOIN import_batches ib ON ib.id=ir.batch_id
       WHERE ib.agency_id=? AND ib.source_sha256=? AND ib.mapping_version=? AND ir.status='COMMITTED')`;
  const ownBatchParams = [agencyId, sourceSha256, mapping.mappingVersion];
  const policyRefKey = (insurerId: string, r: NormalizedRow) =>
    `policy|${insurerId}|${r.policy.normalizedPolicyNumber}|${r.policy.endDate}`;
  const existingPolicyRefs = new Map(
    (
      await chunked<{ external_key: string; policy_id: string; customer_id: string }>(
        db,
        okRows.map((r) => r.policy.normalizedPolicyNumber),
        (ph) =>
          `SELECT r.external_key,r.policy_id,p.customer_id FROM policy_external_references r
             JOIN policies p ON p.agency_id=r.agency_id AND p.id=r.policy_id
            WHERE r.agency_id=? AND r.source_namespace=? AND ${notOwnBatch('p.id')}
              AND p.normalized_policy_number IN (${ph})`,
        [agencyId, ns, ...ownBatchParams],
      )
    ).map((r) => [r.external_key, r]),
  );
  const existingCandidates = new Set(
    (
      await chunked<{ insurer_id: string; normalized_policy_number: string; end_date: string }>(
        db,
        okRows.map((r) => r.policy.normalizedPolicyNumber),
        (ph) =>
          `SELECT insurer_id,normalized_policy_number,end_date FROM policies
            WHERE agency_id=? AND identity_variant=0 AND ${notOwnBatch('id')}
              AND normalized_policy_number IN (${ph})`,
        [agencyId, ...ownBatchParams],
      )
    ).map((r) => `${r.insurer_id}|${r.normalized_policy_number}|${r.end_date}`),
  );
  const existingCustomerRefs = new Map(
    (
      await chunked<{ external_key: string; customer_id: string }>(
        db,
        okRows.flatMap((r) => (r.customer.externalNo ? [`customer|${r.customer.externalNo}`] : [])),
        (ph) =>
          `SELECT external_key,customer_id FROM external_customer_references
            WHERE agency_id=? AND source_namespace=? AND external_key IN (${ph})`,
        [agencyId, ns],
      )
    ).map((r) => [r.external_key, r.customer_id]),
  );

  // Kimliksiz satırlarda aynı ad birden fazla geçiyorsa otomatik birleştirme yapılmaz.
  const nameOnlyCounts = new Map<string, number>();
  for (const r of okRows)
    if (!r.customer.externalNo && !r.customer.phone && !r.customer.email) {
      const k = fold(r.customer.displayName);
      nameOnlyCounts.set(k, (nameOnlyCounts.get(k) ?? 0) + 1);
    }
  const externalNames = new Map<string, string>();
  const seenPolicies = new Map<string, { rowNo: number; fingerprint: string }>();

  const rows: PlannedRow[] = normalized.map((n) => {
    if (!n.ok)
      return {
        rowNo: n.rowNo,
        rowSha256: n.rowSha256,
        decision: n.decision,
        reasons: n.reasons,
        customerKeySha256: null,
        policyKeySha256: null,
        customerId: null,
        policyId: null,
      };
    const r = n.row;
    const reasons: ReasonCode[] = [...r.notices];
    const fail = (decision: Decision, ...codes: ReasonCode[]): PlannedRow => ({
      rowNo: r.rowNo,
      rowSha256: r.rowSha256,
      decision,
      reasons: [...codes, ...reasons],
      customerKeySha256: null,
      policyKeySha256: null,
      customerId: null,
      policyId: null,
    });

    const insurer = findInsurer(r.policy.insurer);
    if (insurer.status !== 'OK')
      return fail(
        insurer.status === 'AMBIGUOUS' ? 'REVIEW' : 'REJECT',
        `INSURER_${insurer.status}`,
      );
    let branch = findBranch(r.policy.branch);
    const insurerProducts = products.filter((p) => p.insurer_id === insurer.row.id);
    if (branch.status === 'MISSING' && r.policy.product) {
      const byProduct = matcher(insurerProducts)(r.policy.product);
      if (byProduct.status === 'OK') {
        const b = branches.find(
          (x) => x.id === (byProduct.row as (typeof products)[number]).branch_id,
        );
        if (b) branch = { status: 'OK', row: b };
      }
    }
    if (branch.status !== 'OK')
      return fail(branch.status === 'UNKNOWN' ? 'REJECT' : 'REVIEW', `BRANCH_${branch.status}`);
    const branchRow = branches.find((b) => b.id === branch.row.id)!;
    if (branchRow.data_classification === 'HEALTH')
      return fail('REVIEW', 'HEALTH_REQUIRES_SEPARATE_APPROVAL');
    const scoped = insurerProducts.filter((p) => p.branch_id === branchRow.id);
    const product = r.policy.product
      ? matcher(scoped)(r.policy.product)
      : scoped.length === 1
        ? { status: 'OK' as const, row: scoped[0]! }
        : { status: scoped.length ? ('AMBIGUOUS' as const) : ('UNKNOWN' as const) };
    if (product.status !== 'OK')
      return fail(product.status === 'UNKNOWN' ? 'REJECT' : 'REVIEW', `PRODUCT_${product.status}`);
    const payment = findPayment(r.policy.paymentMethod);
    if (payment.status !== 'OK')
      return fail(
        payment.status === 'UNKNOWN' ? 'REJECT' : 'REVIEW',
        `PAYMENT_METHOD_${payment.status}`,
      );

    let assignee = r.assigneeEmail ? members.get(r.assigneeEmail) : undefined;
    if (!assignee) {
      reasons.push(r.assigneeEmail ? 'ASSIGNEE_UNKNOWN_DEFAULTED' : 'ASSIGNEE_DEFAULTED');
      assignee = defaultAssignee;
    }

    const pKey = policyRefKey(insurer.row.id, r);
    const policyKeySha256 = sha256Hex(`${agencyId}|${ns}|${pKey}`);
    const fingerprint = sha256Hex(
      // Ham yazım farkı (ör. "x 12" / "X-12") aynı poliçe sayılır; parmak izi normalize alanlardan çıkar.
      JSON.stringify([
        { ...r.policy, policyNumber: null },
        r.customer.externalNo,
        fold(r.customer.displayName),
      ]),
    );
    const earlier = seenPolicies.get(pKey);
    if (earlier)
      return {
        ...fail(
          earlier.fingerprint === fingerprint ? 'SKIP' : 'CONFLICT',
          earlier.fingerprint === fingerprint
            ? 'DUPLICATE_IN_SOURCE'
            : 'DUPLICATE_POLICY_CONFLICTING',
        ),
        policyKeySha256,
      };
    seenPolicies.set(pKey, { rowNo: r.rowNo, fingerprint });

    const imported = existingPolicyRefs.get(pKey);
    if (imported)
      return {
        ...fail('MATCH', 'ALREADY_IMPORTED'),
        policyKeySha256,
        policyId: imported.policy_id,
        customerId: imported.customer_id,
      };
    if (
      existingCandidates.has(
        `${insurer.row.id}|${r.policy.normalizedPolicyNumber}|${r.policy.endDate}`,
      )
    )
      return { ...fail('CONFLICT', 'EXISTING_POLICY_WITHOUT_SOURCE_REF'), policyKeySha256 };

    let customerKey: string;
    let customerRefKey: string | null = null;
    if (r.customer.externalNo) {
      customerRefKey = `customer|${r.customer.externalNo}`;
      customerKey = customerRefKey;
      const name = fold(r.customer.displayName);
      const prior = externalNames.get(customerRefKey);
      if (prior && prior !== name) return fail('REVIEW', 'CUSTOMER_REF_NAME_MISMATCH');
      externalNames.set(customerRefKey, name);
    } else if (r.customer.phone || r.customer.email) {
      customerKey = `contact|${fold(r.customer.displayName)}|${r.customer.phone ?? r.customer.email}`;
    } else if ((nameOnlyCounts.get(fold(r.customer.displayName)) ?? 0) === 1) {
      // Tek geçen kimliksiz müşteri: poliçeye bağlı anahtar, yeniden içe aktarmada aynı kimliği üretir.
      customerKey = `policy-owner|${pKey}`;
    } else return { ...fail('REVIEW', 'CUSTOMER_IDENTITY_INSUFFICIENT'), policyKeySha256 };

    const existingCustomer = customerRefKey ? existingCustomerRefs.get(customerRefKey) : undefined;
    const customerId = existingCustomer ?? stableId(agencyId, ns, customerKey);
    const policyId = stableId(agencyId, ns, pKey);
    return {
      rowNo: r.rowNo,
      rowSha256: r.rowSha256,
      decision: 'CREATE',
      reasons,
      customerKeySha256: sha256Hex(`${agencyId}|${ns}|${customerKey}`),
      policyKeySha256,
      customerId,
      policyId,
      create: {
        customerId,
        customerIsNew: !existingCustomer,
        customerRefKey,
        policyId,
        policyRefKey: pKey,
        insurerId: insurer.row.id,
        branchId: branchRow.id,
        productId: product.row.id,
        paymentMethodId: payment.row.id,
        assigneeMembershipId: assignee.id,
        row: r,
      },
    };
  });

  // Önceki bir içe aktarmadan kalan aynı kimlikli müşteri yeni sayılmaz.
  const alreadyThere = new Set(
    (
      await chunked<{ id: string }>(
        db,
        rows.flatMap((p) => (p.create?.customerIsNew ? [p.create.customerId] : [])),
        (ph) => `SELECT id FROM customers WHERE agency_id=? AND id IN (${ph})`,
        [agencyId],
      )
    ).map((r) => r.id),
  );
  const byDecision = { CREATE: 0, MATCH: 0, SKIP: 0, REJECT: 0, REVIEW: 0, CONFLICT: 0 };
  const premiumMinorByCurrency: Record<string, number> = {};
  const reasonCounts: Record<string, number> = {};
  const newCustomers = new Set<string>();
  for (const p of rows) {
    byDecision[p.decision]++;
    for (const c of p.reasons) reasonCounts[c] = (reasonCounts[c] ?? 0) + 1;
    if (p.create) {
      const cur = p.create.row.policy.currency!;
      premiumMinorByCurrency[cur] =
        (premiumMinorByCurrency[cur] ?? 0) + p.create.row.policy.grossPremiumMinor;
      if (p.create.customerIsNew && !alreadyThere.has(p.create.customerId))
        newCustomers.add(p.create.customerId);
    }
  }
  const expected: ExpectedTotals = {
    rows: rows.length,
    byDecision,
    newCustomers: newCustomers.size,
    newPolicies: byDecision.CREATE,
    premiumMinorByCurrency,
    reasons: reasonCounts,
  };
  const planSha256 = sha256Hex(
    JSON.stringify({
      sourceSha256,
      mappingVersion: mapping.mappingVersion,
      ns,
      rows: rows.map((p) => [
        p.rowNo,
        p.decision,
        p.reasons,
        p.customerId,
        p.policyId,
        p.create?.assigneeMembershipId ?? null,
      ]),
    }),
  );
  return {
    context,
    sourceSha256,
    mappingVersion: mapping.mappingVersion,
    sourceNamespace: ns,
    rows,
    expected,
    planSha256,
  };
}
