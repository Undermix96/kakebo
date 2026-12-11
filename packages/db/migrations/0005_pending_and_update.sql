ALTER TABLE `cycle_entries` ADD `debt_id` text;--> statement-breakpoint
ALTER TABLE `cycle_entries` ADD `postponed_debt_id` text;--> statement-breakpoint
ALTER TABLE `cycle_entries` ADD `ignored` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `cycle_transfers` ADD `in_balance` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `debts` ADD `kind` text DEFAULT 'debt' NOT NULL;--> statement-breakpoint
ALTER TABLE `debts` ADD `account_id` text;--> statement-breakpoint
ALTER TABLE `debts` ADD `from_month` text;--> statement-breakpoint
ALTER TABLE `debts` ADD `by_transfer` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `debts` ADD `source_month` text;--> statement-breakpoint
ALTER TABLE `debts` ADD `source_entry_id` text;