// 健康检查：给前端/演示环境一个“后端活着、数据库通、AI 通没通”的入口。
import type { Express } from 'express'
import type { Db } from '../db'
import { countDecisions, countProjects, countVersions } from '../store'
import { env, isAiConfigured } from '../env'

export interface HealthContext {
  startedAt: number
  version: string
  calcVersion: string
}

export function registerHealthRoutes(app: Express, db: Db, ctx: HealthContext): void {
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      name: 'line-switch-decision-api',
      version: ctx.version,
      calcVersion: ctx.calcVersion,
      uptimeSec: Math.max(0, Math.round((Date.now() - ctx.startedAt) / 1000)),
      db: {
        driver: 'sqlite',
        projects: countProjects(db),
        versions: countVersions(db),
        decisions: countDecisions(db),
      },
      ai: {
        configured: isAiConfigured(),
        model: isAiConfigured() ? env.ai.model : null,
      },
    })
  })
}