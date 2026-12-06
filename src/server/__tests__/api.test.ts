// 后端接口测试：真实起一个临时端口，用 fetch 打过去，覆盖保存/版本/计算/AI 未配置/鉴权。
// 用 Node 自带 test runner 跑（node --import tsx --test），因为 Vite 不认识实验性的 node:sqlite。
import assert from 'node:assert/strict'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, it } from 'node:test'
import { createApp, type AppOptions } from '../app'
import { openDb, type Db } from '../db'
import { sampleInput } from '../../app/lib/sampleData'

interface Running {
  base: string
  close: () => Promise<void>
}

async function startApp(db: Db, options: AppOptions = {}): Promise<Running> {
  const app = createApp(db, { serveStatic: false, logRequests: false, ...options })
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  const port = (server.address() as AddressInfo).port
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

const json = (body?: unknown, method = 'POST') => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
})

const payload = {
  v: 1,
  input: sampleInput,
  compareBase: sampleInput,
  lineVersions: [],
  initiated: true,
}

interface ApiError {
  error: string
  code: string
  details: { field?: string } | null
}

describe('后端接口', () => {
  let db: Db
  let api: Running

  before(async () => {
    db = openDb(':memory:')
    api = await startApp(db, { version: 'test' })
  })

  after(async () => {
    await api.close()
    db.close()
  })

  it('health 返回 ok 和库内计数', async () => {
    const res = await fetch(`${api.base}/api/health`)
    assert.equal(res.status, 200)
    const body = (await res.json()) as {
      ok: boolean
      version: string
      db: { driver: string }
      ai: { configured: boolean }
    }
    assert.equal(body.ok, true)
    assert.equal(body.version, 'test')
    assert.equal(body.db.driver, 'sqlite')
    assert.equal(body.ai.configured, false)
  })

  it('兼容旧接口：保存 → 列表 → 取回 → 删除', async () => {
    const saved = await fetch(`${api.base}/api/snapshot`, json({ id: '方案A', input: payload, result: null }))
    assert.equal(saved.status, 200)

    const list = (await (await fetch(`${api.base}/api/snapshots`)).json()) as Array<{
      id: string
      nodeCount: number
      pipelineName: string
    }>
    const item = list.find((s) => s.id === '方案A')
    assert.ok(item, '列表里应该有刚保存的方案')
    assert.equal(item!.nodeCount, sampleInput.pipeline.nodes.length)
    assert.equal(item!.pipelineName, sampleInput.pipeline.name)

    const one = (await (
      await fetch(`${api.base}/api/snapshot/${encodeURIComponent('方案A')}`)
    ).json()) as { input: { input: { pipeline: { id: string } } } }
    assert.equal(one.input.input.pipeline.id, sampleInput.pipeline.id)

    const del = await fetch(`${api.base}/api/snapshot/${encodeURIComponent('方案A')}`, { method: 'DELETE' })
    assert.equal(del.status, 200)
    const gone = await fetch(`${api.base}/api/snapshot/${encodeURIComponent('方案A')}`)
    assert.equal(gone.status, 404)
  })

  it('方案 + 版本：相同输入不重复追加', async () => {
    const created = await fetch(`${api.base}/api/projects`, json({ name: '产线方案', payload }))
    assert.equal(created.status, 201)
    const project = (await created.json()) as { id: string }

    const v1 = await fetch(`${api.base}/api/projects/${project.id}/versions`, json({ input: sampleInput }))
    assert.equal(v1.status, 201)
    assert.equal(((await v1.json()) as { deduped: boolean }).deduped, false)

    const v2 = await fetch(`${api.base}/api/projects/${project.id}/versions`, json({ input: sampleInput }))
    assert.equal(v2.status, 200)
    assert.equal(((await v2.json()) as { deduped: boolean }).deduped, true)

    const versions = (await (
      await fetch(`${api.base}/api/projects/${project.id}/versions`)
    ).json()) as Array<{ label: string }>
    assert.equal(versions.length, 1)
    assert.equal(versions[0].label, '原始产线')
  })

  it('决策计算返回 A/B/C 三方案和一句话理由', async () => {
    const res = await fetch(`${api.base}/api/decision`, json({ input: sampleInput }))
    assert.equal(res.status, 200)
    const body = (await res.json()) as {
      result: {
        plans: unknown[]
        recommended: string
        snapshotId: string
        oneLineReason: string
        sensitivity: unknown[]
      }
    }
    assert.equal(body.result.plans.length, 3)
    assert.ok(['A', 'B', 'C'].includes(body.result.recommended))
    assert.match(body.result.snapshotId, /^snap-[0-9a-f]{8}$/)
    assert.equal(typeof body.result.oneLineReason, 'string')
    assert.ok(body.result.sensitivity.length > 0)
  })

  it('产能接口给出瓶颈工位', async () => {
    const res = await fetch(`${api.base}/api/capacity`, json({ pipeline: sampleInput.pipeline }))
    assert.equal(res.status, 200)
    const body = (await res.json()) as {
      grossDaily: number
      dailyCapacity: number
      bottleneck: unknown
      nodes: Array<{ isBottleneck: boolean }>
    }
    assert.ok(body.grossDaily > 0)
    assert.ok(body.dailyCapacity > 0)
    assert.ok(body.bottleneck)
    assert.equal(body.nodes.length, sampleInput.pipeline.nodes.length)
    assert.equal(body.nodes.filter((n) => n.isBottleneck).length, 1)
  })

  it('仿真接口按物理时长推进且产出单调', async () => {
    const res = await fetch(
      `${api.base}/api/simulate`,
      json({ pipeline: sampleInput.pipeline, feedstock: 5000, totalSec: 3600, dtSec: 30 }),
    )
    assert.equal(res.status, 200)
    const body = (await res.json()) as {
      output: number
      feedstockLeft: number
      samples: Array<{ output: number }>
    }
    assert.ok(body.output > 0)
    assert.ok(body.feedstockLeft < 5000)
    assert.ok(body.samples.length > 0)
    const last = body.samples[body.samples.length - 1]
    assert.ok(Math.abs(last.output - body.output) < 0.5)
  })

  it('输入不合法时返回 400 和字段位置', async () => {
    const res = await fetch(
      `${api.base}/api/decision`,
      json({ input: { pipeline: {}, asOfDate: '2026-01-01' } }),
    )
    assert.equal(res.status, 400)
    const body = (await res.json()) as ApiError
    assert.equal(body.code, 'INVALID_INPUT')
    assert.match(body.details?.field ?? '', /^input\./)
  })

  it('AI 未配置时返回 503 而不是 500', async () => {
    const res = await fetch(`${api.base}/api/ai/chat`, json({ input: sampleInput, question: '结论是什么？' }))
    assert.equal(res.status, 503)
    const body = (await res.json()) as ApiError
    assert.equal(body.code, 'AI_NOT_CONFIGURED')
  })

  it('未命中的 /api 路径返回 JSON 404', async () => {
    const res = await fetch(`${api.base}/api/not-exist`)
    assert.equal(res.status, 404)
    assert.equal(((await res.json()) as ApiError).code, 'NOT_FOUND')
  })
})

describe('访问令牌', () => {
  let db: Db
  let api: Running

  before(async () => {
    db = openDb(':memory:')
    api = await startApp(db, { apiToken: 'secret-token' })
  })

  after(async () => {
    await api.close()
    db.close()
  })

  it('没有令牌时 401，带对了才放行，health 永远放行', async () => {
    assert.equal((await fetch(`${api.base}/api/snapshots`)).status, 401)

    const ok = await fetch(`${api.base}/api/snapshots`, { headers: { 'x-api-token': 'secret-token' } })
    assert.equal(ok.status, 200)

    const health = await fetch(`${api.base}/api/health`)
    assert.equal(health.status, 200)
  })
})