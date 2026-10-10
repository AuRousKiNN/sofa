CREATE TABLE `projects` (
	`project_id` text PRIMARY KEY,
	`main_workspace_path` text NOT NULL UNIQUE
);
