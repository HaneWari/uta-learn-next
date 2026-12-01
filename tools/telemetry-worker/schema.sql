-- One row per install per day; the primary key makes a retried heartbeat free.
CREATE TABLE IF NOT EXISTS pings (
  iid TEXT NOT NULL,
  day TEXT NOT NULL,
  v   TEXT NOT NULL,
  os  TEXT NOT NULL,
  PRIMARY KEY (iid, day)
);

CREATE INDEX IF NOT EXISTS idx_pings_day ON pings (day);
CREATE INDEX IF NOT EXISTS idx_pings_v   ON pings (v);

-- 400 天前的原始心跳会先汇总到这里,然后从 pings 删除。只保留每天的
-- 活跃安装数,不保留 iid、版本或系统分布。
CREATE TABLE IF NOT EXISTS daily (
  day      TEXT PRIMARY KEY,
  installs INTEGER NOT NULL
);
