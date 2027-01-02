-- 埋点表：/api/metrics 改为 append-only（KV 的同 key 读改写会被并发覆盖，且只留 500 条）
-- 由 /api/stats 按天聚合；写入时顺手清 30 天前的数据。
CREATE TABLE IF NOT EXISTS metrics (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  at       TEXT NOT NULL,
  day      TEXT NOT NULL,
  event    TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT '',
  ok       INTEGER NOT NULL DEFAULT 0,
  ms       INTEGER NOT NULL DEFAULT 0,
  error    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_metrics_day_event ON metrics(day, event);

-- 任务轮询租约：同一任务同一时间只让一个请求去上游取结果（多标签页/重试不重复打）
CREATE TABLE IF NOT EXISTS task_leases (
  id    TEXT PRIMARY KEY,
  until INTEGER NOT NULL
);
