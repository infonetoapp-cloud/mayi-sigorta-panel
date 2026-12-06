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
