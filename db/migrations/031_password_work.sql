-- A password now costs five times the work to check, and so to guess for somebody who got hold of the hashes. Hashes from before stay
-- valid; each is renewed when its owner next signs in.
ALTER TABLE vector_accounts DROP CONSTRAINT vector_accounts_password_hash_check;
ALTER TABLE vector_accounts ADD CONSTRAINT vector_accounts_password_hash_check
  CHECK (password_hash ~ '^scrypt\$16384\$8\$[15]\$[a-f0-9]{32}\$[a-f0-9]{128}$');
