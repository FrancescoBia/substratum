CREATE TABLE `storage_location` (
	`id` integer PRIMARY KEY NOT NULL,
	`backend` text NOT NULL,
	`instance_id` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `images` ADD `backend` text;