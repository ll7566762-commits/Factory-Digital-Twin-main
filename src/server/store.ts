// 仓储层：把 SQLite 行映射成接口要返回的对象，所有 SQL 集中在这里。
import crypto from 'node:crypto'
import fs from 'node:fs'
import type { Db } from './db'
import { getMeta, setMeta, tx } from './db'

export interface ProjectRow {
  id: string
  name: string
  payload: string
  result: string | null
  pipeline_name: string
  node_count: number
  as_of_date: string
  revision: number
  created_at: number
  updated_at: number
}

export interface ProjectSummary {
  id: string
  name: string
  pipelineName: string
  nodeCount: number
  asOfDate: string
  revision: number
  createdAt: number
  updatedAt: number
}

export interface ProjectDetail extends ProjectSummary {
  payload: unknown
  result: unknown
}

export interface VersionSummary {
  id: string
  projectId: string
  seq: number
  label: string
  createdAt: number
}

export interface VersionDetail extends VersionSummary {
  input: unknown
}

const sha1 = (text: string) => crypto.createHash('sha1').update(text).digest('hex')

/** 从方案 payload 里抽列表要用的元信息，抽不到就给空值，不抛错 */
export function metaFromPayload(payload: unknown): {
  pipelineName: string
  nodeCount: number
  asOfDate: string
} {
  const p = payload as
    | { input?: { pipeline?: { name?: unknown; nodes?: unknown }; asOfDate?: unknown } }
    | null
    | undefined
  const input = p?.input
  const name = input?.pipeline?.name
  const nodes = input?.pipeline?.nodes
  const asOf = input?.asOfDate
  return {
    pipelineName: typeof name === 'string' ? name : '',
    nodeCount: Array.isArray(nodes) ? nodes.length : 0,
    asOfDate: typeof asOf === 'string' ? asOf : '',
  }
}

function toSummary(row: ProjectRow): ProjectSummary {
  return {
    id: row.id,
    name: row.name,
    pipelineName: row.pipeline_name,
    nodeCount: row.node_count,
    asOfDate: row.as_of_date,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function safeParse(text: string | null): unknown {
  if (text === null) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function findProjectRow(db: Db, id: string): ProjectRow | undefined {
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow | undefined
}

export function countProjects(db: Db): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM projects').get() as { n: number }
  return Number(row.n)
}

export function countVersions(db: Db): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM versions').get() as { n: number }
  return Number(row.n)
}

export function countDecisions(db: Db): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM decisions').get() as { n: number }
  return Number(row.n)
}

export function listProjects(
  db: Db,
  opts: { q?: string; limit?: number; offset?: number; full?: boolean } = {},
): { items: unknown[]; total: number } {
  const limit = Math.min(200, Math.max(1, opts.limit ?? 50))
  const offset = Math.max(0, opts.offset ?? 0)
  const q = (opts.q ?? '').trim()

  const where = q ? 'WHERE name LIKE ? OR id LIKE ? OR pipeline_name LIKE ?' : ''
  const like = `%${q}%`
  const params: string[] = q ? [like, like, like] : []

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM projects ${where}`)
    .get(...params) as { n: number }
  const rows = db
    .prepare(`SELECT * FROM projects ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as unknown as ProjectRow[]

  return {
    total: Number(totalRow.n),
    items: rows.map((row) =>
      opts.full ? { ...toSummary(row), payload: safeParse(row.payload) } : toSummary(row),
    ),
  }
}

export function getProject(db: Db, id: string): ProjectDetail | null {
  const row = findProjectRow(db, id)
  if (!row) return null
  return {
    ...toSummary(row),
    payload: safeParse(row.payload),
    result: safeParse(row.result),
  }
}

/** 新建或整体覆盖；覆盖时保留 created_at，revision 自增 */
export function upsertProject(
  db: Db,
  input: { id: string; name?: string; payload: unknown; result?: unknown },
): ProjectDetail {
  const now = Date.now()
  const payloadText = JSON.stringify(input.payload ?? null)
  const resultText = input.result === undefined ? null : JSON.stringify(input.result)
  const meta = metaFromPayload(input.payload)
  const existing = findProjectRow(db, input.id)
  const name = (input.name ?? existing?.name ?? input.id).trim() || input.id

  db.prepare(
    `INSERT INTO projects (id, name, payload, result, pipeline_name, node_count, as_of_date, revision, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       payload = excluded.payload,
       result = excluded.result,
       pipeline_name = excluded.pipeline_name,
       node_count = excluded.node_count,
       as_of_date = excluded.as_of_date,
       revision = projects.revision + 1,
       updated_at = excluded.updated_at`,
  ).run(
    input.id,
    name,
    payloadText,
    resultText,
    meta.pipelineName,
    meta.nodeCount,
    meta.asOfDate,
    existing?.created_at ?? now,
    now,
  )

  return getProject(db, input.id)!
}

export function renameProject(db: Db, id: string, name: string): ProjectDetail | null {
  const row = findProjectRow(db, id)
  if (!row) return null
  db.prepare('UPDATE projects SET name = ?, updated_at = ? WHERE id = ?').run(
    name.trim() || row.name,
    Date.now(),
    id,
  )
  return getProject(db, id)
}

export function deleteProject(db: Db, id: string): boolean {
  const info = db.prepare('DELETE FROM projects WHERE id = ?').run(id)
  return Number(info.changes) > 0
}

/** 追加一条版本；输入内容与已有版本完全一致时不重复追加 */
export function addVersion(
  db: Db,
  projectId: string,
  input: unknown,
  label?: string,
): { version: VersionSummary; deduped: boolean } | null {
  if (!findProjectRow(db, projectId)) return null
  const inputText = JSON.stringify(input)
  const hash = sha1(inputText)

  const existing = db
    .prepare('SELECT * FROM versions WHERE project_id = ? AND hash = ?')
    .get(projectId, hash) as
    | { id: string; project_id: string; seq: number; label: string; created_at: number }
    | undefined
  if (existing) {
    return { version: toVersionSummary(existing), deduped: true }
  }

  const seqRow = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM versions WHERE project_id = ?')
    .get(projectId) as { m: number }
  const seq = Number(seqRow.m) + 1
  const id = crypto.randomUUID()
  const finalLabel = (label ?? '').trim() || (seq === 1 ? '原始产线' : `版本 ${seq}`)

  db.prepare(
    'INSERT INTO versions (id, project_id, seq, label, input, hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, projectId, seq, finalLabel, inputText, hash, Date.now())

  return {
    version: { id, projectId, seq, label: finalLabel, createdAt: Date.now() },
    deduped: false,
  }
}

function toVersionSummary(row: {
  id: string
  project_id: string
  seq: number
  label: string
  created_at: number
}): VersionSummary {
  return {
    id: row.id,
    projectId: row.project_id,
    seq: row.seq,
    label: row.label,
    createdAt: row.created_at,
  }
}

export function listVersions(db: Db, projectId: string): VersionSummary[] {
  const rows = db
    .prepare('SELECT * FROM versions WHERE project_id = ? ORDER BY seq ASC')
    .all(projectId) as Array<{
    id: string
    project_id: string
    seq: number
    label: string
    created_at: number
  }>
  return rows.map(toVersionSummary)
}

export function getVersion(db: Db, id: string): VersionDetail | null {
  const row = db.prepare('SELECT * FROM versions WHERE id = ?').get(id) as
    | {
        id: string
        project_id: string
        seq: number
        label: string
        input: string
        created_at: number
      }
    | undefined
  if (!row) return null
  return { ...toVersionSummary(row), input: safeParse(row.input) }
}

export function deleteVersion(db: Db, id: string): boolean {
  const info = db.prepare('DELETE FROM versions WHERE id = ?').run(id)
  return Number(info.changes) > 0
}

export function saveDecision(
  db: Db,
  input: { projectId?: string | null; snapshotId: string; input: unknown; result: unknown },
): string {
  const id = crypto.randomUUID()
  db.prepare(
    'INSERT INTO decisions (id, project_id, snapshot_id, input, result, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    input.projectId ?? null,
    input.snapshotId,
    JSON.stringify(input.input),
    JSON.stringify(input.result),
    Date.now(),
  )
  return id
}

export function listDecisions(
  db: Db,
  projectId: string,
  limit = 20,
): Array<{ id: string; snapshotId: string; createdAt: number; result: unknown }> {
  const rows = db
    .prepare(
      'SELECT id, snapshot_id, result, created_at FROM decisions WHERE project_id = ? ORDER BY created_at DESC LIMIT ?',
    )
    .all(projectId, Math.min(100, Math.max(1, limit))) as Array<{
    id: string
    snapshot_id: string
    result: string
    created_at: number
  }>
  return rows.map((row) => ({
    id: row.id,
    snapshotId: row.snapshot_id,
    createdAt: row.created_at,
    result: safeParse(row.result),
  }))
}

/**
 * 把旧版 data/snapshots.json 导进 SQLite，只导一次。
 * 旧文件是 { [id]: { input, result, ts } }，这里 input 实际是前端 SnapshotPayload。
 */
export function importLegacySnapshots(db: Db, file: string): number {
  if (getMeta(db, 'legacy_snapshots_imported')) return 0
  if (!fs.existsSync(file)) {
    setMeta(db, 'legacy_snapshots_imported', 'none')
    return 0
  }
  let parsed: Record<string, { input?: unknown; result?: unknown; ts?: number }>
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as typeof parsed
  } catch (err) {
    console.warn(`[store] 旧的 ${file} 解析失败，跳过迁移：${(err as Error).message}`)
    setMeta(db, 'legacy_snapshots_imported', 'failed')
    return 0
  }

  let imported = 0
  tx(db, () => {
    for (const [id, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') continue
      const payloadText = JSON.stringify(entry.input ?? null)
      const meta = metaFromPayload(entry.input)
      const ts = typeof entry.ts === 'number' ? entry.ts : Date.now()
      db.prepare(
        `INSERT OR IGNORE INTO projects
         (id, name, payload, result, pipeline_name, node_count, as_of_date, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).run(
        id,
        id,
        payloadText,
        entry.result === undefined ? null : JSON.stringify(entry.result),
        meta.pipelineName,
        meta.nodeCount,
        meta.asOfDate,
        ts,
        ts,
      )
      imported += 1
    }
  })
  setMeta(db, 'legacy_snapshots_imported', String(imported))
  return imported
}