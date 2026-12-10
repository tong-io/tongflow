CREATE TABLE `apps` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`workflow_id` integer NOT NULL,
	`token` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`cover` text,
	`snapshot` text NOT NULL,
	`source_hash` text NOT NULL,
	`status` text DEFAULT 'live' NOT NULL,
	`max_runs` integer,
	`run_count` integer DEFAULT 0 NOT NULL,
	`published_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`workflow_id`) REFERENCES `workflows`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `apps_workflow_id_unique` ON `apps` (`workflow_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `apps_token_unique` ON `apps` (`token`);--> statement-breakpoint
ALTER TABLE `tasks` ADD `app_id` integer;--> statement-breakpoint
ALTER TABLE `tasks` ADD `executable` text;--> statement-breakpoint
CREATE INDEX `tasks_app_id_idx` ON `tasks` (`app_id`);