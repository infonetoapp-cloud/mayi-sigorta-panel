// Use the policy snapshot, not the customer's latest vehicle. Keep VIN and engine details out of lists.
export const vehicleLabelSql = `(SELECT coalesce(nullif(trim(json_extract(v.details_json,'$.plate')),''),
  nullif(trim(coalesce(json_extract(v.details_json,'$.brand'),'')||' '||coalesce(json_extract(v.details_json,'$.model'),'')),''),
  'Plaka belirtilmedi') FROM policy_vehicle_snapshots v WHERE v.agency_id=p.agency_id AND v.policy_id=p.id)`;
