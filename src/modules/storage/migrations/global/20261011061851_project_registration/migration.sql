ALTER TABLE `projects` ADD `common_directory` text;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_projects` (
	`project_id` text PRIMARY KEY,
	`main_workspace_path` text NOT NULL UNIQUE,
	`common_directory` text UNIQUE
);
--> statement-breakpoint
INSERT INTO `__new_projects`(`project_id`, `main_workspace_path`) SELECT `project_id`, `main_workspace_path` FROM `projects`;--> statement-breakpoint
DROP TABLE `projects`;--> statement-breakpoint
ALTER TABLE `__new_projects` RENAME TO `projects`;--> statement-breakpoint
PRAGMA foreign_keys=ON;