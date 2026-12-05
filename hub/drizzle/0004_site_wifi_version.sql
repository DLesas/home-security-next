ALTER TABLE `site` ADD `wifi_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `site` ADD `wifi_failed_devices` blob DEFAULT X'' NOT NULL;
--> statement-breakpoint
UPDATE `site` SET `wifi_version` = 1 WHERE length(`wifi_name`) > 0;
