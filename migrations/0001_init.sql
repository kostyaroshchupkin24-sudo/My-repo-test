CREATE TABLE IF NOT EXISTS prepared_calls (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  phone TEXT NOT NULL,
  country TEXT NOT NULL,
  line_type TEXT NOT NULL,
  callee_name TEXT NOT NULL,
  callee_type TEXT NOT NULL,
  goal TEXT NOT NULL,
  language TEXT NOT NULL,
  questions_json TEXT NOT NULL,
  context TEXT NOT NULL,
  rate_per_min REAL NOT NULL,
  max_cost_usd REAL NOT NULL,
  status TEXT NOT NULL            -- prepared | placed | cancelled | expired
);

CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  prepared_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  day TEXT NOT NULL,               -- YYYY-MM-DD в TIMEZONE
  phone TEXT NOT NULL,
  country TEXT NOT NULL,
  callee_name TEXT NOT NULL,
  goal TEXT NOT NULL,
  language TEXT NOT NULL,
  questions_json TEXT NOT NULL,
  telephony TEXT NOT NULL,
  conversation_id TEXT,
  provider_call_id TEXT,           -- Twilio CallSid или SIP call id
  status TEXT NOT NULL,            -- starting | in_progress | done | failed | cancelled
  reserved_cost_usd REAL NOT NULL, -- максимальная оценка, держится в бюджете до получения факта
  actual_cost_usd REAL,
  duration_secs INTEGER,
  summary TEXT,
  outcome TEXT,
  needs_owner_decision INTEGER,
  error TEXT,
  ended_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_calls_day ON calls(day);
CREATE INDEX IF NOT EXISTS idx_calls_status ON calls(status);
