-- EMYRATY BANK - schema trvale cloudove databaze (PostgreSQL)
-- Vsechny udaje o zakaznicich, uctech, zustatcich a transakcich jsou ulozeny zde.
-- PIN se uklada VYHRADNE jako scrypt hash (sloupec pin_hash), nikdy jako plaintext.

CREATE TABLE IF NOT EXISTS customers (
  id                  BIGSERIAL PRIMARY KEY,
  customer_no         TEXT        NOT NULL UNIQUE,
  full_name           TEXT        NOT NULL,
  email               TEXT        NOT NULL UNIQUE,
  pin_hash            TEXT        NOT NULL,
  pin_failed_attempts INTEGER     NOT NULL DEFAULT 0,
  pin_locked_until    TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounts (
  id             BIGSERIAL PRIMARY KEY,
  customer_id    BIGINT      NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  account_number TEXT        NOT NULL UNIQUE,
  currency       TEXT        NOT NULL DEFAULT 'CZK',
  balance_cents  BIGINT      NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT accounts_balance_non_negative CHECK (balance_cents >= 0)
);

CREATE INDEX IF NOT EXISTS accounts_customer_idx ON accounts (customer_id);

CREATE TABLE IF NOT EXISTS sessions (
  id          BIGSERIAL PRIMARY KEY,
  customer_id BIGINT      NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  token_hash  TEXT        NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_customer_idx ON sessions (customer_id);

CREATE TABLE IF NOT EXISTS transfers (
  id              BIGSERIAL PRIMARY KEY,
  customer_id     BIGINT      NOT NULL REFERENCES customers(id),
  from_account_id BIGINT      NOT NULL REFERENCES accounts(id),
  to_account_id   BIGINT      NOT NULL REFERENCES accounts(id),
  amount_cents    BIGINT      NOT NULL CHECK (amount_cents > 0),
  currency        TEXT        NOT NULL,
  note            TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS transfers_customer_idx ON transfers (customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS transactions (
  id                  BIGSERIAL PRIMARY KEY,
  account_id          BIGINT      NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  customer_id         BIGINT      NOT NULL REFERENCES customers(id),
  transfer_id         BIGINT      REFERENCES transfers(id),
  direction           TEXT        NOT NULL CHECK (direction IN ('in', 'out')),
  counterparty_name   TEXT,
  counterparty_account TEXT,
  amount_cents        BIGINT      NOT NULL CHECK (amount_cents > 0),
  balance_after_cents BIGINT      NOT NULL,
  note                TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS transactions_account_idx ON transactions (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS transactions_customer_idx ON transactions (customer_id, created_at DESC);
