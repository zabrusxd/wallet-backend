-- Store amounts as exact two-decimal numeric instead of binary floating point.
ALTER TABLE "transactions"
  ALTER COLUMN "amount" TYPE NUMERIC(18, 2) USING round("amount"::numeric, 2);

-- The seed migration inserted explicit ids; move the sequences past them so
-- the first application insert does not collide with the seed data.
SELECT setval(pg_get_serial_sequence('users', 'id'), (SELECT MAX(id) FROM "users"));
SELECT setval(pg_get_serial_sequence('accounts', 'id'), (SELECT MAX(id) FROM "accounts"));
SELECT setval(pg_get_serial_sequence('transactions', 'id'), (SELECT MAX(id) FROM "transactions"));

-- The public API looks users up by name.
CREATE UNIQUE INDEX "users_name_key" ON "users"("name");

-- Foreign-key and lookup indexes used by account and transaction reads.
CREATE INDEX "accounts_user_id_idx" ON "accounts"("user_id");
CREATE INDEX "transactions_account_from_idx" ON "transactions"("account_from");
CREATE INDEX "transactions_account_to_idx" ON "transactions"("account_to");
CREATE INDEX "transactions_parent_id_idx" ON "transactions"("parent_id");
CREATE INDEX "transactions_created_at_idx" ON "transactions"("created_at");
