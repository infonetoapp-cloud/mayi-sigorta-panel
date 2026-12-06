ALTER TABLE policies ADD COLUMN single_installment_count INTEGER
  CONSTRAINT policies_single_installment CHECK(single_installment_count IS NULL OR (single_installment_count = 1 AND installment_count IS NULL));
--> statement-breakpoint
WITH choices(code, name, installments) AS (VALUES
  ('CRM_VIRTUAL_POS','Sanal POS',1),
  ('CRM_MAIL_ORDER','Mail Order',1),
  ('CRM_CASH_TRANSFER','Havale / Nakit',0),
  ('CRM_OPEN_TERM','Açık vade',0)
)
INSERT INTO payment_methods(id,agency_id,code,name,supports_installments,max_installments)
SELECT lower(hex(randomblob(16))), a.id, options.code, options.name, options.installments, 9
FROM agencies a CROSS JOIN choices options
WHERE NOT EXISTS (
  SELECT 1 FROM payment_methods pm WHERE pm.agency_id=a.id AND pm.code=options.code
);
--> statement-breakpoint
DROP TRIGGER policies_installment_guard_insert;
--> statement-breakpoint
DROP TRIGGER policies_installment_guard_update;
--> statement-breakpoint
CREATE TRIGGER policies_installment_guard_insert
BEFORE INSERT ON policies
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM payment_methods pm
    WHERE pm.agency_id=NEW.agency_id AND pm.id=NEW.payment_method_id AND CASE
      WHEN pm.code IN ('CRM_VIRTUAL_POS','CRM_MAIL_ORDER') THEN
        COALESCE(NEW.single_installment_count,NEW.installment_count) BETWEEN 1 AND 9
      WHEN pm.code IN ('CRM_CASH_TRANSFER','CRM_OPEN_TERM') THEN
        NEW.single_installment_count IS NULL AND NEW.installment_count IS NULL
      ELSE NEW.single_installment_count IS NULL AND
        ((pm.supports_installments=0 AND NEW.installment_count IS NULL) OR
         (pm.supports_installments=1 AND NEW.installment_count BETWEEN 2 AND pm.max_installments))
    END
  ) THEN RAISE(ABORT,'POLICY_INSTALLMENT_SEMANTICS_INVALID') END;
END;
--> statement-breakpoint
CREATE TRIGGER policies_installment_guard_update
BEFORE UPDATE OF payment_method_id, installment_count, single_installment_count ON policies
BEGIN
  SELECT CASE WHEN OLD.status <> 'ACTIVE' AND NEW.single_installment_count IS NOT OLD.single_installment_count
    THEN RAISE(ABORT,'POLICY_TERMINAL_CONTRACT_IMMUTABLE') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM payment_methods pm
    WHERE pm.agency_id=NEW.agency_id AND pm.id=NEW.payment_method_id AND CASE
      WHEN pm.code IN ('CRM_VIRTUAL_POS','CRM_MAIL_ORDER') THEN
        COALESCE(NEW.single_installment_count,NEW.installment_count) BETWEEN 1 AND 9
      WHEN pm.code IN ('CRM_CASH_TRANSFER','CRM_OPEN_TERM') THEN
        NEW.single_installment_count IS NULL AND NEW.installment_count IS NULL
      ELSE NEW.single_installment_count IS NULL AND
        ((pm.supports_installments=0 AND NEW.installment_count IS NULL) OR
         (pm.supports_installments=1 AND NEW.installment_count BETWEEN 2 AND pm.max_installments))
    END
  ) THEN RAISE(ABORT,'POLICY_INSTALLMENT_SEMANTICS_INVALID') END;
END;
