ALTER TABLE `customers` ADD `occupation` text;--> statement-breakpoint
ALTER TABLE `customers` ADD `occupation_search_key` text;--> statement-breakpoint
CREATE INDEX `customers_agency_birth_date_idx` ON `customers` (`agency_id`,`type`,`birth_date`);--> statement-breakpoint
CREATE INDEX `customers_agency_occupation_idx` ON `customers` (`agency_id`,`occupation_search_key`);