// 服务入口：打开数据库 → 迁移旧快照 → 起 HTTP → 收到退出信号时优雅关闭。
import fs from 'node:fs'
import path from 'node:path'
import { createApp } from './app'
import { env, isAiConfigured, ROOT } from './env'
import { openDb } from './db'
import { countProjects, importLegacySnapshots } from './store'

const db = openDb(env.dbFile)

// 把旧版 data/snapshots.json 导进来（只导一次，失败不影响启动）
const legacyFile = path.join(ROOT, 'data', 'snapshots.json')
if (fs.existsSync(legacyFile)) {
  try {
    const imported = importLegacySnapshots(db, legacyFile)
    if (imported > 0) console.log(`[db] 已从 data/snapshots.json 迁移 ${imported} 条旧方案`)
  } catch (err) {
    console.warn(`[db] 旧快照迁移失败，已跳过：${(err as Error).message}`)
  }
}

const app = createApp(db)

const server = app.listen(env.port, env.host, () => {
  const base = `http://${env.host}:${env.port}`
  console.log('')
  console.log('  产线变更决策 · 后端已启动')
  console.log(`  地址      ${base}`)
  console.log(`  数据库    ${env.dbFile === ':memory:' ? ':memory:' : env.dbFile}`)
  console.log(`  方案数    ${countProjects(db)}`)
  console.log(`  AI 代理   ${isAiConfigured() ? `已接通（${env.ai.model}）` : '未配置（在 .env 里填 AI_API_KEY 后重启）'}`)
  console.log(`  鉴权      ${env.apiToken ? '已开启（x-api-token）' : '未开启（本机开发）'}`)
  console.log('')
  console.log('  常用接口')
  console.log('    GET  /api/health')
  console.log('    GET  /api/snapshots            兼容旧前端的方案列表')
  console.log('    POST /api/snapshot             保存方案 { id, input, result }')
  console.log('    GET  /api/projects             方案列表（搜索/分页）')
  console.log('    POST /api/decision             计算 A/B/C 方案')
  console.log('    POST /api/capacity             产能与瓶颈')
  console.log('    POST /api/simulate             确定性仿真')
  console.log('    POST /api/ai/chat              报告问答（需配置 Key）')
  console.log('')
})

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[server] 端口 ${env.port} 已被占用。换端口：set PORT=5175 && npm run server（PowerShell 用 $env:PORT=5175）`)
  } else {
    console.error('[server] 启动失败', err)
  }
  process.exit(1)
})

let closing = false
function shutdown(signal: string): void {
  if (closing) return
  closing = true
  console.log(`\n[server] 收到 ${signal}，正在关闭…`)
  const force = setTimeout(() => {
    console.warn('[server] 关闭超时，强制退出')
    process.exit(1)
  }, 5000)
  force.unref()

  server.close(() => {
    try {
      db.close()
    } catch {
      /* 已关闭时忽略 */
    }
    clearTimeout(force)
    console.log('[server] 已关闭')
    process.exit(0)
  })
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))