// 方案与版本管理：面向后续多方案、多版本迭代的正式接口。
import type { Express } from 'express'
import type { Db } from '../db'
import {
  addVersion, deleteProject, deleteVersion, getProject, getVersion,
  listDecisions, listProjects, listVersions, renameProject, saveDecision, upsertProject,
} from '../store'
import { asyncRoute, badRequest, notFound } from '../lib/http'
import { asDecisionInput } from '../lib/validate'
import { computeDecision } from '../../core/cost'

const MAX_ID_LEN = 120

function assertId(value: string): string {
  const id = value.trim()
  if (!id) throw badRequest('方案 id 不能为空')
  if (id.length > MAX_ID_LEN) throw badRequest(`方案 id 不能超过 ${MAX_ID_LEN} 个字符`)
  return id
}

function readInt(raw: unknown, fallback: number): number {
  const n = Number.parseInt(String(raw ?? ''), 10)
  return Number.isFinite(n) ? n : fallback
}

export function registerProjectRoutes(app: Express, db: Db): void {
  // 列表：?q= 搜索、?limit=&offset= 分页、?full=1 带 payload
  app.get('/api/projects', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : ''
    const { items, total } = listProjects(db, {
      q,
      limit: readInt(req.query.limit, 50),
      offset: readInt(req.query.offset, 0),
      full: req.query.full === '1',
    })
    res.json({ items, total })
  })

  // 新建（同名 id 则覆盖，等同保存）
  app.post(
    '/api/projects',
    asyncRoute((req, res) => {
      const body = (req.body ?? {}) as {
        id?: unknown; name?: unknown; payload?: unknown; result?: unknown
      }
      if (body.payload === undefined) throw badRequest('缺少 payload')
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      const rawId = typeof body.id === 'string' && body.id.trim() ? body.id : name
      const id = assertId(rawId || `proj-${Date.now()}`)
      const project = upsertProject(db, { id, name: name || id, payload: body.payload, result: body.result })
      res.status(201).json(project)
    }),
  )

  app.get(
    '/api/projects/:id',
    asyncRoute((req, res) => {
      const project = getProject(db, req.params.id)
      if (!project) throw notFound('方案不存在')
      res.json(project)
    }),
  )

  // 整体覆盖 payload
  app.put(
    '/api/projects/:id',
    asyncRoute((req, res) => {
      const body = (req.body ?? {}) as { payload?: unknown; name?: unknown; result?: unknown }
      if (body.payload === undefined) throw badRequest('缺少 payload')
      const existing = getProject(db, req.params.id)
      if (!existing) throw notFound('方案不存在')
      const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : existing.name
      res.json(upsertProject(db, { id: req.params.id, name, payload: body.payload, result: body.result }))
    }),
  )

  app.patch(
    '/api/projects/:id',
    asyncRoute((req, res) => {
      const name = (req.body as { name?: unknown })?.name
      if (typeof name !== 'string' || !name.trim()) throw badRequest('name 不能为空')
      const updated = renameProject(db, req.params.id, name.trim())
      if (!updated) throw notFound('方案不存在')
      res.json(updated)
    }),
  )

  app.delete(
    '/api/projects/:id',
    asyncRoute((req, res) => {
      if (!deleteProject(db, req.params.id)) throw notFound('方案不存在')
      res.json({ ok: true, id: req.params.id })
    }),
  )

  // ---- 版本 ----

  app.get(
    '/api/projects/:id/versions',
    asyncRoute((req, res) => {
      if (!getProject(db, req.params.id)) throw notFound('方案不存在')
      res.json(listVersions(db, req.params.id))
    }),
  )

  // 追加版本：输入与已有版本一致时返回 deduped=true，不重复写
  app.post(
    '/api/projects/:id/versions',
    asyncRoute((req, res) => {
      const body = (req.body ?? {}) as { input?: unknown; label?: unknown }
      if (body.input === undefined) throw badRequest('缺少 input')
      const label = typeof body.label === 'string' ? body.label : undefined
      const out = addVersion(db, req.params.id, body.input, label)
      if (!out) throw notFound('方案不存在')
      res.status(out.deduped ? 200 : 201).json(out)
    }),
  )

  app.get(
    '/api/versions/:id',
    asyncRoute((req, res) => {
      const version = getVersion(db, req.params.id)
      if (!version) throw notFound('版本不存在')
      res.json(version)
    }),
  )

  app.delete(
    '/api/versions/:id',
    asyncRoute((req, res) => {
      if (!deleteVersion(db, req.params.id)) throw notFound('版本不存在')
      res.json({ ok: true, id: req.params.id })
    }),
  )

  // ---- 按当前方案参数直接出决策，并留档 ----
  app.get(
    '/api/projects/:id/decision',
    asyncRoute((req, res) => {
      const project = getProject(db, req.params.id)
      if (!project) throw notFound('方案不存在')
      const payload = project.payload as { input?: unknown } | null
      if (!payload || payload.input === undefined) {
        throw badRequest('这条方案里没有可计算的输入（payload.input）')
      }
      const input = asDecisionInput(payload.input)
      const result = computeDecision(input)
      saveDecision(db, {
        projectId: project.id,
        snapshotId: result.snapshotId,
        input,
        result,
      })
      res.json({ result, snapshotId: result.snapshotId })
    }),
  )

  app.get(
    '/api/projects/:id/decisions',
    asyncRoute((req, res) => {
      if (!getProject(db, req.params.id)) throw notFound('方案不存在')
      res.json(listDecisions(db, req.params.id, readInt(req.query.limit, 20)))
    }),
  )
}