// 统一的 HTTP 错误与异步路由包装。
// 业务代码只管 throw new HttpError(400, '...', 'CODE')，错误中间件负责出 JSON。
import type { NextFunction, Request, RequestHandler, Response } from 'express'

export class HttpError extends Error {
  readonly status: number
  readonly code: string
  readonly details?: unknown

  constructor(status: number, message: string, code = 'ERROR', details?: unknown) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new HttpError(400, message, 'INVALID_INPUT', details)

export const notFound = (message = '资源不存在') => new HttpError(404, message, 'NOT_FOUND')

/** 把 async handler 的 rejection 转给 next，Express 4 不会自动接住 */
export function asyncRoute(
  fn: (req: Request, res: Response, next: NextFunction) => unknown,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next)
  }
}