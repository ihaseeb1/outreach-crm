-- The one-off APP_ENCRYPTION_KEY rotation (migration 0030) completed on
-- 2026-12-16: every mailbox credential was re-encrypted to the new key
-- and the staging row deleted. The staging table has no further use.
drop table if exists public.key_rotation;
