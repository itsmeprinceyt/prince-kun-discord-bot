-- 20261204172437906_backfill_registration_date.sql
-- Members who registered before the time of day was recorded have no registration
-- date at all, because the old registration flow could leave the column NULL.
-- The real moment cannot be recovered, so every row that is still NULL is stamped
-- with the moment this migration ran.
--
-- UTC_TIMESTAMP() is evaluated once for the whole statement, so every backfilled row
-- receives exactly the same value. Rows that already carry a date are not touched.

UPDATE users SET registration_date = UTC_TIMESTAMP() WHERE registration_date IS NULL;
