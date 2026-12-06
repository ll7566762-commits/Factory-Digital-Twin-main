// AI 代理：Key 只放服务端 .env，浏览器不再直连第三方接口。
// 报告数据由服务端重新计算后拼进 system prompt，避免前端传假数字把结论带偏。
import type { Express, Request } from 'express'
import { chatCompletionsUrl, env, isAiConfigured } from '../env'
import { HttpError, asyncRoute, badRequest } from '../lib/http'
import { parseDecisionBody } from '../lib/validate'
import { buildReportPrompt } from '../lib/prompt'
import { computeDecision } from '../../core/cost'

type ChatRole = 'user' | 'assistant'
interface ChatTurn {
  role: ChatRole
  content: string
}

const MAX_TURNS = 12
const MAX_CHARS = 4000

// 极简内存限流：同一 IP 每分钟最多 10 次，够挡住误连点
const WINDOW_MS = 60_000
const LIMIT = 10
const hits = new Map<string, number[]>()

function allow(key: string): boolean {
  const now = Date.now()
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS)
  if (recent.length >= LIMIT) {
    hits.set(key, recent)
    return false
  }
  recent.push(now)
  hits.set(key, recent)
  return true
}

function readMessages(body: unknown): ChatTurn[] {
  const raw = (body as { messages?: unknown })?.messages
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw badRequest('messages 必须是数组')
  if (raw.length > MAX_TURNS) throw badRequest(`messages 最多 ${MAX_TURNS} 条`)
  return raw.map((m, i) => {
    const item = m as { role?: unknown; content?: unknown }
    if (item?.role !== 'user' && item?.role !== 'assistant') {
      throw badRequest(`messages[${i}].role 只能是 user 或 assistant`)
    }
    if (typeof item.content !== 'string' || !item.content.trim()) {
      throw badRequest(`messages[${i}].content 不能为空`)
    }
    if (item.content.length > MAX_CHARS) {
      throw badRequest(`messages[${i}].content 不能超过 ${MAX_CHARS} 字`)
    }
    return { role: item.role, content: item.content }
  })
}

export function registerAiRoutes(app: Express, _db: unknown): void {
  app.get('/api/ai/status', (_req, res) => {
    const configured = isAiConfigured()
    let host: string | null = null
    try {
      host = configured ? new URL(env.ai.baseUrl).host : null
    } catch {
      host = null
    }
    res.json({
      configured,
      model: configured ? env.ai.model : null,
      // 只暴露域名，绝不把 Key 或完整地址回给前端
      host,
    })
  })

  app.post(
    '/api/ai/chat',
    asyncRoute(async (req: Request, res) => {
      if (!isAiConfigured()) {
        throw new HttpError(
          503,
          'AI 未配置：在服务端 .env 里填 AI_API_KEY（可选 AI_BASE_URL / AI_MODEL）后重启',
          'AI_NOT_CONFIGURED',
        )
      }
      const ip = req.ip || req.socket.remoteAddress || 'unknown'
      if (!allow(ip)) throw new HttpError(429, '提问太频繁，请稍后再试', 'RATE_LIMITED')

      const body = (req.body ?? {}) as { input?: unknown; question?: unknown }
      const input = parseDecisionBody(body)
      const result = computeDecision(input)

      const turns = readMessages(body)
      const question = typeof body.question === 'string' ? body.question.trim() : ''
      if (turns.length === 0 && !question) throw badRequest('缺少 messages 或 question')
      const conversation: ChatTurn[] = turns.length > 0 ? turns : [{ role: 'user', content: question }]

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), env.ai.timeoutMs)
      const started = Date.now()
      let upstream: Response
      try {
        upstream = await fetch(chatCompletionsUrl(env.ai.baseUrl), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${env.ai.apiKey}`,
          },
          body: JSON.stringify({
            model: env.ai.model,
            temperature: 0.3,
            max_tokens: 900,
            messages: [
              { role: 'system', content: buildReportPrompt(input, result) },
              ...conversation,
            ],
          }),
          signal: controller.signal,
        })
      } catch (err) {
        clearTimeout(timer)
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw new HttpError(504, `AI 接口超时（${env.ai.timeoutMs} 毫秒）`, 'AI_TIMEOUT')
        }
        throw new HttpError(
          502,
          `连不上 AI 接口：${(err as Error).message}。请检查 AI_BASE_URL 和网络`,
          'AI_UNREACHABLE',
        )
      } finally {
        clearTimeout(timer)
      }

      const text = await upstream.text()
      if (!upstream.ok) {
        const snippet = text.slice(0, 300).replace(/\s+/g, ' ')
        const hint = upstream.status === 401 || upstream.status === 403 ? '（鉴权失败，检查 AI_API_KEY）' : ''
        throw new HttpError(
          502,
          `AI 接口返回 ${upstream.status}${hint}：${snippet || '无内容'}`,
          'AI_UPSTREAM_ERROR',
        )
      }

      let data: {
        choices?: Array<{ message?: { content?: string } }>
        usage?: unknown
        model?: string
      }
      try {
        data = JSON.parse(text) as typeof data
      } catch {
        throw new HttpError(502, 'AI 接口返回的不是 JSON，检查 AI_BASE_URL 是否指向 OpenAI 兼容接口', 'AI_BAD_RESPONSE')
      }

      const answer = data.choices?.[0]?.message?.content?.trim()
      if (!answer) throw new HttpError(502, 'AI 接口没有返回可读内容', 'AI_EMPTY_ANSWER')

      res.json({
        answer,
        model: data.model ?? env.ai.model,
        usage: data.usage ?? null,
        snapshotId: result.snapshotId,
        calcVersion: result.calcVersion,
        tookMs: Date.now() - started,
      })
    }),
  )
}