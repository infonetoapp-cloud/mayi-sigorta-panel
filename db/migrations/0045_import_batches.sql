-- Faz 6 / B2: CLI içe aktarma partileri, satır akıbeti ve günlük yazma kullanımı.
-- Ham kaynak satırı (ad, telefon, e-posta) burada saklanmaz; yalnız hash, karar ve oluşan kayıt kimlikleri tutulur.
CREATE TABLE `import_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`agency_id` text NOT NULL,
	`actor_membership_id` text NOT NULL,
	`source_namespace` text NOT NULL,
	`source_sha256` text NOT NULL,
	`mapping_version` text NOT NULL,
	`parser_version` text NOT NULL,
	`plan_sha256` text NOT NULL,
	`status` text DEFAULT 'PLANNED' NOT NULL,
	`row_count` integer NOT NULL,
	`expected_json` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`agency_id`) REFERENCES `agencies`(`id`) ON UPDATE restrict ON DELETE restrict,
	FOREIGN KEY (`agency_id`, `actor_membership_id`) REFERENCES `agency_memberships`(`agency_id`, `id`) ON UPDATE restrict ON DELETE restrict,
	CONSTRAINT "import_batches_id_nonempty" CHECK(length(trim(`id`)) > 0),
	CONSTRAINT "import_batches_namespace_nonempty" CHECK(length(trim(`source_namespace`)) > 0),
	CONSTRAINT "import_batches_source_sha_shape" CHECK(length(`source_sha256`) = 64 AND `source_sha256` NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "import_batches_plan_sha_shape" CHECK(length(`plan_sha256`) = 64 AND `plan_sha256` NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "import_batches_status_valid" CHECK(`status` IN ('PLANNED', 'COMMITTING', 'COMMITTED')),
	CONSTRAINT "import_batches_row_count_valid" CHECK(`row_count` >= 0),
	CONSTRAINT "import_batches_expected_json" CHECK(json_valid(`expected_json`)),
	CONSTRAINT "import_batches_timestamps_ordered" CHECK(`updated_at` >= `created_at`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `import_batches_agency_id_id_uq` ON `import_batches` (`agency_id`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `import_batches_source_plan_uq` ON `import_batches` (`agency_id`,`source_sha256`,`mapping_version`,`plan_sha256`);
--> statement-breakpoint
CREATE TABLE `import_rows` (
	`batch_id` text NOT NULL,
	`row_no` integer NOT NULL,
	`row_sha256` text NOT NULL,
	`decision` text NOT NULL,
	`status` text NOT NULL,
	`reason_codes` text DEFAULT '[]' NOT NULL,
	`customer_key_sha256` text,
	`policy_key_sha256` text,
	`customer_id` text,
	`policy_id` text,
	`committed_at` text,
	PRIMARY KEY (`batch_id`, `row_no`),
	FOREIGN KEY (`batch_id`) REFERENCES `import_batches`(`id`) ON UPDATE restrict ON DELETE restrict,
	CONSTRAINT "import_rows_row_no_positive" CHECK(`row_no` >= 1),
	CONSTRAINT "import_rows_decision_valid" CHECK(`decision` IN ('CREATE', 'MATCH', 'SKIP', 'REJECT', 'REVIEW', 'CONFLICT')),
	CONSTRAINT "import_rows_status_valid" CHECK(`status` IN ('PENDING', 'COMMITTED', 'FAILED', 'NOT_APPLICABLE')),
	CONSTRAINT "import_rows_reason_codes_json" CHECK(json_valid(`reason_codes`) AND json_type(`reason_codes`) = 'array'),
	CONSTRAINT "import_rows_pending_only_for_create" CHECK(`status` <> 'PENDING' OR `decision` = 'CREATE'),
	CONSTRAINT "import_rows_committed_has_entities" CHECK(`status` <> 'COMMITTED' OR (`customer_id` IS NOT NULL AND `policy_id` IS NOT NULL AND `committed_at` IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `import_rows_batch_status_idx` ON `import_rows` (`batch_id`,`status`,`row_no`);
--> statement-breakpoint
CREATE INDEX `import_rows_policy_idx` ON `import_rows` (`policy_id`);
--> statement-breakpoint
CREATE TABLE `import_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`batch_id` text NOT NULL,
	`utc_day` text NOT NULL,
	`rows_written` integer DEFAULT 0 NOT NULL,
	`rows_committed` integer DEFAULT 0 NOT NULL,
	`started_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`batch_id`) REFERENCES `import_batches`(`id`) ON UPDATE restrict ON DELETE restrict,
	CONSTRAINT "import_runs_day_shape" CHECK(`utc_day` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
	CONSTRAINT "import_runs_counts_valid" CHECK(`rows_written` >= 0 AND `rows_committed` >= 0)
);
--> statement-breakpoint
CREATE INDEX `import_runs_day_idx` ON `import_runs` (`utc_day`);
