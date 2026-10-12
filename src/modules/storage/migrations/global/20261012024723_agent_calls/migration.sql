CREATE TABLE `agent_calls` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` text NOT NULL,
	`host_process_id` integer NOT NULL,
	`project_id` text NOT NULL,
	`workspace_path` text NOT NULL,
	`role` text NOT NULL,
	`model` text NOT NULL,
	`configuration` text NOT NULL,
	`directory` text NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text,
	`status` text NOT NULL,
	`output` text,
	`error` text,
	`cleanup_errors` text DEFAULT '[]' NOT NULL,
	`evidence_complete` integer DEFAULT false NOT NULL,
	CONSTRAINT `fk_agent_calls_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`),
	CONSTRAINT "agent_call_state" CHECK(("status" = 'running' AND "ended_at" IS NULL AND "evidence_complete" = 0) OR ("status" IN ('success', 'fail', 'cancelled', 'evidence-failed') AND "ended_at" IS NOT NULL)),
	CONSTRAINT "agent_call_success" CHECK("status" <> 'success' OR ("output" IS NOT NULL AND "error" IS NULL AND "evidence_complete" = 1))
);
--> statement-breakpoint
CREATE TABLE `agent_outputs` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`call_id` integer NOT NULL,
	`turn_id` integer NOT NULL,
	`valid` integer NOT NULL,
	`output` text,
	`error` text,
	`gates` text NOT NULL,
	`recorded_at` text NOT NULL,
	CONSTRAINT `fk_agent_outputs_call_id_agent_calls_id_fk` FOREIGN KEY (`call_id`) REFERENCES `agent_calls`(`id`),
	CONSTRAINT `fk_agent_outputs_turn_id_agent_turns_id_fk` FOREIGN KEY (`turn_id`) REFERENCES `agent_turns`(`id`)
);
--> statement-breakpoint
CREATE TABLE `agent_threads` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` text NOT NULL,
	`role` text NOT NULL,
	`project_id` text NOT NULL,
	`workspace_path` text NOT NULL,
	`compatibility` text NOT NULL,
	`call_id` integer NOT NULL,
	`thread_id` text,
	`last_turn_id` text,
	`state` text NOT NULL,
	`executable_path` text,
	`runtime_version` text,
	`usage_baseline` text,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_agent_threads_call_id_agent_calls_id_fk` FOREIGN KEY (`call_id`) REFERENCES `agent_calls`(`id`),
	CONSTRAINT "agent_thread_state" CHECK("state" IN ('active', 'idle', 'failed')),
	CONSTRAINT "agent_thread_idle" CHECK("state" <> 'idle' OR ("thread_id" IS NOT NULL AND "executable_path" IS NOT NULL AND "runtime_version" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `agent_turns` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`call_id` integer NOT NULL,
	`sequence` integer NOT NULL,
	`purpose` text NOT NULL,
	`prompt` text NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text,
	`result` text,
	`stdout_path` text NOT NULL,
	`stderr_path` text NOT NULL,
	`output_path` text NOT NULL,
	`logs_complete` integer DEFAULT false NOT NULL,
	CONSTRAINT `fk_agent_turns_call_id_agent_calls_id_fk` FOREIGN KEY (`call_id`) REFERENCES `agent_calls`(`id`)
);
--> statement-breakpoint
CREATE TABLE `run_agent_calls` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` text NOT NULL,
	`host_process_id` integer NOT NULL,
	`phase_id` integer NOT NULL,
	`call_id` integer NOT NULL,
	`recorded_at` text NOT NULL,
	CONSTRAINT `fk_run_agent_calls_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`),
	CONSTRAINT `fk_run_agent_calls_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`),
	CONSTRAINT `fk_run_agent_calls_phase_id_run_phases_id_fk` FOREIGN KEY (`phase_id`) REFERENCES `run_phases`(`id`),
	CONSTRAINT `fk_run_agent_calls_call_id_agent_calls_id_fk` FOREIGN KEY (`call_id`) REFERENCES `agent_calls`(`id`)
);
--> statement-breakpoint
CREATE INDEX `agent_calls_host_idx` ON `agent_calls` (`host_process_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_thread_mapping_idx` ON `agent_threads` (`run_id`,`role`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_turn_sequence_idx` ON `agent_turns` (`call_id`,`sequence`);--> statement-breakpoint
CREATE UNIQUE INDEX `run_agent_call_idx` ON `run_agent_calls` (`call_id`);