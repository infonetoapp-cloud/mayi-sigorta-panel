import { plateSql } from '../customers/portfolio-search';
import { sharedDate } from './shared-date';
import { z } from 'zod';
import { istanbulToday, validBirthDate } from '../../shared/customer-profile';
import { normalizePlate } from '../../shared/vehicles';
import type { TrackingPage, TrackingItem } from '../../shared/sales';
import type { AuthenticatedUserContext } from '../auth/identity';
import { computePayloadHash } from '../mutations/canonical';
import {
  customerIdsMatchingSql,
  customerSearchTokens,
  CustomerSearchTermError,
} from '../customers/search-terms';
import { trackingSource, nextCycleCovered } from './next-cycle-coverage';
import { renewalReadGate } from './renewal-source';
import { member, salesGate, SalesError } from './service';

const day = z.string().refine(validBirthDate);
const query = z
  .strictObject({
    tracking: z.enum(['due', 'external', 'customer']),
    customerId: z.string().min(1).max(128).optional(),
    q: z.string().trim().max(200).optional(),
    from: day.optional(),
    to: day.optional(),
    cursor: z.string().max(1200).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(5),
  })
  .refine((v) => v.tracking !== 'customer' || !!v.customerId);

// A shared date is independent of all private task details, including reassignment and rescheduling.
export type InboxPosition = { date: string; id: string; source: 'policy' | 'tracking' };
export async function prepareTracking(
  db: D1Database,
  ctx: AuthenticatedUserContext,
  raw: unknown,
  inbox?: { today: string; skipLate: boolean; after?: InboxPosition },
) {
  const q = query.parse(raw),
    m = member(ctx),
    gate = salesGate(ctx),
    // Date changes and outcomes use the same shared, case-bound authority.
    resolve = salesGate(ctx, true, 'shared-update'),
    correct = resolve;
  const windowDays = inbox
    ? 15
    : ((await db
        .prepare('SELECT renewal_window_days FROM agency_settings WHERE agency_id=?')
        .bind(m.agencyId)
        .first<number>('renewal_window_days')) ?? 30);
  const today = inbox?.today ?? istanbulToday(new Date());
  const filters = ['s.agency_id=?', 'c.archived_at IS NULL', gate.sql];
  const args: unknown[] = [
    m.agencyId,
    m.agencyId,
    ...resolve.args,
    ...correct.args,
    m.agencyId,
    ...gate.args,
  ];
  const date = inbox
    ? "coalesce(s.cycle_date,'9999-12-31')"
    : "coalesce(s.cycle_date,'0001-01-01')";
  const manualDay =
    "s.date_basis='MANUAL' AND s.predecessor_case_id IS NULL AND s.legacy_id IS NULL";
  // The ordinary portfolio already renders linked renewal successors.
  if (q.tracking === 'external')
    filters.push(
      '(s.legacy_id IS NOT NULL OR s.tracking_key IS NOT NULL OR s.original_id IS NULL)',
    );
  filters.push(
    `(s.original_id IS NULL OR (r.state='LOST' AND p.branch_id=s.branch_id AND ${renewalReadGate} AND NOT ${nextCycleCovered('p', 'r', 's.cycle_date')}))`,
  );
  if (inbox?.skipLate && !q.q) {
    filters.push('(s.cycle_date IS NULL OR s.cycle_date>=?)');
    args.push(today);
  }
  if (inbox?.after) {
    const { date: previous, id, source } = inbox.after;
    if (source === 'policy') {
      filters.push(date + '>=?');
      args.push(previous);
    } else {
      filters.push(`(${date},s.id)>(?,?)`);
      args.push(previous, id);
    }
  }
  if (q.tracking === 'due' && !(inbox && q.q)) {
    filters.push(
      `(${inbox ? 's.cycle_date IS NULL OR' : 's.cycle_date IS NOT NULL AND'} s.cycle_date<=date(?, '+' || CASE WHEN ${manualDay} THEN 0 ELSE ? END || ' days'))`,
    );
    args.push(today, windowDays);
  }
  if (q.customerId) {
    filters.push('s.customer_id=?');
    args.push(q.customerId);
  }
  if (q.from) {
    filters.push('s.cycle_date>=?');
    args.push(q.from);
  }
  if (q.to) {
    filters.push('s.cycle_date<=?');
    args.push(q.to);
  }
  if (q.q) {
    const tests = [
      "instr(upper(coalesce(p.policy_number,'')),upper(?))>0",
      "instr(upper(coalesce(s.tracking_label,'')),upper(?))>0",
    ];
    args.push(q.q, q.q);
    const plate = normalizePlate(q.q);
    if (plate) {
      tests.push(
        `instr(${plateSql("coalesce(json_extract(v.details_json,'$.plate'),json_extract(pv.details_json,'$.plate'),'')")},?)>0 OR instr(p.normalized_policy_number,?)>0`,
      );
      args.push(plate, plate);
    }
    try {
      const match = customerIdsMatchingSql(m.agencyId, customerSearchTokens(q.q));
      tests.push(`s.customer_id IN (${match.sql})`);
      args.push(...match.params);
    } catch (e) {
      if (!(e instanceof CustomerSearchTermError)) throw e;
    }
    filters.push('(' + tests.join(' OR ') + ')');
  }
  const fingerprint = await computePayloadHash({
    params: Object.fromEntries(Object.entries(q).filter(([k]) => k !== 'cursor')),
    agency: m.agencyId,
    actor: m.id,
    version: m.permissionVersion,
  });
  if (q.cursor) {
    try {
      const [, previous, id] = z
        .tuple([z.literal(fingerprint), day, z.string().min(1).max(128)])
        .parse(JSON.parse(atob(q.cursor)));
      filters.push(`(${date},s.id)>(?,?)`);
      args.push(previous, id);
    } catch {
      throw new SalesError('INVALID_CURSOR', 400);
    }
  }
  // Historical losses can predate sales cases. Use a read-only anniversary until an
  // employee verifies it. Never resurrect an explicit decision not to follow up.
  const statement = db
    .prepare(
      `WITH candidates AS (
   SELECT s.id,s.agency_id,s.customer_id,s.branch_id,${sharedDate('s')} cycle_date,${sharedDate('s', true)} date_basis,s.data_classification,s.version,s.active_task_id,
     s.tracking_key,s.tracking_label,s.tracking_insurer_id,s.tracking_vehicle_id,s.predecessor_case_id,
     NULL legacy_id,${trackingSource} original_id
   FROM sales_cases s WHERE s.agency_id=? AND s.context_kind='NEW_BUSINESS' AND s.result='OPEN'
   UNION ALL
   SELECT old.id,old.agency_id,src.customer_id,src.branch_id,
     CASE WHEN src.status='ACTIVE' AND src.archived_at IS NULL THEN
       CASE WHEN strftime('%m-%d',src.end_date)='02-29' THEN date(src.end_date,'+1 year','-1 day') ELSE date(src.end_date,'+1 year') END END,
     'MANUAL',branch.data_classification,NULL,NULL,NULL,NULL,NULL,NULL,NULL,old.id,old.id
   FROM renewal_opportunities old JOIN policies src ON src.agency_id=old.agency_id AND src.id=old.expiring_policy_id
   JOIN insurance_branches branch ON branch.agency_id=src.agency_id AND branch.id=src.branch_id
   WHERE old.agency_id=? AND old.state='LOST'
    AND NOT EXISTS(SELECT 1 FROM loss_reasons lr WHERE lr.agency_id=old.agency_id AND lr.id=old.loss_reason_id AND lr.code='VEHICLE_SOLD')
    AND NOT EXISTS(SELECT 1 FROM sales_cases d WHERE d.agency_id=old.agency_id AND d.renewal_id=old.id AND d.current_result_id IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM sales_cases d WHERE d.agency_id=old.agency_id AND d.customer_id=src.customer_id AND d.tracking_key='renewal:'||old.id AND d.result<>'VOIDED')
 ) SELECT s.id,s.version caseVersion,
 EXISTS(SELECT 1 FROM tasks t WHERE t.agency_id=s.agency_id AND t.id=s.active_task_id AND t.status='OPEN' AND ${resolve.sql}) canResolve,
 EXISTS(SELECT 1 FROM tasks t WHERE t.agency_id=s.agency_id AND t.id=s.active_task_id AND t.status='OPEN' AND ${correct.sql}) canCorrectDate,
 c.id customerId,c.display_name customerName,b.name branchName,
   b.id branchId,coalesce(s.tracking_vehicle_id,pv.vehicle_id) vehicleId,coalesce((${manualDay}),0) manualDay,
   CASE WHEN s.legacy_id IS NOT NULL THEN CASE WHEN s.cycle_date IS NOT NULL OR (p.status='CANCELLED' AND p.archived_at IS NULL) THEN 'LEGACY' ELSE 'REVIEW' END
     WHEN s.original_id IS NOT NULL OR s.tracking_key LIKE 'renewal:%' THEN 'RENEWAL'
     WHEN s.tracking_key IS NOT NULL THEN 'EXTERNAL' ELSE 'CASE' END origin,
   s.cycle_date cycleDate,s.date_basis dateBasis,s.tracking_label trackingLabel,
   s.tracking_key IS NOT NULL external,i.name insurerName,p.policy_number policyNumber,
   coalesce(json_extract(v.details_json,'$.plate'),json_extract(pv.details_json,'$.plate')) plate
   FROM candidates s JOIN customers c ON c.agency_id=s.agency_id AND c.id=s.customer_id
   JOIN insurance_branches b ON b.agency_id=s.agency_id AND b.id=s.branch_id
   JOIN agency_memberships m ON m.agency_id=s.agency_id JOIN users u ON u.id=m.user_id JOIN agencies a ON a.id=m.agency_id
   LEFT JOIN customer_vehicles v ON v.agency_id=s.agency_id AND v.customer_id=s.customer_id AND v.id=s.tracking_vehicle_id
   LEFT JOIN renewal_opportunities r ON r.agency_id=s.agency_id AND r.id=s.original_id
   LEFT JOIN policies p ON p.agency_id=s.agency_id AND p.customer_id=s.customer_id AND p.id=r.expiring_policy_id
   LEFT JOIN insurance_branches pb ON pb.agency_id=p.agency_id AND pb.id=p.branch_id
   LEFT JOIN policy_vehicle_snapshots pv ON pv.agency_id=p.agency_id AND pv.policy_id=p.id
   LEFT JOIN insurers i ON i.agency_id=s.agency_id AND i.id=coalesce(s.tracking_insurer_id,p.insurer_id)
   WHERE ${filters.join(' AND ')} ORDER BY ${date},s.id LIMIT ?`,
    )
    .bind(...args, q.limit + 1);
  return { statement, q, windowDays, fingerprint };
}
export async function listTracking(
  db: D1Database,
  ctx: AuthenticatedUserContext,
  raw: unknown,
): Promise<TrackingPage> {
  const { statement, q, windowDays, fingerprint } = await prepareTracking(db, ctx, raw);
  const rows = await statement.all<TrackingItem>();
  const items = rows.results.slice(0, q.limit),
    last = items.at(-1);
  return {
    items,
    renewalWindowDays: windowDays,
    nextCursor:
      last && rows.results.length > q.limit
        ? btoa(JSON.stringify([fingerprint, last.cycleDate ?? '0001-01-01', last.id]))
        : null,
  };
}
