// Express 应用组装：中间件、路由、静态托管、错误处理。
// 单独导出 createApp，测试里可以直接起一个临时端口来跑接口。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import express, { type Express, type NextFunction, type Request, type Response } from 'express'
import type { Db } from './db'
import { ROOT, env } from './env'
import { HttpError } from './lib/http'
import { registerHealthRoutes } from './routes/health'
import { registerSnapshotRoutes } from './routes/snapshots'
import { registerProjectRoutes } from './routes/projects'
import { registerComputeRoutes } from './routes/compute'
import { registerAiRoutes } from './routes/ai'
import { CALC_VERSION } from '../core/version'

export interface AppOptions {
  version?: string
  /** 传空串表示测试环境不要鉴权 */
  apiToken?: string
  serveStatic?: boolean
  logRequests?: boolean
}

function packageVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8')) as { version?: string }
    return pkg.version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

/** 常量时间比较，避免用 === 比 token 泄露长度信息 */
function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ba.length !== bb.length) return false
  return crypto.timingSafeEqual(ba, bb)
}

function corsMiddleware(originSetting: string) {
  const allowed = originSetting === '*' ? null : originSetting.split(',').map((s) => s.trim()).filter(Boolean)
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin
    if (allowed === null) {
      res.setHeader('Access-Control-Allow-Origin', '*')
    } else if (origin && allowed.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,x-api-token')
    if (req.method === 'OPTIONS') return res.status(204).end()
    next()
  }
}

export function createApp(db: Db, options: AppOptions = {}): Express {
  const app = express()
  const apiToken = options.apiToken ?? env.apiToken
  const startedAt = Date.now()

  app.disable('x-powered-by')
  app.use(express.json({ limit: '4mb' }))
  app.use(corsMiddleware(env.corsOrigin))

  // 每个请求一个 id，前端报错时能对上服务端日志
  app.use((req: Request, res: Response, next: NextFunction) => {
    const id = crypto.randomUUID().slice(0, 8)
    res.locals.requestId = id
    res.setHeader('x-request-id', id)
    if (options.logRequests !== false) {
      const start = Date.now()
      res.on('finish', () => {
        console.log(
          `[api] ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - start}ms #${id}`,
        )
      })
    }
    next()
  })

  // Token 鉴权（.env 里配了 API_TOKEN 才生效，health 永远放行）
  app.use('/api', (req, res, next) => {
    if (!apiToken || req.path === '/health') return next()
    const header = req.header('x-api-token')
    const bearer = req.header('authorization')?.replace(/^Bearer\s+/i, '')
    const provided = header || bearer || ''
    if (provided && safeEqual(provided, apiToken)) return next()
    next(new HttpError(401, '缺少或错误的访问令牌（x-api-token）', 'UNAUTHORIZED'))
  })

  registerHealthRoutes(app, db, { startedAt, version: options.version ?? packageVersion(), calcVersion: CALC_VERSION })
  registerSnapshotRoutes(app, db)
  registerProjectRoutes(app, db)
  registerComputeRoutes(app, db)
  registerAiRoutes(app, db)

  // /api 下未命中的路径统一给 JSON 404，不要掉进前端 index.html
  app.use('/api', (req, _res, next) => {
    next(new HttpError(404, `接口不存在：${req.method} ${req.originalUrl}`, 'NOT_FOUND'))
  })

  // 生产模式：dist 存在就直接托管前端，单端口演示
  const dist = env.webDist
  const indexHtml = path.join(dist, 'index.html')
  const serveStatic = options.serveStatic !== false && fs.existsSync(indexHtml)
  if (serveStatic) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }))
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      res.sendFile(indexHtml)
    })
  } else {
    app.get('/', (_req, res) => {
      res
        .status(200)
        .type('text/plain; charset=utf-8')
        .send('后端已启动。前端开发时用 npm run dev（Vite 5173，/api 代理到这里）；构建后重启即可单端口访问。')
    })
  }

  // 兜底错误处理
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const requestId = res.locals.requestId as string | undefined

    if (err instanceof HttpError) {
      res.status(err.status).json({
        error: err.message,
        code: err.code,
        details: err.details ?? null,
        requestId,
      })
      return
    }

    // express.json 的解析错误
    const anyErr = err as { type?: string; status?: number; message?: string }
    if (anyErr?.type === 'entity.too.large') {
      res.status(413).json({ error: '请求体太大，单次不要超过 4MB', code: 'PAYLOAD_TOO_LARGE', requestId })
      return
    }
    if (anyErr?.type === 'entity.parse.failed') {
      res.status(400).json({ error: '请求体不是合法 JSON', code: 'BAD_JSON', requestId })
      return
    }

    console.error(`[api] 未处理异常 #${requestId ?? '-'}`, err)
    res.status(500).json({ error: '服务器内部错误', code: 'INTERNAL', requestId })
  })

  return app
}