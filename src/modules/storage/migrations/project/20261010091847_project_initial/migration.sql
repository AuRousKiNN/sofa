CREATE TABLE `project_identity` (
	`singleton` integer PRIMARY KEY DEFAULT 1,
	`project_id` text NOT NULL UNIQUE,
	CONSTRAINT "project_identity_singleton" CHECK("singleton" = 1)
);
