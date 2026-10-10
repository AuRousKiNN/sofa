CREATE TABLE `processes` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` text NOT NULL,
	`host_process_id` integer,
	`kind` text NOT NULL,
	`pid` integer NOT NULL,
	`start_marker` text,
	`command` text NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text,
	`exit_code` integer,
	`signal` text,
	CONSTRAINT `fk_processes_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`)
);
--> statement-breakpoint
CREATE INDEX `processes_run_id_idx` ON `processes` (`run_id`);--> statement-breakpoint
CREATE INDEX `processes_host_process_id_idx` ON `processes` (`host_process_id`);