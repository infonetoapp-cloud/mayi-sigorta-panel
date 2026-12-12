/** Trace only current loss decisions. UNION also terminates a malformed circular chain. */
export function originalRenewalId(sale: 's' | 'n') {
  return `(WITH RECURSIVE lineage(id, parent_id, revision_id, renewal_id) AS (
    SELECT ${sale}.id, ${sale}.predecessor_case_id, ${sale}.origin_result_revision_id, NULL
    WHERE ${sale}.context_kind='NEW_BUSINESS' AND ${sale}.predecessor_case_id IS NOT NULL
    UNION
    SELECT parent.id, parent.predecessor_case_id, parent.origin_result_revision_id, parent.renewal_id
    FROM lineage child
    JOIN sales_cases parent ON parent.agency_id=${sale}.agency_id AND parent.id=child.parent_id
      AND parent.customer_id=${sale}.customer_id AND parent.branch_id=${sale}.branch_id
      AND parent.current_result_id=child.revision_id
    JOIN sales_case_result_revisions decision ON decision.agency_id=parent.agency_id
      AND decision.id=child.revision_id AND decision.case_id=parent.id
      AND decision.followup_case_id=child.id AND decision.kind='LOST'
    WHERE parent.context_kind='RENEWAL' OR parent.result='LOST'
  ) SELECT renewal_id FROM lineage WHERE renewal_id IS NOT NULL)`;
}

export function successorCovered(date: string) {
  return `EXISTS (
    SELECT 1 FROM renewal_opportunities renewal
    JOIN policies source ON source.agency_id=renewal.agency_id AND source.id=renewal.expiring_policy_id
    WHERE s.predecessor_case_id IS NOT NULL AND renewal.agency_id=s.agency_id
      AND renewal.id=${originalRenewalId('s')} AND renewal.state='LOST'
      AND ${nextCycleCovered('source', 'renewal', date)}
  )`;
}

/** A shared customer or branch alone does not establish that two overlapping policies cover the same risk. */
export function nextCycleCovered(policy: string, renewal: string, date: string) {
  return `EXISTS (
    SELECT 1 FROM policies replacement
    WHERE replacement.agency_id=${policy}.agency_id AND replacement.customer_id=${policy}.customer_id
      AND replacement.id<>${policy}.id AND replacement.status='ACTIVE' AND replacement.archived_at IS NULL
      AND replacement.start_date>${policy}.start_date
      AND replacement.start_date<=${date} AND replacement.end_date>=${date}
      AND (
        EXISTS(SELECT 1 FROM renewal_policy_links rl WHERE rl.agency_id=replacement.agency_id
          AND rl.renewal_id=${renewal}.id AND rl.new_policy_id=replacement.id AND rl.status='ACTIVE')
        OR (replacement.branch_id=${policy}.branch_id AND EXISTS(
          SELECT 1 FROM policy_vehicle_snapshots old_vehicle
          JOIN policy_vehicle_snapshots new_vehicle ON new_vehicle.agency_id=old_vehicle.agency_id
            AND new_vehicle.vehicle_id=old_vehicle.vehicle_id AND new_vehicle.policy_id=replacement.id
          WHERE old_vehicle.agency_id=${policy}.agency_id AND old_vehicle.policy_id=${policy}.id
        ))
      )
  )`;
}
