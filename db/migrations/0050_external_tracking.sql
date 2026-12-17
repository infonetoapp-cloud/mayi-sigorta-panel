-- Public tracking information belongs to the case, never to a personal task.
ALTER TABLE sales_cases ADD COLUMN tracking_key TEXT;
--> statement-breakpoint
ALTER TABLE sales_cases ADD COLUMN tracking_label TEXT;
--> statement-breakpoint
ALTER TABLE sales_cases ADD COLUMN tracking_vehicle_id TEXT;
--> statement-breakpoint
ALTER TABLE sales_cases ADD COLUMN tracking_insurer_id TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX sales_tracking_open ON sales_cases(agency_id, customer_id, branch_id, tracking_key)
  WHERE result='OPEN' AND tracking_key IS NOT NULL;
--> statement-breakpoint
CREATE INDEX sales_tracking_dates ON sales_cases(agency_id,cycle_date,id) WHERE result='OPEN' AND context_kind='NEW_BUSINESS';
--> statement-breakpoint
CREATE TRIGGER sales_tracking_guard BEFORE INSERT ON sales_cases
WHEN NEW.tracking_key IS NOT NULL OR NEW.tracking_label IS NOT NULL OR NEW.tracking_vehicle_id IS NOT NULL OR NEW.tracking_insurer_id IS NOT NULL
BEGIN
  SELECT CASE WHEN NEW.tracking_key IS NULL OR NEW.context_kind <> 'NEW_BUSINESS'
    OR (NEW.predecessor_case_id IS NULL AND NEW.cycle_date IS NULL)
    OR (NEW.tracking_vehicle_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM customer_vehicles v JOIN insurance_branches b ON b.agency_id=v.agency_id AND b.id=NEW.branch_id
      WHERE v.agency_id=NEW.agency_id AND v.customer_id=NEW.customer_id AND v.id=NEW.tracking_vehicle_id
        AND (NEW.predecessor_case_id IS NOT NULL OR (v.status='ACTIVE' AND b.supports_vehicle_details=1))))
    OR (NEW.tracking_insurer_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM insurers i WHERE i.agency_id=NEW.agency_id AND i.id=NEW.tracking_insurer_id
        AND (NEW.predecessor_case_id IS NOT NULL OR i.status='ACTIVE')))
    THEN RAISE(ABORT,'SALES_TRACKING_INVALID') END;
END;
--> statement-breakpoint
CREATE TRIGGER sales_tracking_immutable BEFORE UPDATE OF tracking_key,tracking_label,tracking_vehicle_id,tracking_insurer_id ON sales_cases
WHEN OLD.tracking_key IS NOT NEW.tracking_key OR OLD.tracking_label IS NOT NEW.tracking_label
  OR OLD.tracking_vehicle_id IS NOT NEW.tracking_vehicle_id OR OLD.tracking_insurer_id IS NOT NEW.tracking_insurer_id
BEGIN
  SELECT RAISE(ABORT,'SALES_TRACKING_INVALID');
END;
