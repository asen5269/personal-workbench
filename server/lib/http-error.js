// 带 HTTP 状态码的错误；Fastify 会按 statusCode 返回响应，各模块统一用这里的构造函数。
export const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode })
export const badRequest = message => httpError(400, message)
