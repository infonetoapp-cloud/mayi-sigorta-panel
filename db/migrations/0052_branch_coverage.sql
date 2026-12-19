-- Backfill missing pairs only. An inactive or custom product is an explicit catalog choice.
INSERT INTO insurance_products (id, agency_id, insurer_id, branch_id, code, name)
SELECT lower(hex(randomblob(16))), b.agency_id, i.id, b.id, 'ORTAK_' || upper(hex(randomblob(12))), b.name
FROM insurance_branches b
JOIN insurers i ON i.agency_id = b.agency_id AND i.status = 'ACTIVE'
WHERE b.status = 'ACTIVE'
  AND NOT EXISTS (
    SELECT 1 FROM insurance_products p
    WHERE p.agency_id = b.agency_id AND p.insurer_id = i.id AND p.branch_id = b.id
  );
