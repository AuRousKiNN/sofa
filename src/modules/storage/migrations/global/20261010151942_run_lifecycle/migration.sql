CREATE TABLE `run_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` text NOT NULL,
	`host_process_id` integer NOT NULL,
	`kind` text NOT NULL,
	`workflow` text NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`recorded_at` text NOT NULL,
	CONSTRAINT `fk_run_events_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`),
	CONSTRAINT `fk_run_events_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`),
	CONSTRAINT "run_event_state" CHECK(("kind" = 'started' AND "status" = 'running' AND "reason" IS NULL) OR ("kind" = 'finished' AND (("status" = 'success' AND "reason" IS NULL) OR ("status" IN ('fail', 'cancelled') AND "reason" IS NOT NULL AND length("reason") > 0))))
);
--> statement-breakpoint
CREATE TABLE `runs` (
	`run_id` text PRIMARY KEY,
	`project_id` text NOT NULL,
	`workspace_path` text NOT NULL,
	`host_process_id` integer NOT NULL,
	`workflow` text NOT NULL,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text,
	`reason` text,
	CONSTRAINT `fk_runs_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`),
	CONSTRAINT "run_identity" CHECK(length("run_id") > 0 AND length("project_id") > 0 AND length("workspace_path") > 0 AND length("workflow") > 0),
	CONSTRAINT "run_state" CHECK(("status" = 'running' AND "ended_at" IS NULL AND "reason" IS NULL) OR ("status" = 'success' AND "ended_at" IS NOT NULL AND "reason" IS NULL) OR ("status" IN ('fail', 'cancelled') AND "ended_at" IS NOT NULL AND "reason" IS NOT NULL AND length("reason") > 0))
);
--> statement-breakpoint
CREATE INDEX `run_events_run_id_idx` ON `run_events` (`run_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `run_events_host_kind_idx` ON `run_events` (`host_process_id`,`kind`);--> statement-breakpoint
CREATE INDEX `runs_project_workspace_idx` ON `runs` (`project_id`,`workspace_path`);