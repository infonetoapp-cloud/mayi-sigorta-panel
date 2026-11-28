CREATE TABLE `renewal_interaction_followups` (
	`interaction_id` text PRIMARY KEY NOT NULL,
	`agency_id` text NOT NULL,
	`task_id` text NOT NULL,
	FOREIGN KEY (`agency_id`,`interaction_id`) REFERENCES `renewal_interactions`(`agency_id`,`id`) ON UPDATE restrict ON DELETE restrict,
	FOREIGN KEY (`agency_id`,`task_id`) REFERENCES `tasks`(`agency_id`,`id`) ON UPDATE restrict ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `renewal_interaction_followups_task_uq` ON `renewal_interaction_followups` (`agency_id`,`task_id`);
--> statement-breakpoint
CREATE TRIGGER renewal_interaction_followups_verify_insert
BEFORE INSERT ON renewal_interaction_followups
WHEN NOT EXISTS (
  SELECT 1 FROM renewal_interactions i JOIN tasks t
    ON t.agency_id=i.agency_id AND t.renewal_id=i.renewal_id AND t.customer_id=i.customer_id
  WHERE i.agency_id=NEW.agency_id AND i.id=NEW.interaction_id AND t.id=NEW.task_id
    AND t.kind='RENEWAL_FOLLOWUP' AND t.actor_kind='USER'
    AND t.created_by_user_id=i.actor_user_id AND t.created_by_membership_id=i.actor_membership_id
    AND t.created_at=i.created_at
)
BEGIN
  SELECT RAISE(ABORT,'RENEWAL_INTERACTION_FOLLOWUP_MISMATCH');
END;
--> statement-breakpoint
CREATE TRIGGER renewal_interaction_followups_no_update
BEFORE UPDATE ON renewal_interaction_followups
BEGIN
  SELECT RAISE(ABORT,'RENEWAL_INTERACTION_FOLLOWUP_IMMUTABLE');
END;
--> statement-breakpoint
CREATE TRIGGER renewal_interaction_followups_no_delete
BEFORE DELETE ON renewal_interaction_followups
BEGIN
  SELECT RAISE(ABORT,'RENEWAL_INTERACTION_FOLLOWUP_IMMUTABLE');
END;
--> statement-breakpoint
INSERT INTO renewal_interaction_followups(agency_id,interaction_id,task_id)
SELECT DISTINCT i.agency_id,i.id,t.id
FROM operation_receipts o
JOIN renewal_interactions i ON i.agency_id=o.agency_id AND i.created_at=o.created_at
  AND i.actor_user_id=o.actor_user_id AND i.actor_membership_id=o.actor_membership_id
  AND i.id=json_extract(o.response_body,'$.interactionId')
  AND i.renewal_id=json_extract(o.response_body,'$.renewalId')
JOIN tasks t ON t.agency_id=i.agency_id AND t.renewal_id=i.renewal_id AND t.customer_id=i.customer_id
  AND t.id=json_extract(o.response_body,'$.followup.replacementTaskId')
  AND t.kind='RENEWAL_FOLLOWUP' AND t.created_at=o.created_at
WHERE o.action='renewal.interaction.create' AND o.status='COMPLETED' AND o.response_status=201
  AND EXISTS (
    SELECT 1 FROM audit_events a
    WHERE a.agency_id=o.agency_id AND a.actor_user_id=o.actor_user_id
      AND a.actor_membership_id=o.actor_membership_id AND a.idempotency_key=o.idempotency_key
      AND a.created_at=o.created_at AND a.action='renewal.interaction.created' AND a.outcome='SUCCESS'
      AND a.target_type='renewal_opportunities' AND a.target_id=i.renewal_id
  );
