// 运行日志与 Agent 诊断报告采集模块
//   GET    /api/logs         查询脱敏后的近期运行日志、环境信息与附加引擎日志
//   POST   /api/logs/client  接收前端未捕获异常与失败请求上报
//   DELETE /api/logs         清空当前运行日志

import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import os from 'node:os'
import { dataDirectory } from './app-paths.js'

const MAX_ITEMS = 500

// 脱敏：隐藏常见密钥、Token、Cookie 与 URL 查询参数里的凭证
export function redactText(input) {
  let text = String(input ?? '')
  text = text.replace(/([?&](?:token|key|api_key|apikey|secret|password|cookie)=)[^&\s"'`},;]+/gi, '$1***')
  text = text.replace(/\b(sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,})\b/gi, m =>
    m.toLowerCase().startsWith('bearer') ? 'Bearer ***' : 'sk-***'
  )
  text = text.replace(/(workbench_session=)[^;\s"'`},]+/gi, '$1***')
  return text.length > 4000 ? text.slice(0, 4000) + '…(truncated)' : text
}

function sanitizeDetail(detail) {
  if (detail === undefined || detail === null) return undefined
  try {
    const raw = typeof detail === 'string' ? detail : JSON.stringify(detail)
    const cleaned = redactText(raw)
    if (typeof detail === 'string') return cleaned
    try { return JSON.parse(cleaned) } catch { return cleaned }
  } catch {
    return String(detail).slice(0, 1000)
  }
}

function readTail(filePath, maxLines = 80) {
  if (!existsSync(filePath)) return ''
  try {
    const lines = readFileSync(filePath, 'utf8').split(/\r?\n/)
    return redactText(lines.slice(-maxLines).join('\n').trim())
  } catch {
    return ''
  }
}

export function registerLogs(app, { directory = dataDirectory } = {}) {
  const logDir = join(directory, 'logs')
  const logFile = join(logDir, 'runtime.jsonl')
  mkdirSync(logDir, { recursive: true })

  let seq = 0
  const items = []

  // 启动时加载上次留存的最近日志，方便重启后依然能查到崩溃前的上下文
  if (existsSync(logFile)) {
    try {
      const lines = readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-MAX_ITEMS)
      for (const line of lines) {
        try {
          const entry = JSON.parse(line)
          if (entry && entry.message) items.push({ ...entry, id: ++seq })
        } catch {}
      }
    } catch {}
  }

  function record({ level = 'info', source = 'server', message = '', detail, time = Date.now() }) {
    const normalizedLevel = ['error', 'warn', 'info'].includes(level) ? level : 'info'
    const entry = {
      id: ++seq,
      time,
      level: normalizedLevel,
      source: String(source || 'server').slice(0, 40),
      message: redactText(message).slice(0, 600),
      ...(detail !== undefined ? { detail: sanitizeDetail(detail) } : {}),
    }
    items.push(entry)
    if (items.length > MAX_ITEMS) items.splice(0, items.length - MAX_ITEMS)
    try {
      appendFileSync(logFile, JSON.stringify(entry) + '\n', 'utf8')
    } catch {}
    return entry
  }

  // 挂载到 app 实例，方便其他业务模块（如 publisher）记录结构化事件
  app.decorate('recordLog', record)

  // 自动记录后端未捕获错误、4xx/5xx 接口响应、以及重要写操作和慢请求
  app.addHook('onError', async (req, reply, error) => {
    if (req.url.startsWith('/api/logs')) return
    record({
      level: (error.statusCode || 500) >= 500 ? 'error' : 'warn',
      source: 'api',
      message: `${req.method} ${redactText(req.url)} → ${error.statusCode || 500} ${error.message || '请求异常'}`,
      detail: {
        method: req.method,
        url: redactText(req.url),
        statusCode: error.statusCode || 500,
        code: error.code,
        stack: error.stack ? redactText(error.stack).split('\n').slice(0, 12).join('\n') : undefined,
      },
    })
  })

  app.addHook('onResponse', async (req, reply) => {
    if (!req.url.startsWith('/api/') || req.url.startsWith('/api/logs')) return
    const status = reply.statusCode
    const durationMs = Math.round(reply.elapsedTime || 0)
    if (status >= 400) {
      // onError 已记录过 5xx/异常抛出的情况；这里补录主动 reply.code(4xx/5xx).send(...) 的响应
      const recent = items[items.length - 1]
      const cleanUrl = redactText(req.url)
      if (recent && recent.source === 'api' && recent.detail?.url === cleanUrl && recent.detail?.statusCode === status && Date.now() - recent.time < 500) {
        return
      }
      record({
        level: status >= 500 ? 'error' : 'warn',
        source: 'api',
        message: `${req.method} ${cleanUrl} → HTTP ${status} (${durationMs}ms)`,
        detail: { method: req.method, url: cleanUrl, statusCode: status, durationMs },
      })
      return
    }
    // 记录写操作（便于还原复现步骤）或超过 3 秒的慢接口
    if (['POST', 'PUT', 'DELETE'].includes(req.method) || durationMs >= 3000) {
      record({
        level: durationMs >= 5000 ? 'warn' : 'info',
        source: 'api',
        message: `${req.method} ${redactText(req.url)} → ${status} (${durationMs}ms)`,
        detail: { method: req.method, url: redactText(req.url), statusCode: status, durationMs },
      })
    }
  })

  app.register(async routes => {
    routes.get('/api/logs', async req => {
      const level = String(req.query?.level || '').trim()
      const source = String(req.query?.source || '').trim()
      const q = String(req.query?.q || '').trim().toLowerCase()
      const limit = Math.min(Math.max(Number(req.query?.limit) || 200, 10), MAX_ITEMS)

      let list = [...items].reverse()
      if (level && level !== 'all') {
        list = level === 'error'
          ? list.filter(i => i.level === 'error')
          : level === 'warn+'
            ? list.filter(i => i.level === 'error' || i.level === 'warn')
            : list.filter(i => i.level === level)
      }
      if (source && source !== 'all') {
        list = list.filter(i => i.source === source)
      }
      if (q) {
        list = list.filter(i =>
          i.message.toLowerCase().includes(q)
          || i.source.toLowerCase().includes(q)
          || JSON.stringify(i.detail || '').toLowerCase().includes(q)
        )
      }

      return {
        env: {
          platform: `${os.platform()} ${os.arch()} (${os.release()})`,
          node: process.version,
          desktop: process.env.WORKBENCH_DESKTOP === '1',
          uptimeSec: Math.round(process.uptime()),
          serverTime: new Date().toISOString(),
        },
        total: items.length,
        items: list.slice(0, limit),
        publisherLastError: readTail(join(directory, 'publisher', 'logs', 'last-error.log'), 60),
        backendLogTail: readTail(join(directory, 'backend.log'), 60),
      }
    })

    routes.post('/api/logs/client', async req => {
      const body = req.body || {}
      const entry = record({
        level: body.level || 'error',
        source: body.source || 'frontend',
        message: body.message || '前端异常',
        detail: body.detail,
        time: typeof body.time === 'number' ? body.time : Date.now(),
      })
      return { ok: true, id: entry.id }
    })

    routes.delete('/api/logs', async () => {
      items.length = 0
      try { writeFileSync(logFile, '', 'utf8') } catch {}
      return { cleared: true }
    })
  })

  return { record }
}
