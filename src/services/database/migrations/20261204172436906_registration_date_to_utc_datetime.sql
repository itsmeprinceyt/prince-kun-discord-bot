-- 20261204172436906_registration_date_to_utc_datetime.sql
-- Databases created before the migration system existed hold registration_date as a
-- DATE, which threw away the time of day. This widens the column to DATETIME so the
-- real registration moment can be stored.
--
-- DATE values already saved keep their calendar day and become midnight of that day.
-- Running this against a column that is already DATETIME changes nothing.

ALTER TABLE users MODIFY COLUMN registration_date DATETIME NULL;
