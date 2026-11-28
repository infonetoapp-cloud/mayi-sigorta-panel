UPDATE agency_memberships
SET version = version + 1,
    permission_version = permission_version + 1,
    updated_at = max(updated_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
WHERE type = 'MEMBER' AND NOT EXISTS (
  SELECT 1 FROM membership_permissions g
  WHERE g.membership_id = agency_memberships.id
    AND g.permission_code = 'customer.read' AND g.scope = 'AGENCY'
);
--> statement-breakpoint
UPDATE membership_permissions
SET scope = 'AGENCY',
    updated_at = max(updated_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
WHERE permission_code = 'customer.read' AND scope <> 'AGENCY' AND EXISTS (
  SELECT 1 FROM agency_memberships m
  WHERE m.id = membership_permissions.membership_id AND m.type = 'MEMBER'
);
--> statement-breakpoint
INSERT INTO membership_permissions (id, membership_id, permission_code, scope)
SELECT lower(hex(randomblob(16))), id, 'customer.read', 'AGENCY'
FROM agency_memberships
WHERE type = 'MEMBER' AND NOT EXISTS (
  SELECT 1 FROM membership_permissions g
  WHERE g.membership_id = agency_memberships.id AND g.permission_code = 'customer.read'
);
