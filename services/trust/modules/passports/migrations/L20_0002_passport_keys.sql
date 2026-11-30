-- Each passport keeps the key that signed it, so it still checks after the signing key changes.
ALTER TABLE l20_passports ADD COLUMN IF NOT EXISTS watch_id TEXT;
ALTER TABLE l20_passports ADD COLUMN IF NOT EXISTS key_id TEXT;
ALTER TABLE l20_passports ADD COLUMN IF NOT EXISTS public_key TEXT;
CREATE INDEX IF NOT EXISTS l20_passports_watch ON l20_passports (watch_id);
CREATE INDEX IF NOT EXISTS l20_passports_key ON l20_passports (key_id);
