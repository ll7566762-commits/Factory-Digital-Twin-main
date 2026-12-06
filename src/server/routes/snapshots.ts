// 兼容接口：前端 SnapshotPanel 现在用的是 /api/snapshot(s)。
// 语义保持不变，底层换成了 SQLite；顺带补上删除和改名。
import type { Express } from 'express'
import type { Db } from '../db'
import { deleteProject, getProject, listProjects, renameProject, upsertProject } from '../store'
import { asyncRoute, badRequest, notFound } from '../lib/http'

const MAX_ID_LEN = 120

function readId(raw: unknown): string {
  if (typeof raw !== 'string') throw badRequest('方案名 id 必须是字符串')
  const id = raw.trim()
  if (!id) throw badRequest('缺少方案名 id')
  if (id.length > MAX_ID_LEN) throw badRequest(`方案名不能超过 ${MAX_ID_LEN} 个字符`)
  return id
}

export function registerSnapshotRoutes(app: Express, db: Db): void {
  // 列表：默认只给 id 和时间；?full=1 连参数一起给
  app.get('/api/snapshots', (req, res) => {
    const full = req.query.full === '1'
    const { items } = listProjects(db, { limit: 200, full })
    res.json(
      items.map((item) => {
        const s = item as {
          id: string
          name: string
          updatedAt: number
          pipelineName: string
          nodeCount: number
          payload?: unknown
        }
        const base = { id: s.id, ts: s.updatedAt, name: s.name, pipelineName: s.pipelineName, nodeCount: s.nodeCount }
        return full ? { ...base, input: s.payload, result: null } : base
      }),
    )
  })

  // 保存（同名覆盖）：前端 keepalive 退出前自动保存也走这里
  app.post(
    '/api/snapshot',
    asyncRoute((req, res) => {
      const body = (req.body ?? {}) as { id?: unknown; input?: unknown; result?: unknown }
      const id = readId(body.id)
      upsertProject(db, { id, name: id, payload: body.input ?? null, result: body.result ?? null })
      res.json({ ok: true, id })
    }),
  )

  // 取回单条
  app.get(
    '/api/snapshot/:id',
    asyncRoute((req, res) => {
      const project = getProject(db, req.params.id)
      if (!project) throw notFound('这条方案不存在')
      res.json({
        id: project.id,
        ts: project.updatedAt,
        input: project.payload,
        result: project.result,
      })
    }),
  )

  // 改名（id 不变，避免前端已保存的方案名失效）
  app.patch(
    '/api/snapshot/:id',
    asyncRoute((req, res) => {
      const name = (req.body as { name?: unknown })?.name
      if (typeof name !== 'string' || !name.trim()) throw badRequest('name 不能为空')
      const updated = renameProject(db, req.params.id, name.trim())
      if (!updated) throw notFound('这条方案不存在')
      res.json({ ok: true, id: updated.id, name: updated.name })
    }),
  )

  app.delete(
    '/api/snapshot/:id',
    asyncRoute((req, res) => {
      if (!deleteProject(db, req.params.id)) throw notFound('这条方案不存在')
      res.json({ ok: true, id: req.params.id })
    }),
  )
}