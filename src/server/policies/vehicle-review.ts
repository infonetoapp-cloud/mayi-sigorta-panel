// Check the snapshot by policy id first. A current vehicle can be skipped before loading
// the customer, product and insurer. The same relationship is used for the displayed reason.
const snapshotRelation = (policy: 'p' | 'x') => `FROM policy_vehicle_snapshots snapshot
    LEFT JOIN customer_vehicles current_vehicle
      ON current_vehicle.agency_id=snapshot.agency_id AND current_vehicle.customer_id=snapshot.customer_id
      AND current_vehicle.id=snapshot.vehicle_id AND current_vehicle.status='ACTIVE'
    WHERE snapshot.agency_id=${policy}.agency_id AND snapshot.policy_id=${policy}.id
      AND snapshot.customer_id=${policy}.customer_id`;

export const requiresVehicleReview = `p.status='ACTIVE' AND p.archived_at IS NULL
  AND b.supports_vehicle_details=1 AND c.archived_at IS NULL
  AND NOT EXISTS (SELECT 1 ${snapshotRelation('p')} AND current_vehicle.version=snapshot.vehicle_version)`;

/** This is a review hint. Only the original snapshot identifies the policy's vehicle. */
export function vehicleIssueSql(policy: 'p' | 'x') {
  return `CASE WHEN b.supports_vehicle_details=1 AND ${policy}.status='ACTIVE'
    AND ${policy}.archived_at IS NULL AND c.archived_at IS NULL
    THEN nullif(coalesce((SELECT CASE WHEN current_vehicle.id IS NULL THEN 'INACTIVE'
      WHEN current_vehicle.version<>snapshot.vehicle_version THEN 'CHANGED'
      ELSE 'OK' END
    ${snapshotRelation(policy)}),'MISSING'),'OK') END`;
}
