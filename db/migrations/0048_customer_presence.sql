-- Temporary customer views. A tab may release only its own view.
CREATE TABLE customer_presence (
  agency_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  membership_id TEXT NOT NULL,
  view_id TEXT NOT NULL,
  view_until INTEGER NOT NULL,
  PRIMARY KEY (agency_id, customer_id, membership_id, view_id),
  FOREIGN KEY (agency_id, customer_id) REFERENCES customers(agency_id, id) ON DELETE CASCADE,
  FOREIGN KEY (agency_id, membership_id) REFERENCES agency_memberships(agency_id, id) ON DELETE CASCADE
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX customer_presence_expiry ON customer_presence(agency_id,view_until);
