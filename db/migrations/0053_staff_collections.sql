-- One-off change for the single-agency installation. No role, scope or correction changes.
-- Bump both versions first. The session trigger invalidates only affected employees.
UPDATE agency_memberships AS m
SET version = version + 1, permission_version = permission_version + 1
WHERE m.type = 'MEMBER' AND m.status = 'ACTIVE'
  AND (SELECT count(*) FROM agencies) = 1
  AND EXISTS (SELECT 1 FROM agencies a WHERE a.id = m.agency_id AND a.status = 'ACTIVE')
  AND EXISTS (SELECT 1 FROM users u WHERE u.id = m.user_id AND u.status = 'ACTIVE')
  AND (SELECT count(*) FROM membership_permissions p WHERE p.membership_id = m.id
    AND p.permission_code IN ('customer.read','policy.read') AND p.scope IN ('ASSIGNED','AGENCY')) = 2
  AND (SELECT count(*) FROM membership_permissions p WHERE p.membership_id = m.id
    AND p.permission_code IN ('finance.read','finance.manage') AND p.scope='UNSCOPED'
    AND p.finance_approved=1) < 2;
--> statement-breakpoint
UPDATE membership_permissions SET finance_approved=1
WHERE permission_code IN ('finance.read','finance.manage') AND scope='UNSCOPED'
  AND finance_approved=0 AND membership_id IN (
  SELECT m.id FROM agency_memberships m WHERE m.type = 'MEMBER' AND m.status = 'ACTIVE'
  AND (SELECT count(*) FROM agencies) = 1
  AND EXISTS (SELECT 1 FROM agencies a WHERE a.id = m.agency_id AND a.status = 'ACTIVE')
  AND EXISTS (SELECT 1 FROM users u WHERE u.id = m.user_id AND u.status = 'ACTIVE')
  AND (SELECT count(*) FROM membership_permissions p WHERE p.membership_id = m.id
    AND p.permission_code IN ('customer.read','policy.read') AND p.scope IN ('ASSIGNED','AGENCY')) = 2
);
--> statement-breakpoint
INSERT INTO membership_permissions(id,membership_id,permission_code,scope,finance_approved)
SELECT lower(hex(randomblob(16))),m.id,d.code,'UNSCOPED',1
FROM agency_memberships m CROSS JOIN (SELECT 'finance.read' AS code UNION ALL SELECT 'finance.manage') d
WHERE m.type = 'MEMBER' AND m.status = 'ACTIVE'
  AND (SELECT count(*) FROM agencies) = 1
  AND EXISTS (SELECT 1 FROM agencies a WHERE a.id = m.agency_id AND a.status = 'ACTIVE')
  AND EXISTS (SELECT 1 FROM users u WHERE u.id = m.user_id AND u.status = 'ACTIVE')
  AND (SELECT count(*) FROM membership_permissions p WHERE p.membership_id = m.id
    AND p.permission_code IN ('customer.read','policy.read') AND p.scope IN ('ASSIGNED','AGENCY')) = 2
  AND NOT EXISTS (SELECT 1 FROM membership_permissions p
    WHERE p.membership_id=m.id AND p.permission_code=d.code);
