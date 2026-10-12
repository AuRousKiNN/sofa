CREATE TABLE `decomposition_bindings` (
	`run_id` text PRIMARY KEY,
	`project_id` text NOT NULL,
	`workspace_path` text NOT NULL,
	`spec_path` text NOT NULL,
	`spec_sha256` text NOT NULL,
	`output_directory` text NOT NULL,
	CONSTRAINT `fk_decomposition_bindings_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`)
);
--> statement-breakpoint
CREATE TABLE `decomposition_publications` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` text NOT NULL,
	`host_process_id` integer NOT NULL,
	`call_id` integer NOT NULL,
	`project_id` text NOT NULL,
	`workspace_path` text NOT NULL,
	`spec_path` text NOT NULL,
	`ticket_set_path` text NOT NULL,
	`revision` integer NOT NULL,
	`spec_revision` integer NOT NULL,
	`spec_sha256` text NOT NULL,
	`state` text NOT NULL,
	`contents` text NOT NULL,
	`error` text,
	`recorded_at` text NOT NULL,
	CONSTRAINT `fk_decomposition_publications_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`),
	CONSTRAINT `fk_decomposition_publications_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`),
	CONSTRAINT `fk_decomposition_publications_call_id_agent_calls_id_fk` FOREIGN KEY (`call_id`) REFERENCES `agent_calls`(`id`)
);
--> statement-breakpoint
CREATE TABLE `task_index` (
	`project_id` text NOT NULL,
	`workspace_path` text NOT NULL,
	`spec_key` text NOT NULL,
	`spec_path` text NOT NULL,
	`ticket_set_path` text NOT NULL,
	`spec_revision` integer NOT NULL,
	`spec_sha256` text NOT NULL,
	`revision` integer NOT NULL,
	`contents` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `decomposition_publication_call_idx` ON `decomposition_publications` (`call_id`);--> statement-breakpoint
CREATE INDEX `decomposition_publication_run_idx` ON `decomposition_publications` (`run_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `task_index_workspace_idx` ON `task_index` (`project_id`,`workspace_path`,`spec_key`);