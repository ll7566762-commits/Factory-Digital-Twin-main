// 计算接口：把 src/core 的纯函数暴露成 HTTP，前端和外部脚本都能调。
import type { Express } from 'express'
import type { Db } from '../db'
import { asyncRoute, badRequest } from '../lib/http'
import { asPipeline, parseDecisionBody } from '../lib/validate'
import { getProject, saveDecision } from '../store'
import { computeDecision } from '../../core/cost'
import {
  bottleneck, bottleneckReason, dailyCapacity, lineGrossDaily, lineYield, nodeGrossDaily,
} from '../../core/capacity'
import { initSim, step } from '../../core/simulate'
import type { Pipeline } from '../../core/types'

/** 仿真步数上限：再大就自动放粗步长，避免一个请求把进程挂死 */
const MAX_STEPS = 20000

function readNumber(value: unknown, field: string, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) throw badRequest(`${field} 必须是数字`, { field })
  return n
}

export function registerComputeRoutes(app: Express, db: Db): void {
  // 决策计算：A/B/C 成本、推荐、敏感性、盈亏平衡
  app.post(
    '/api/decision',
    asyncRoute((req, res) => {
      const started = Date.now()
      const input = parseDecisionBody(req.body)
      const result = computeDecision(input)

      // 带上 projectId 就顺手留档，方便复盘“当时按什么参数算的”
      const rawProjectId = (req.body as { projectId?: unknown } | null)?.projectId
      let decisionId: string | null = null
      if (typeof rawProjectId === 'string' && rawProjectId.trim() && getProject(db, rawProjectId.trim())) {
        decisionId = saveDecision(db, {
          projectId: rawProjectId.trim(),
          snapshotId: result.snapshotId,
          input,
          result,
        })
      }

      res.json({
        result,
        snapshotId: result.snapshotId,
        calcVersion: result.calcVersion,
        decisionId,
        tookMs: Date.now() - started,
      })
    }),
  )

  // 产能与瓶颈：给出每个工位的理论日通过量，标出瓶颈和原因
  app.post(
    '/api/capacity',
    asyncRoute((req, res) => {
      const body = (req.body ?? {}) as { pipeline?: unknown }
      const pipeline: Pipeline =
        body.pipeline !== undefined ? asPipeline(body.pipeline) : parseDecisionBody(body).pipeline
      const bn = bottleneck(pipeline)
      res.json({
        pipeline: { id: pipeline.id, name: pipeline.name, nodeCount: pipeline.nodes.length },
        lineYield: lineYield(pipeline),
        grossDaily: lineGrossDaily(pipeline),
        dailyCapacity: dailyCapacity(pipeline),
        bottleneck: bn
          ? {
              id: bn.id,
              name: bn.appearance.name,
              model: bn.appearance.model ?? null,
              reason: bottleneckReason(bn),
              grossDaily: nodeGrossDaily(bn),
            }
          : null,
        nodes: pipeline.nodes.map((n) => ({
          id: n.id,
          name: n.appearance.name,
          kind: n.kind,
          cycleSec: n.params.cycleSec,
          efficiency: n.params.efficiency,
          yieldRate: n.params.yieldRate,
          uptimeHoursPerDay: n.params.uptimeHoursPerDay,
          grossDaily: nodeGrossDaily(n),
          isBottleneck: n.id === bn?.id,
        })),
      })
    }),
  )

  // 确定性仿真：给定原料和时长，返回产出、在制品和抽样曲线
  app.post(
    '/api/simulate',
    asyncRoute((req, res) => {
      const body = (req.body ?? {}) as {
        pipeline?: unknown; feedstock?: unknown; totalSec?: unknown; dtSec?: unknown
      }
      const pipeline: Pipeline =
        body.pipeline !== undefined ? asPipeline(body.pipeline) : parseDecisionBody(body).pipeline

      const totalSec = readNumber(body.totalSec, 'totalSec', 8 * 3600)
      if (totalSec <= 0 || totalSec > 30 * 86400) {
        throw badRequest('totalSec 需在 (0, 30 天] 之间', { field: 'totalSec' })
      }
      let dtSec = readNumber(body.dtSec, 'dtSec', 30)
      if (dtSec <= 0) throw badRequest('dtSec 必须大于 0', { field: 'dtSec' })

      const feedstock = readNumber(body.feedstock, 'feedstock', 10000)
      if (feedstock < 0) throw badRequest('feedstock 不能为负', { field: 'feedstock' })

      const steps = Math.ceil(totalSec / dtSec)
      const effectiveDt = steps > MAX_STEPS ? totalSec / MAX_STEPS : dtSec
      const sampleEvery = Math.max(1, Math.floor(steps / 120))

      let state = initSim(pipeline, feedstock)
      const samples: Array<{ tSec: number; output: number; wip: number }> = []
      const wip = (s: typeof state) => s.machines.reduce((acc, m) => acc + m.buffer, 0)

      for (let i = 1; i <= Math.min(steps, MAX_STEPS); i++) {
        state = step(state, pipeline, effectiveDt)
        if (i % sampleEvery === 0 || i === Math.min(steps, MAX_STEPS)) {
          samples.push({
            tSec: Math.round(state.tSec),
            output: Math.round(state.output * 100) / 100,
            wip: Math.round(wip(state) * 100) / 100,
          })
        }
      }

      res.json({
        pipeline: { id: pipeline.id, name: pipeline.name, nodeCount: pipeline.nodes.length },
        feedstock,
        totalSec,
        dtSec: Math.round(effectiveDt * 1000) / 1000,
        steps: Math.min(steps, MAX_STEPS),
        output: Math.round(state.output * 100) / 100,
        feedstockLeft: Math.round(state.feedstockLeft * 100) / 100,
        outputPerHour: totalSec > 0 ? Math.round((state.output / (totalSec / 3600)) * 100) / 100 : 0,
        bottleneckNodeId: state.bottleneckNodeId,
        machines: state.machines.map((m) => {
          const node = pipeline.nodes.find((n) => n.id === m.nodeId)
          return {
            ...m,
            name: node?.appearance.name ?? m.nodeId,
            status: m.status,
            buffer: Math.round(m.buffer * 100) / 100,
            passed: Math.round(m.passed * 100) / 100,
          }
        }),
        samples,
      })
    }),
  )
}