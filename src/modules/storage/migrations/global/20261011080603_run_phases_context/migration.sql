CREATE TABLE `run_contexts` (
	`host_process_id` integer PRIMARY KEY,
	`run_id` text NOT NULL,
	`snapshot` text NOT NULL,
	`recorded_at` text NOT NULL,
	CONSTRAINT `fk_run_contexts_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`),
	CONSTRAINT `fk_run_contexts_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`)
);
--> statement-breakpoint
CREATE TABLE `run_diagnostics` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` text NOT NULL,
	`host_process_id` integer NOT NULL,
	`phase_id` integer,
	`kind` text NOT NULL,
	`location` text NOT NULL,
	`error` text NOT NULL,
	`recorded_at` text NOT NULL,
	CONSTRAINT `fk_run_diagnostics_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`),
	CONSTRAINT `fk_run_diagnostics_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`),
	CONSTRAINT `fk_run_diagnostics_phase_id_run_phases_id_fk` FOREIGN KEY (`phase_id`) REFERENCES `run_phases`(`id`),
	CONSTRAINT "run_diagnostic_kind" CHECK("kind" IN ('failure', 'cleanup'))
);
--> statement-breakpoint
CREATE TABLE `run_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` text NOT NULL,
	`host_process_id` integer NOT NULL,
	`phase_id` integer,
	`payload` text NOT NULL,
	`path` text NOT NULL,
	`recorded_at` text NOT NULL,
	CONSTRAINT `fk_run_logs_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`),
	CONSTRAINT `fk_run_logs_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`),
	CONSTRAINT `fk_run_logs_phase_id_run_phases_id_fk` FOREIGN KEY (`phase_id`) REFERENCES `run_phases`(`id`)
);
--> statement-breakpoint
CREATE TABLE `run_phases` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` text NOT NULL,
	`host_process_id` integer NOT NULL,
	`sequence` integer NOT NULL,
	`info` text NOT NULL,
	`status` text NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text,
	`result` text,
	`error` text,
	CONSTRAINT `fk_run_phases_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`),
	CONSTRAINT `fk_run_phases_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`),
	CONSTRAINT "run_phase_state" CHECK(("status" = 'running' AND "ended_at" IS NULL AND "result" IS NULL AND "error" IS NULL) OR ("status" = 'success' AND "ended_at" IS NOT NULL AND "result" IS NOT NULL AND "error" IS NULL) OR ("status" IN ('fail', 'cancelled') AND "ended_at" IS NOT NULL AND "result" IS NULL AND "error" IS NOT NULL)),
	CONSTRAINT "run_phase_sequence" CHECK("sequence" > 0)
);
--> statement-breakpoint
CREATE TABLE `run_workspace_commands` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` text NOT NULL,
	`host_process_id` integer NOT NULL,
	`details` text NOT NULL,
	`stdout_path` text NOT NULL,
	`stderr_path` text NOT NULL,
	`recorded_at` text NOT NULL,
	CONSTRAINT `fk_run_workspace_commands_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`),
	CONSTRAINT `fk_run_workspace_commands_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `run_phases_sequence_idx` ON `run_phases` (`run_id`,`sequence`);--> statement-breakpoint
CREATE INDEX `run_phases_host_idx` ON `run_phases` (`host_process_id`);