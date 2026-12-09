-- Y4: Arka plan işlerinin (yenileme üretimi, toplu içe aktarma) UTC günü başına ortak yazma defteri.
-- D1 Free günlük yazma sınırı hesap geneli olduğundan defter acenteye bağlı değildir; iş verisi tutmaz.
CREATE TABLE `daily_write_budget` (
	`utc_day` text NOT NULL,
	`source` text NOT NULL,
	`rows_written` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`utc_day`, `source`),
	CONSTRAINT `daily_write_budget_day_check` CHECK(length(`utc_day`) = 10 AND date(`utc_day`) = `utc_day`),
	CONSTRAINT `daily_write_budget_source_check` CHECK(`source` IN ('RENEWAL_GENERATION', 'IMPORT')),
	CONSTRAINT `daily_write_budget_rows_check` CHECK(`rows_written` >= 0)
) WITHOUT ROWID;
