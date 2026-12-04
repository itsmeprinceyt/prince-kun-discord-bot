-- 20261204172148087_initial_schema.sql
-- Baseline schema for ItsMe Prince Shop.
-- Applied automatically on startup by src/services/database/migrationRunner.ts.
--
-- Rules for every file in this folder:
--   1. Files run once, in filename order, and are recorded in schema_migrations.
--   2. A file that has already been applied must never be edited. Add a new file instead.
--   3. Each statement is executed separately, so plain multi-statement scripts are fine.
--   4. Name a file with the UTC timestamp of when it was written:
--      YYYYMMDDHHmmssSSS_short_description.sql
--
-- registration_date holds the exact moment a member registered, stored in UTC.
-- The bot writes UTC into it and converts to the reader's timezone when it renders
-- the value, so one row shows the correct local time for every member.

CREATE TABLE IF NOT EXISTS users (
    user_id VARCHAR(20) NOT NULL,
    pp_cash INT DEFAULT 0,
    refer_tickets INT DEFAULT 0,
    total_purchases INT DEFAULT 0,
    registration_date DATETIME NULL,
    total_referred INT DEFAULT 0,
    spv DECIMAL(3,1) DEFAULT 0.0,
    PRIMARY KEY (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
