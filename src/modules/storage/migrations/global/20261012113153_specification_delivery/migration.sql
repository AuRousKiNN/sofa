CREATE TABLE `delivery_checkpoints` (
	`run_id` text PRIMARY KEY,
	`host_process_id` integer NOT NULL,
	`project_id` text NOT NULL,
	`workspace_path` text NOT NULL,
	`spec_path` text NOT NULL,
	`status` text NOT NULL,
	`checkpoint` text NOT NULL,
	`facts` text NOT NULL,
	`error` text,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_delivery_checkpoints_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`),
	CONSTRAINT `fk_delivery_checkpoints_host_process_id_processes_id_fk` FOREIGN KEY (`host_process_id`) REFERENCES `processes`(`id`),
	CONSTRAINT "delivery_checkpoint_status" CHECK("status" IN ('running', 'stopped', 'completed'))
);
--> statement-breakpoint
CREATE TABLE `delivery_publications` (
	`execution_id` text PRIMARY KEY,
	`run_id` text NOT NULL,
	`state` text NOT NULL,
	`finish_state` text NOT NULL,
	`contents` text NOT NULL,
	`commit_sha` text,
	`projection_commit_sha` text,
	`accepted` integer,
	`finished_at` text,
	`error` text,
	CONSTRAINT `fk_delivery_publications_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`),
	CONSTRAINT "delivery_publication_state" CHECK("state" IN ('drafting', 'prepared', 'report-written', 'overview-written', 'published')),
	CONSTRAINT "delivery_finish_state" CHECK("finish_state" IN ('pending_finish', 'pending_projection', 'projected', 'synced')),
	CONSTRAINT "delivery_finish_facts" CHECK(("finish_state" = 'pending_finish' AND "accepted" IS NULL AND "finished_at" IS NULL) OR ("finish_state" != 'pending_finish' AND "accepted" IS NOT NULL AND "accepted" IN (0, 1) AND "finished_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `delivery_reviews` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`run_id` text NOT NULL,
	`call_id` integer NOT NULL UNIQUE,
	`baseline` text NOT NULL,
	`receipt_path` text NOT NULL,
	`contents` text NOT NULL,
	CONSTRAINT `fk_delivery_reviews_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`),
	CONSTRAINT `fk_delivery_reviews_call_id_agent_calls_id_fk` FOREIGN KEY (`call_id`) REFERENCES `agent_calls`(`id`)
);
--> statement-breakpoint
CREATE TABLE `scope_acceptances` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`execution_id` text NOT NULL UNIQUE,
	`run_id` text NOT NULL,
	`project_id` text NOT NULL,
	`workspace_path` text NOT NULL,
	`spec_path` text NOT NULL,
	`baseline` text NOT NULL,
	`accepted` integer NOT NULL,
	`contents` text NOT NULL,
	`recorded_at` text NOT NULL,
	CONSTRAINT `fk_scope_acceptances_execution_id_delivery_publications_execution_id_fk` FOREIGN KEY (`execution_id`) REFERENCES `delivery_publications`(`execution_id`),
	CONSTRAINT `fk_scope_acceptances_run_id_runs_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`run_id`),
	CONSTRAINT "scope_acceptance_value" CHECK("accepted" IN (0, 1))
);
