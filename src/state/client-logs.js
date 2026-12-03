import { reactive } from 'vue'

const MAX_CLIENT_LOGS = 150
export const clientLogs = reactive([])

let installed = false
let rawFetch = null

function stringifyError(err) {
  if (!err) return { message: '未知错误' }
  if (typeof err === 'string') return { message: err }
  return {
    message: err.message || String(err),
    name: err.name,
    stack: err.stack ? String(err.stack).split('\n').slice(0, 12).join('\n') : undefined,
  }
}

export function reportClientLog({ level = 'error', source = 'frontend', message = '', detail, upload = true }) {
  const entry = {
    id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    time: Date.now(),
    level,
    source,
    message: String(message || '前端事件').slice(0, 600),
    ...(detail !== undefined ? { detail } : {}),
  }
  clientLogs.unshift(entry)
  if (clientLogs.length > MAX_CLIENT_LOGS) clientLogs.length = MAX_CLIENT_LOGS

  if (upload && rawFetch && (level === 'error' || level === 'warn')) {
    rawFetch('/api/logs/client', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
    }).catch(() => {})
  }
  return entry
}

export function clearClientLogs() {
  clientLogs.length = 0
}

export function installClientLogger() {
  if (installed || typeof window === 'undefined') return
  installed = true
  rawFetch = window.fetch.bind(window)

  window.addEventListener('error', event => {
    const err = stringifyError(event.error || event.message)
    reportClientLog({
      level: 'error',
      source: 'frontend',
      message: err.message,
      detail: {
        route: location.pathname,
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
        stack: err.stack,
      },
    })
  })

  // 轻量拦截 fetch：只记录异常或 >=400 的失败请求，忽略 /api/logs 自身防止循环
  window.fetch = async function wrappedFetch(input, init) {
    const url = typeof input === 'string' ? input : (input?.url || '')
    const method = (init?.method || input?.method || 'GET').toUpperCase()
    const skip = url.includes('/api/logs')
    const start = performance.now()
    try {
      const response = await rawFetch(input, init)
      if (!skip && !response.ok) {
        let errorBody = ''
        try {
          const cloned = response.clone()
          const text = await cloned.text()
          errorBody = text.slice(0, 400)
        } catch {}
        reportClientLog({
          level: response.status >= 500 ? 'error' : 'warn',
          source: 'frontend',
          message: `请求失败 ${method} ${url} → HTTP ${response.status}`,
          detail: { route: location.pathname, method, url, status: response.status, durationMs: Math.round(performance.now() - start), body: errorBody },
          // 后端已记录自己的 /api/ 失败，这里只保留前端本地上下文，避免重复上报同一条
          upload: !url.startsWith('/api/'),
        })
      }
      return response
    } catch (error) {
      if (!skip && error?.name !== 'AbortError') {
        reportClientLog({
          level: 'error',
          source: 'frontend',
          message: `网络请求异常 ${method} ${url}：${error?.message || error}`,
          detail: { route: location.pathname, method, url, durationMs: Math.round(performance.now() - start) },
          upload: false,
        })
      }
      throw error
    }
  }
}
