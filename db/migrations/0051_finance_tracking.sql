-- Preserve earlier dated rows and their immutable revisions. Undated entries use
-- the recording day only for compatibility with the original NOT NULL column.
ALTER TABLE finance_receivables ADD COLUMN due_known INTEGER NOT NULL DEFAULT 1 CHECK(due_known IN (0,1));
--> statement-breakpoint
ALTER TABLE finance_revisions ADD COLUMN due_known INTEGER NOT NULL DEFAULT 1 CHECK(due_known IN (0,1));
--> statement-breakpoint
ALTER TABLE finance_receivables ADD COLUMN policy_premium_minor INTEGER;
--> statement-breakpoint
ALTER TABLE finance_revisions ADD COLUMN policy_premium_minor INTEGER;
--> statement-breakpoint
-- Grants left by the retired module must never silently regain access.
ALTER TABLE membership_permissions ADD COLUMN finance_approved INTEGER NOT NULL DEFAULT 0 CHECK(finance_approved IN (0,1));
--> statement-breakpoint
ALTER TABLE finance_receivables ADD COLUMN settled_version INTEGER;
--> statement-breakpoint
ALTER TABLE finance_revisions ADD COLUMN settled_version INTEGER;
--> statement-breakpoint
ALTER TABLE finance_receivables ADD COLUMN agreed_minor INTEGER CHECK(agreed_minor >= 0 AND agreed_minor <= amount_minor);
--> statement-breakpoint
ALTER TABLE finance_revisions ADD COLUMN agreed_minor INTEGER CHECK(agreed_minor >= 0 AND agreed_minor <= amount_minor);
--> statement-breakpoint
ALTER TABLE finance_entries ADD COLUMN reference_hash TEXT;
--> statement-breakpoint
CREATE INDEX finance_reference_idx ON finance_entries(agency_id,reference_hash) WHERE reference_hash IS NOT NULL;
--> statement-breakpoint
CREATE INDEX finance_received_idx ON finance_entries(agency_id,received_date,id);
--> statement-breakpoint
CREATE INDEX finance_customer_balance_idx ON finance_receivables(agency_id,customer_id,status);
