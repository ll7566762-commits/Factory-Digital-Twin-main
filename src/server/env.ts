// 运行配置：.env 优先，进程环境变量覆盖。
// 不引入 dotenv 依赖，用 Node 22 自带的 process.loadEnvFile。
import fs from 'node:fs'
import path from 'node:path'

/** 项目根目录（npm run 时的工作目录就是仓库根） */
export const ROOT = process.cwd()

function loadEnvFiles(): void {
  // 后加载的覆盖先加载的：.env.local 优先于 .env
  for (const name of ['.env', '.env.local']) {
    const file = path.join(ROOT, name)
    if (!fs.existsSync(file)) continue
    try {
      // 已存在的 process.env 不会被覆盖，符合“环境变量优先”的直觉
      process.loadEnvFile(file)
    } catch (err) {
      console.warn(`[env] 解析 ${name} 失败，已忽略：${(err as Error).message}`)
    }
  }
}

loadEnvFiles()

function readInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(raw ?? '', 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function readText(raw: string | undefined, fallback = ''): string {
  return (raw ?? '').trim() || fallback
}

export interface AiConfig {
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs: number
}

export const env = {
  port: readInt(process.env.PORT, 5174, 1, 65535),
  /** 默认只监听本机；局域网演示改成 0.0.0.0 */
  host: readText(process.env.HOST, '127.0.0.1'),
  dbFile: process.env.DB_FILE?.trim() || path.join(ROOT, 'data', 'app.db'),
  /** 设置后所有 /api（health 除外）都要带 x-api-token */
  apiToken: readText(process.env.API_TOKEN),
  corsOrigin: readText(process.env.CORS_ORIGIN, '*'),
  /** 构建产物目录，存在时由后端直接托管，单端口演示 */
  webDist: path.join(ROOT, 'dist'),
  ai: {
    baseUrl: readText(process.env.AI_BASE_URL, 'https://api.deepseek.com'),
    apiKey: readText(process.env.AI_API_KEY) || readText(process.env.OPENAI_API_KEY),
    model: readText(process.env.AI_MODEL, 'deepseek-chat'),
    timeoutMs: readInt(process.env.AI_TIMEOUT_MS, 60000, 5000, 180000),
  } satisfies AiConfig,
}

/** AI 代理是否可用：三项配置齐全才算接通 */
export function isAiConfigured(ai: AiConfig = env.ai): boolean {
  return Boolean(ai.apiKey && ai.baseUrl && ai.model)
}

/** 把 baseUrl 归一成 chat/completions 全地址 */
export function chatCompletionsUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, '')
  return /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`
}