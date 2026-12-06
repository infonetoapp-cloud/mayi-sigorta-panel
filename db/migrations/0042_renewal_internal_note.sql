DROP TRIGGER renewal_interactions_validate_insert;--> statement-breakpoint
CREATE TRIGGER renewal_interactions_validate_insert
BEFORE INSERT ON renewal_interactions
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM renewal_opportunities renewal
    JOIN policies source_policy ON source_policy.agency_id=renewal.agency_id
      AND source_policy.id=renewal.expiring_policy_id
    JOIN customers customer ON customer.agency_id=source_policy.agency_id
      AND customer.id=source_policy.customer_id
    WHERE renewal.agency_id=NEW.agency_id AND renewal.id=NEW.renewal_id
      AND customer.id=NEW.customer_id AND customer.archived_at IS NULL
  ) THEN RAISE(ABORT,'RENEWAL_INTERACTION_TARGET_INVALID') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM customers customer
    WHERE customer.agency_id=NEW.agency_id AND customer.id=NEW.customer_id
      AND ((customer.type='COMPANY' AND ((NEW.company_contact_id IS NULL AND NEW.outcome<>'NOTE') OR (NEW.company_contact_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM company_contacts contact WHERE contact.agency_id=NEW.agency_id
          AND contact.id=NEW.company_contact_id AND contact.customer_id=NEW.customer_id
          AND contact.status='ACTIVE'))))
        OR (customer.type='INDIVIDUAL' AND NEW.company_contact_id IS NOT NULL))
  ) THEN RAISE(ABORT,'RENEWAL_INTERACTION_COMPANY_CONTACT_INVALID') END;
END;
