CREATE TABLE `configuration_initialization` (
	`singleton` integer PRIMARY KEY,
	CONSTRAINT "configuration_initialization_singleton" CHECK("singleton" = 1)
);
--> statement-breakpoint
CREATE TABLE `configuration` (
	`key` text PRIMARY KEY,
	`value` text NOT NULL
);
