// SQLite 数据层：建库、建表、迁移。
// 用 Node 22 内置的 node:sqlite，不引入原生依赖，Windows 上 npm install 不会卡在编译。
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type Db = DatabaseSync

/** 当前库结构版本，未来加字段时按这个版本号写迁移 */
export const SCHEMA_VERSION = 1

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 方案：一份可保存/载入的完整方案（前端 SnapshotPayload）
CREATE TABLE IF NOT EXISTS projects (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  payload       TEXT NOT NULL,
  result        TEXT,
  pipeline_name TEXT NOT NULL DEFAULT '',
  node_count    INTEGER NOT NULL DEFAULT 0,
  as_of_date    TEXT NOT NULL DEFAULT '',
  revision      INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_updated ON projects(updated_at DESC);

-- 版本：方案里每一次参数变化追加的完整快照（同一份输入不重复追加）
CREATE TABLE IF NOT EXISTS versions (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  label      TEXT NOT NULL DEFAULT '',
  input      TEXT NOT NULL,
  hash       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (project_id, hash)
);
CREATE INDEX IF NOT EXISTS idx_versions_project ON versions(project_id, seq);

-- 决策记录：每次计算留档，便于复盘“当时按什么参数算出了什么结论”
CREATE TABLE IF NOT EXISTS decisions (
  id          TEXT PRIMARY KEY,
  project_id  TEXT REFERENCES projects(id) ON DELETE SET NULL,
  snapshot_id TEXT NOT NULL,
  input       TEXT NOT NULL,
  result      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_decisions_project ON decisions(project_id, created_at DESC);
`

/**
 * 打开数据库并完成建表/迁移。
 * file 传 ':memory:' 时是内存库，测试用。
 */
export function openDb(file: string): Db {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true })
  }
  const db = new DatabaseSync(file)
  db.exec('PRAGMA foreign_keys = ON')
  // 单进程小应用：用默认的回滚日志，保证 data/app.db 单文件就是完整数据，
  // 不会出现拷走 .db 却漏了 -wal 的情况。
  db.exec('PRAGMA journal_mode = DELETE')
  db.exec(SCHEMA)
  db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run(
    'schema_version',
    String(SCHEMA_VERSION),
  )
  return db
}

/** 读一条 meta，不存在返回 null */
export function getMeta(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row?.value ?? null
}

export function setMeta(db: Db, key: string, value: string): void {
  db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value)
}

/** 简单事务包装，异常时回滚 */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN')
  try {
    const out = fn()
    db.exec('COMMIT')
    return out
  } catch (err) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* 回滚失败时不掩盖原始异常 */
    }
    throw err
  }
}