CREATE TABLE `resource_occupancies` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`resource_kind` text NOT NULL,
	`project_id` text NOT NULL,
	`resource_key` text NOT NULL,
	`access` text NOT NULL,
	`run_id` text NOT NULL,
	`host_process_id` integer NOT NULL,
	`acquired_at` text NOT NULL,
	CONSTRAINT `fk_resource_occupancies_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`),
	CONSTRAINT "occupancy_access" CHECK("access" IN ('read', 'write')),
	CONSTRAINT "occupancy_kind" CHECK("resource_kind" IN ('run', 'workspace', 'installation', 'document', 'acceptance-history')),
	CONSTRAINT "occupancy_resource" CHECK(length("resource_key") > 0 AND length("run_id") > 0 AND (("resource_kind" = 'run' AND "project_id" = '' AND "resource_key" = "run_id" AND "access" = 'write') OR ("resource_kind" <> 'run' AND length("project_id") > 0)))
);
--> statement-breakpoint
CREATE INDEX `occupancies_resource_idx` ON `resource_occupancies` (`resource_kind`,`project_id`,`resource_key`);--> statement-breakpoint
CREATE INDEX `occupancies_run_id_idx` ON `resource_occupancies` (`run_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `occupancies_host_resource_idx` ON `resource_occupancies` (`host_process_id`,`resource_kind`,`project_id`,`resource_key`);