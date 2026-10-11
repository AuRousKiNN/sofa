CREATE TABLE `quality_checks` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` text NOT NULL,
	`host_process_id` integer NOT NULL,
	`name` text NOT NULL,
	`area` text NOT NULL,
	`operation` text NOT NULL,
	`argv` text NOT NULL,
	`cwd` text NOT NULL,
	`timeout_seconds` integer NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text,
	`duration_seconds` real,
	`status` text NOT NULL,
	`process_record_id` integer,
	`exit_code` integer,
	`signal` text,
	`stdout_path` text NOT NULL,
	`stderr_path` text NOT NULL,
	`logs_complete` integer DEFAULT false NOT NULL,
	`output_tail` text DEFAULT '' NOT NULL,
	`process_result` text,
	`error` text,
	`cleanup_errors` text DEFAULT '[]' NOT NULL,
	CONSTRAINT `fk_quality_checks_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`),
	CONSTRAINT `fk_quality_checks_process_record_id_processes_id_fk` FOREIGN KEY (`process_record_id`) REFERENCES `processes`(`id`),
	CONSTRAINT "quality_check_metadata" CHECK(length("name") > 0 AND "timeout_seconds" > 0 AND "area" IN ('frontend', 'backend') AND "operation" IN ('lint', 'typecheck', 'build')),
	CONSTRAINT "quality_check_state" CHECK(("status" = 'running' AND "ended_at" IS NULL AND "duration_seconds" IS NULL AND "logs_complete" = 0) OR ("status" IN ('passed', 'failed', 'not-started', 'timed-out', 'cancelled', 'unknown', 'evidence-failed') AND "ended_at" IS NOT NULL AND "duration_seconds" IS NOT NULL)),
	CONSTRAINT "quality_check_passed" CHECK("status" <> 'passed' OR ("logs_complete" = 1 AND "exit_code" = 0 AND "signal" IS NULL AND "error" IS NULL))
);
--> statement-breakpoint
CREATE TABLE `run_checks` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` text NOT NULL,
	`host_process_id` integer NOT NULL,
	`phase_id` integer NOT NULL,
	`check_id` integer NOT NULL,
	`recorded_at` text NOT NULL,
	CONSTRAINT `fk_run_checks_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`),
	CONSTRAINT `fk_run_checks_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`),
	CONSTRAINT `fk_run_checks_phase_id_run_phases_id_fk` FOREIGN KEY (`phase_id`) REFERENCES `run_phases`(`id`),
	CONSTRAINT `fk_run_checks_check_id_quality_checks_id_fk` FOREIGN KEY (`check_id`) REFERENCES `quality_checks`(`id`)
);
--> statement-breakpoint
CREATE INDEX `quality_checks_host_idx` ON `quality_checks` (`host_process_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `run_checks_check_idx` ON `run_checks` (`check_id`);--> statement-breakpoint
CREATE INDEX `run_checks_host_idx` ON `run_checks` (`host_process_id`,`id`);