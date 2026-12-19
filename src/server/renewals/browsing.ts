import { sharedDate } from '../sales/shared-date';
import { prepareTracking, type InboxPosition } from '../sales/tracking';
import type { TrackingItem } from '../../shared/sales';
import { istanbulToday } from '../../shared/customer-profile';
import { z } from 'zod';
import { issuedPolicyReference } from '../policies/issued-reference';
import type { AuthenticatedUserContext } from '../auth/identity';
import { evaluateRenewalBrowseRead, type RenewalReadAuthorization } from '../auth/authorization';
import { activeMembership, RenewalCommandError } from './commands';
import { computePayloadHash } from '../mutations/canonical';
import { isCanonicalDateOnly } from '../policies/validation';
import type {
  RenewalBrowseItem,
  RenewalBrowseDetail,
  RenewalBrowsePage,
} from '../../shared/renewal-browsing';
import { vehicleFieldsSchema, normalizePlate } from '../../shared/vehicles';
import { vehicleIssueSql } from '../policies/vehicle-review';
import { vehicleLabelSql } from './vehicle-label';
import { nextCycleCovered, originalRenewalId } from '../sales/next-cycle-coverage';
const key = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
export const renewalBrowseQuery = z
  .object({
    inbox: z.enum(['1', 'today']).optional(),
    view: z.enum(['OPEN', 'CLOSED', 'LOST', 'NEXT', 'PORTFOLIO', 'ALL']).default('OPEN'),
    q: z.string().trim().max(80).default(''),
    customerId: key.optional(),
    policyId: key.optional(),
    from: z.string().refine(isCanonicalDateOnly).optional(),
    to: z.string().refine(isCanonicalDateOnly).optional(),
    cursor: z.string().max(1000).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict()
  .refine((v) => !v.inbox || (v.view === 'OPEN' && !v.from && !v.to && !v.policyId))
  .refine((value) => !value.from || !value.to || value.from <= value.to);
type Query = z.infer<typeof renewalBrowseQuery>;
const open = "r.state NOT IN ('WON','LOST','VOIDED')";
interface Row {
  id: string;
  state: RenewalBrowseItem['state'];
  version: number;
  closed_at: string | null;
  customer_id: string;
  display_name: string;
  policy_id: string;
  policy_number: string;
  vehicle_label: string | null;
  vehicle_issue: import('../../shared/vehicle-review').VehicleIssue | null;
  start_date: string;
  end_date: string;
  renewal_available_on: string;
  insurer_name: string;
  branch_name: string;
  gross_premium_minor: number;
  currency: string;
  customer_archived_at: string | null;
  policy_archived_at: string | null;
  policy_status: 'ACTIVE' | 'CANCELLED' | 'VOIDED';
  next_due_at?: string;
  next_case_id?: string;
  next_cycle_date?: string | null;
  next_date_basis?: 'KNOWN_END_DATE' | 'MANUAL';
  followup_due_at: string | null;
  followup_known: number;
  phone: string | null;
  email: string | null;
  reference_name: string | null;
  insurer_number: string | null;
  vehicle_id: string | null;
  vehicle_version: number | null;
  details_json: string | null;
  loss_reason_name?: string | null;
  loss_note?: string | null;
  closed_by_name?: string | null;
}
/** Common records only. Never joins, filters by, returns or guesses another employee's Task. */
export async function renewalReadSelection(
  context: AuthenticatedUserContext,
  db: D1Database,
  renewalRead?: RenewalReadAuthorization,
) {
  const active = activeMembership(context),
    where = [
      'p.agency_id=?',
      'm.id=?',
      'm.user_id=?',
      "m.status='ACTIVE'",
      "u.status='ACTIVE'",
      "a.status='ACTIVE'",
      'm.permission_version=?',
      "EXISTS(SELECT 1 FROM auth_identities ai WHERE ai.id=? AND ai.user_id=u.id AND ai.status='ACTIVE')",
    ];
  const values: unknown[] = [
    active.agencyId,
    active.id,
    context.userId,
    active.permissionVersion,
    context.identityId,
  ];
  const authorization = await evaluateRenewalBrowseRead(db, context, active.agencyId, renewalRead);
  if (!authorization) throw new RenewalCommandError('FORBIDDEN', 403);
  const scopes: Record<string, string> = {};
  for (const [action, scope] of authorization.scopes) {
    scopes[action] = scope;
    where.push(
      "(m.type='OWNER' OR EXISTS(SELECT 1 FROM membership_permissions x WHERE x.membership_id=m.id AND x.permission_code=? AND x.scope=?))",
    );
    values.push(action, scope);
    if (scope === 'ASSIGNED')
      where.push(
        action === 'customer.read'
          ? 'c.assignee_membership_id=m.id'
          : action === 'policy.read'
            ? '(p.assignee_membership_id=m.id OR c.assignee_membership_id=m.id)'
            : '(r.assignee_membership_id=m.id OR c.assignee_membership_id=m.id OR (r.id IS NULL AND p.assignee_membership_id=m.id))',
      );
  }
  const { health } = authorization;
  if (health.decision !== 'ALLOW') where.push("b.data_classification='GENERAL'");
  else {
    where.push(
      "(b.data_classification='GENERAL' OR EXISTS(SELECT 1 FROM membership_permissions hp WHERE hp.membership_id=m.id AND hp.permission_code='sensitive.health.read' AND hp.scope='UNSCOPED'))",
    );
    if (health.effectiveScope === 'ASSIGNED')
      where.push(
        "(b.data_classification='GENERAL' OR p.assignee_membership_id=m.id OR c.assignee_membership_id=m.id)",
      );
  }
  return {
    active,
    where,
    values,
    scopes,
    health: health.decision === 'ALLOW' ? health.effectiveScope : null,
  };
}
// The open renewal follow-up is shown only to members who may read it: the owner, agency-wide task
// readers, or an assigned-scope reader for their own task. followup_known=1 means "no due date" is a fact.
const broadTaskRead = `(m.type='OWNER' OR EXISTS(SELECT 1 FROM membership_permissions tx WHERE tx.membership_id=m.id AND tx.permission_code='task.read' AND tx.scope='AGENCY'))`;
const followupColumns = `(SELECT min(ft.due_at) FROM tasks ft WHERE ft.agency_id=r.agency_id AND ft.renewal_id=r.id AND ft.kind='RENEWAL_FOLLOWUP' AND ft.status='OPEN' AND (${broadTaskRead} OR (ft.assignee_membership_id=m.id AND EXISTS(SELECT 1 FROM membership_permissions ty WHERE ty.membership_id=m.id AND ty.permission_code='task.read' AND ty.scope='ASSIGNED')))) AS followup_due_at,CASE WHEN ${broadTaskRead} THEN 1 ELSE 0 END AS followup_known`;
const recordColumns = `${vehicleLabelSql} AS vehicle_label,${vehicleIssueSql('p')} AS vehicle_issue,r.id,r.state,r.version,r.closed_at,p.customer_id,c.display_name,p.id AS policy_id,p.policy_number,p.start_date,p.end_date,date(p.end_date,printf('-%d days',COALESCE(settings.renewal_window_days,30))) AS renewal_available_on,i.name AS insurer_name,b.name AS branch_name,p.gross_premium_minor,p.currency,c.archived_at AS customer_archived_at,p.archived_at AS policy_archived_at,p.status AS policy_status`;
const columns = `${recordColumns},${followupColumns}`;
const policyJoins = `JOIN customers c ON c.agency_id=p.agency_id AND c.id=p.customer_id JOIN insurers i ON i.agency_id=p.agency_id AND i.id=p.insurer_id JOIN insurance_branches b ON b.agency_id=p.agency_id AND b.id=p.branch_id JOIN agency_memberships m ON m.agency_id=p.agency_id JOIN users u ON u.id=m.user_id JOIN agencies a ON a.id=m.agency_id LEFT JOIN agency_settings settings ON settings.agency_id=p.agency_id`;
export const renewalReadFrom = `FROM renewal_opportunities r JOIN policies p ON p.agency_id=r.agency_id AND p.id=r.expiring_policy_id ${policyJoins}`;
const inboxFrom = `FROM policies p LEFT JOIN renewal_opportunities r ON r.agency_id=p.agency_id AND r.expiring_policy_id=p.id ${policyJoins}`;
function item(row: Row): RenewalBrowseItem {
  return {
    id: row.id,
    state: row.state,
    version: row.version,
    closedAt: row.closed_at,
    customer: { id: row.customer_id, displayName: row.display_name },
    policy: {
      id: row.policy_id,
      number: row.policy_number,
      ...(row.vehicle_label ? { vehicleLabel: row.vehicle_label } : {}),
      ...(row.vehicle_issue ? { vehicleIssue: row.vehicle_issue } : {}),
      startDate: row.start_date,
      endDate: row.end_date,
      insurerName: row.insurer_name,
      branchName: row.branch_name,
      grossPremiumMinor: row.gross_premium_minor,
      currency: row.currency,
      status: row.policy_status,
    },
    isOpen:
      !['WON', 'LOST', 'VOIDED'].includes(row.state) &&
      row.policy_status === 'ACTIVE' &&
      !row.customer_archived_at &&
      !row.policy_archived_at,
    parentArchived: !!row.customer_archived_at || !!row.policy_archived_at,
    ...(row.next_case_id && !row.next_due_at
      ? {
          opportunity: {
            caseId: row.next_case_id,
            cycleDate: row.next_cycle_date ?? null,
            dateBasis: row.next_date_basis ?? 'MANUAL',
          },
        }
      : {
          renewalAvailableOn: row.renewal_available_on,
          ...(row.followup_due_at ? { followupDueAt: row.followup_due_at } : {}),
          followupKnown: row.followup_known === 1,
        }),
    ...(row.next_due_at && row.next_case_id
      ? {
          nextFollowup: {
            dueAt: row.next_due_at,
            caseId: row.next_case_id,
            cycleDate: row.next_cycle_date ?? null,
            dateBasis: row.next_date_basis ?? 'MANUAL',
          },
        }
      : {}),
  };
}
export async function browseRenewals(
  context: AuthenticatedUserContext,
  db: D1Database,
  query: Query,
): Promise<RenewalBrowsePage> {
  const scope = await renewalReadSelection(context, db),
    { where, values } = scope;
  const today = query.inbox ? istanbulToday(new Date()) : undefined;
  if (today && !query.q) {
    if (query.inbox === 'today') {
      where.push('p.end_date>=?');
      values.push(today);
    }
    where.push("p.end_date<=date(?,'+15 days')");
    values.push(today);
  }
  if (query.view === 'OPEN') {
    where.push('c.archived_at IS NULL', 'p.archived_at IS NULL', "p.status='ACTIVE'");
    if (today) {
      // Preview even before generation. Never re-open a closed period or import a historical expiry.
      where.push(
        `(${open} OR (r.id IS NULL AND (p.end_date>=? OR p.end_date>=date(p.created_at,'+3 hours'))))`,
      );
      values.push(today);
    } else where.push(open);
  }
  if (query.view === 'CLOSED') where.push("r.state IN ('WON','LOST','VOIDED')");
  const nextCycle = query.view === 'NEXT';
  const currentDate = sharedDate('n');
  const portfolio = query.view === 'PORTFOLIO';
  if (query.view === 'LOST' || nextCycle || portfolio) where.push("r.state='LOST'");
  if (nextCycle) {
    where.push(
      "t.status='OPEN' AND t.kind='GENERAL' AND t.assignee_membership_id=m.id",
      "(m.type='OWNER' OR EXISTS(SELECT 1 FROM membership_permissions x WHERE x.membership_id=m.id AND x.permission_code='task.read' AND x.scope IN ('AGENCY','ASSIGNED')))",
    );
  }
  if (nextCycle || portfolio) {
    where.push(
      'c.archived_at IS NULL',
      "(m.type='OWNER' OR EXISTS(SELECT 1 FROM membership_permissions x WHERE x.membership_id=m.id AND x.permission_code='quote.read' AND (x.scope='AGENCY' OR (x.scope='ASSIGNED' AND c.assignee_membership_id=m.id))))",
      "(n.data_classification='GENERAL' OR EXISTS(SELECT 1 FROM membership_permissions hp WHERE hp.membership_id=m.id AND hp.permission_code='sensitive.health.read' AND hp.scope='UNSCOPED'))",
      `NOT ${nextCycleCovered('p', 'r', portfolio ? currentDate : `coalesce(${currentDate},date(t.due_at,'+3 hours'))`)}`,
    );
  }
  // Shared dates, ordering and cursors must never depend on another person's task.
  const cycleFrom =
    nextCycle || portfolio
      ? ` JOIN sales_cases n ON n.agency_id=r.agency_id AND n.context_kind='NEW_BUSINESS'
      AND n.customer_id=c.id AND n.branch_id=p.branch_id AND n.result='OPEN'
      AND r.id=${originalRenewalId('n')}`
      : '';
  const privateFrom = nextCycle
    ? ` JOIN tasks t ON t.agency_id=n.agency_id AND t.id=n.active_task_id AND t.customer_id=c.id
    JOIN sales_case_tasks link ON link.agency_id=t.agency_id AND link.task_id=t.id AND link.case_id=n.id`
    : '';
  const sortColumn = nextCycle
    ? 't.due_at'
    : portfolio
      ? `coalesce(${currentDate},'9999-12-31')`
      : 'p.end_date';
  const filterDate = nextCycle
    ? "date(t.due_at,'+3 hours')"
    : portfolio
      ? currentDate
      : 'p.end_date';
  if (query.customerId) {
    where.push('c.id=?');
    values.push(query.customerId);
  }
  if (query.policyId) {
    where.push('r.expiring_policy_id=?');
    values.push(query.policyId);
  }
  if (query.from) {
    where.push(`${filterDate}>=?`);
    values.push(query.from);
  }
  if (query.to) {
    where.push(`${filterDate}<=?`);
    values.push(query.to);
  }
  if (query.q) {
    // Y3: Aday poliçeler indeksten gelir (müşteri adı/e-posta/telefon belirteçleri veya poliçe no öneki);
    // yenileme (agency_id, expiring_policy_id) tekil indeksiyle bulunur.
    let tokens: string[] | null = null;
    try {
      tokens = customerSearchTokens(query.q);
    } catch (error) {
      if (!(error instanceof CustomerSearchTermError)) throw error;
    }
    let policyPrefix: string | null;
    try {
      policyPrefix = normalizePolicyNumber(query.q);
    } catch {
      policyPrefix = null;
    }
    if (policyPrefix !== null && policyPrefix.length < 2) policyPrefix = null;
    if (!tokens && !policyPrefix) throw new RenewalCommandError('SEARCH_TOO_SHORT', 400);
    const candidates: string[] = [];
    if (tokens) {
      const match = customerIdsMatchingSql(scope.active.agencyId, tokens);
      // CROSS JOIN sırası sabitler: aday müşterilerden (agency_id, customer_id) poliçe indeksine gidilir.
      candidates.push(
        `SELECT sp.id FROM (${match.sql}) sm CROSS JOIN policies sp ON sp.agency_id=? AND sp.customer_id=sm.customer_id`,
      );
      values.push(...match.params, scope.active.agencyId);
    }
    if (policyPrefix) {
      candidates.push(
        'SELECT sp.id FROM policies sp WHERE sp.agency_id=? AND sp.normalized_policy_number>=? AND sp.normalized_policy_number<?',
      );
      values.push(scope.active.agencyId, policyPrefix, prefixUpperBound(policyPrefix));
    }
    const plate = normalizePlate(query.q);
    if (plate && /^[0-9]{2}[A-Z]{1,3}[0-9]{1,5}$/.test(plate)) {
      // A vehicle can change plates. Match the plate displayed on this period, not its current registration.
      candidates.push(`SELECT v.policy_id FROM policy_vehicle_snapshots v WHERE v.agency_id=? AND
        upper(replace(replace(replace(replace(replace(replace(json_extract(v.details_json,'$.plate'),' ',''),'-',''),'.',''),'/',''),'ı','I'),'İ','I')) LIKE ?`);
      values.push(scope.active.agencyId, plate + '%');
    }
    where.push(`${today ? 'p.id' : 'r.expiring_policy_id'} IN (${candidates.join(' UNION ')})`);
  }
  const { cursor: ignored, ...filters } = query;
  void ignored;
  const binding = await computePayloadHash({
    agency: scope.active.agencyId,
    member: scope.active.id,
    user: context.userId,
    permissionVersion: scope.active.permissionVersion,
    scopes: scope.scopes,
    health: scope.health,
    filters,
    ...(today ? { today, order: 2 } : {}),
  });
  let after: InboxPosition | undefined;
  if (query.cursor) {
    let cursor: { date: string; id: string; binding: string; source?: InboxPosition['source'] };
    try {
      cursor = z
        .object({
          date: nextCycle ? z.iso.datetime() : z.string().refine(isCanonicalDateOnly),
          id: key,
          source: z.enum(['policy', 'tracking']).optional(),
          binding: z.string().length(64),
        })
        .strict()
        .parse(JSON.parse(atob(query.cursor)));
    } catch {
      throw new RenewalCommandError('INVALID_CURSOR', 400);
    }
    if (cursor.binding !== binding || !!today !== !!cursor.source)
      throw new RenewalCommandError('INVALID_CURSOR', 400);
    if (cursor.source) after = { date: cursor.date, id: cursor.id, source: cursor.source };
    if (cursor.source === 'tracking') {
      where.push('p.end_date>?');
      values.push(cursor.date);
    } else {
      where.push(`(${sortColumn}>? OR (${sortColumn}=? AND ${today ? 'p.id' : 'r.id'}>?))`);
      values.push(cursor.date, cursor.date, cursor.id);
    }
  }
  const selection = [
    portfolio || today ? recordColumns : columns,
    ...(nextCycle || portfolio
      ? [
          `n.id AS next_case_id,${currentDate} AS next_cycle_date,${sharedDate('n', true)} AS next_date_basis`,
        ]
      : []),
    ...(nextCycle ? ['t.due_at AS next_due_at'] : []),
  ].join(',');
  const statement = db
    .prepare(
      `SELECT ${selection} ${today ? inboxFrom : renewalReadFrom}${cycleFrom}${privateFrom} WHERE ${where.join(' AND ')} ORDER BY ${sortColumn},${today ? 'p.id' : 'r.id'} LIMIT ?`,
    )
    .bind(...values, query.limit + 1);
  if (today) {
    const external = await prepareTracking(
      db,
      context,
      {
        tracking: 'due',
        q: query.q,
        limit: query.limit,
        ...(query.customerId ? { customerId: query.customerId } : {}),
      },
      { today, skipLate: query.inbox === 'today', ...(after ? { after } : {}) },
    );
    // One snapshot. Each input is already ordered by date then id. A stable
    // date merge puts policies before tracking rows on ties, as in both predicates.
    const [policies, tracking] = await db.batch([statement, external.statement]);
    if (!policies?.success || !tracking?.success)
      throw new RenewalCommandError('QUERY_FAILED', 500);
    const all = [
      ...(policies.results as unknown as Row[]).map((row) => ({
        date: row.end_date,
        source: 'policy' as const,
        row,
      })),
      ...(tracking.results as unknown as TrackingItem[]).map((row) => ({
        date: row.cycleDate ?? '9999-12-31',
        source: 'tracking' as const,
        row,
      })),
    ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const page = all.slice(0, query.limit),
      last = page.at(-1);
    return {
      items: page.flatMap((x) => (x.source === 'policy' && x.row.id ? [item(x.row)] : [])),
      previews: page.flatMap((x) => {
        if (x.source !== 'policy' || x.row.id) return [];
        const { customer, policy, renewalAvailableOn } = item(x.row);
        return [{ customer, policy, renewalAvailableOn }];
      }),
      tracking: page.flatMap((x) => (x.source === 'tracking' ? [x.row] : [])),
      nextCursor:
        all.length > query.limit && last
          ? btoa(
              JSON.stringify({
                date: last.date,
                source: last.source,
                id: last.source === 'policy' ? last.row.policy_id : last.row.id,
                binding,
              }),
            )
          : null,
    };
  }
  const rows = await statement.all<Row>();
  if (!rows.success) throw new RenewalCommandError('QUERY_FAILED', 500);
  const current = rows.results.slice(0, query.limit),
    last = current.at(-1);
  return {
    items: current.map(item),
    nextCursor:
      rows.results.length > query.limit && last
        ? btoa(
            JSON.stringify({
              date: portfolio
                ? (last.next_cycle_date ?? '9999-12-31')
                : (last.next_due_at ?? last.end_date),
              id: last.id,
              binding,
            }),
          )
        : null,
  };
}
export async function readRenewal(
  context: AuthenticatedUserContext,
  db: D1Database,
  id: string,
  renewalRead?: RenewalReadAuthorization,
): Promise<RenewalBrowseDetail> {
  if (!key.safeParse(id).success) throw new RenewalCommandError('NOT_FOUND', 404);
  const { where, values } = await renewalReadSelection(context, db, renewalRead);
  where.push('r.id=?');
  values.push(id);
  const row = await db
    .prepare(
      `SELECT ${columns},c.phone,c.email,c.reference_name,
 (SELECT CASE WHEN count(*)=1 THEN min(e.external_key) ELSE NULL END FROM external_customer_references e WHERE e.agency_id=c.agency_id AND e.customer_id=c.id AND e.source_namespace='insurer:'||p.insurer_id) AS insurer_number,
 s.vehicle_id,s.vehicle_version,s.details_json,
 lr.name AS loss_reason_name,CASE WHEN lr.code='OTHER' THEN r.loss_reason_notes END AS loss_note,cu.display_name AS closed_by_name
 ${renewalReadFrom} LEFT JOIN policy_vehicle_snapshots s ON s.agency_id=p.agency_id AND s.policy_id=p.id
 LEFT JOIN loss_reasons lr ON lr.agency_id=r.agency_id AND lr.id=r.loss_reason_id
 LEFT JOIN agency_memberships cm ON cm.agency_id=r.agency_id AND cm.id=r.closed_by_membership_id
 LEFT JOIN users cu ON cu.id=cm.user_id WHERE ${where.join(' AND ')} LIMIT 1`,
    )
    .bind(...values)
    .first<Row>();
  if (!row) throw new RenewalCommandError('NOT_FOUND', 404);
  return {
    ...item(row),
    ...(row.state === 'WON'
      ? await issuedPolicyReference(db, context, row.customer_id, { renewalId: id })
      : {}),
    phone: row.phone,
    email: row.email,
    referenceName: row.reference_name,
    insurerCustomerNumber: row.insurer_number,
    ...(row.closed_at
      ? {
          closure: {
            reason: row.loss_reason_name ?? null,
            note: row.loss_note ?? null,
            closedByName: row.closed_by_name ?? null,
          },
        }
      : {}),
    vehicle: row.vehicle_id
      ? {
          vehicleId: row.vehicle_id,
          vehicleVersion: row.vehicle_version!,
          details: vehicleFieldsSchema.parse(JSON.parse(row.details_json!)),
        }
      : null,
  };
}
import {
  customerIdsMatchingSql,
  customerSearchTokens,
  CustomerSearchTermError,
  prefixUpperBound,
} from '../customers/search-terms';
import { normalizePolicyNumber } from '../policies/validation';
