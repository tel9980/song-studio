-- 限流计数表：每个 (自然日, 类型, IP) 一行，n 为当天已用次数
-- 用法：npx wrangler d1 execute song-studio-db --remote --file=worker/migrations/0001_rate_limits.sql
CREATE TABLE IF NOT EXISTS rate_limits (
  k   TEXT PRIMARY KEY,            -- rl:<YYYY-MM-DD>:<kind>:<ip>
  n   INTEGER NOT NULL DEFAULT 0,  -- 当天已用次数
  day TEXT NOT NULL                -- YYYY-MM-DD，用于清理旧数据
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_day ON rate_limits(day);
