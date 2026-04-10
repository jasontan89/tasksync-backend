-- ============================================================
-- TaskSync Database Schema
-- ============================================================

-- Extension for UUID support (optional but recommended)
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ------------------------------------------------------------
-- Table: users
-- Stores Telegram-based user identities
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  telegram_user_id BIGINT UNIQUE NOT NULL,
  name          VARCHAR(255) NOT NULL,
  username      VARCHAR(255),               -- Telegram @username (optional)
  chat_id       BIGINT,                     -- Telegram chat ID for sending messages
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_telegram_user_id ON users(telegram_user_id);

-- ------------------------------------------------------------
-- Table: tasks
-- Core task entity
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tasks (
  id            SERIAL PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title         VARCHAR(500) NOT NULL,
  description   TEXT,
  status        VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  due_date      DATE,
  telegram_message_id BIGINT,              -- Message ID in Telegram (for editMessage)
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tasks_user_id ON tasks(user_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status  ON tasks(status);

-- Auto-update updated_at on row change
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS set_tasks_updated_at ON tasks;
CREATE TRIGGER set_tasks_updated_at
  BEFORE UPDATE ON tasks
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();
