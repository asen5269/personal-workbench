// 通用 MCP（Model Context Protocol）客户端管理：
// - 持久化任意数量的 MCP Server 配置（支持 stdio / Streamable HTTP / SSE）
// - 懒连接、单连接复用、工具列表读取、通用工具调试调用、一键发现并导入本机 mcp_config.json
// - 向上层业务适配器（如 mcp-flow.js）提供统一的 callTool / listTools / disconnect 能力
//
//   GET    /api/mcp/servers             列出全部 MCP 服务配置与实时连接状态
//   POST   /api/mcp/servers             新增或更新 MCP 服务
//   POST   /api/mcp/servers/import-json 粘贴 mcpServers JSON 批量导入
//   DELETE /api/mcp/servers/:id         断开并删除 MCP 服务
//   POST   /api/mcp/servers/:id/connect 建立连接并拉取工具列表
//   POST   /api/mcp/servers/:id/disconnect 断开连接并释放子进程
//   GET    /api/mcp/servers/:id/tools   获取工具列表（未连接时自动连接）
//   POST   /api/mcp/servers/:id/call    调试调用单个 MCP 工具 { name, arguments }
//   GET    /api/mcp/discover            扫描本机常见 AI 客户端的 mcp_config.json，供一键导入
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { badRequest, httpError } from './http-error.js'

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/i
const TRANSPORTS = new Set(['stdio', 'http', 'sse'])
const STDERR_LIMIT = 4000

const parseJson = (raw, fallback) => {
  if (raw && typeof raw === 'object') return raw
  if (typeof raw !== 'string' || !raw.trim()) return fallback
  try { return JSON.parse(raw) } catch { return fallback }
}

const cleanStringMap = raw => {
  const obj = parseJson(raw, {})
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {}
  const out = {}
  for (const [k, v] of Object.entries(obj)) {
    const key = String(k || '').trim()
    if (!key || key.length > 120) continue
    out[key] = String(v ?? '').slice(0, 4000)
  }
  return out
}

const cleanArgs = raw => {
  if (Array.isArray(raw)) return raw.map(v => String(v ?? '')).filter(Boolean).slice(0, 64)
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return []
    if (trimmed.startsWith('[')) {
      const parsed = parseJson(trimmed, null)
      if (Array.isArray(parsed)) return parsed.map(v => String(v ?? '')).filter(Boolean).slice(0, 64)
    }
    return trimmed.split(/\s+/).filter(Boolean).slice(0, 64)
  }
  return []
}

export function cleanMcpServer(body) {
  if (!body || typeof body !== 'object') throw badRequest('MCP 服务配置无效')
  const id = String(body.id || '').trim()
  if (!ID_PATTERN.test(id)) throw badRequest('服务 ID 仅支持字母、数字、下划线和短横线（1–48 位）')
  const name = String(body.name || id).trim().slice(0, 80) || id
  let transport = String(body.transport || '').trim().toLowerCase()
  if (!transport) transport = body.url ? 'http' : 'stdio'
  if (!TRANSPORTS.has(transport)) throw badRequest('传输方式仅支持 stdio、http 或 sse')

  const command = String(body.command || '').trim().slice(0, 500)
  const args = cleanArgs(body.args)
  const cwd = String(body.cwd || '').trim().slice(0, 500)
  const env = cleanStringMap(body.env)
  const url = String(body.url || '').trim().slice(0, 1000)
  const headers = cleanStringMap(body.headers)
  const enabled = body.enabled !== false

  if (transport === 'stdio') {
    if (!command) throw badRequest('stdio 模式必须填写启动命令（如 node、npx、uvx）')
  } else {
    let parsed
    try { parsed = new URL(url) } catch { throw badRequest('请填写有效的 HTTP / HTTPS 服务地址') }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw badRequest('服务地址必须以 http:// 或 https:// 开头')
  }
  return { id, name, transport, command, args, cwd, env, url, headers, enabled }
}

export function detectAdapter(server, tools = []) {
  const names = new Set((tools || []).map(t => t.name))
  if (names.has('flow_generate') && names.has('flow_wait')) return 'flow'
  const hint = `${server.id} ${server.name} ${server.command} ${(server.args || []).join(' ')}`.toLowerCase()
  if (server.id.toLowerCase() === 'flow' || hint.includes('flow_on_antigravity') || hint.includes('flow-mcp')) return 'flow'
  return ''
}

export function parseToolResult(result) {
  const content = Array.isArray(result?.content) ? result.content : []
  const texts = content.filter(c => c?.type === 'text' && typeof c.text === 'string').map(c => c.text)
  const text = texts.join('\n').trim()
  let parsed = null
  if (result?.structuredContent && typeof result.structuredContent === 'object') {
    parsed = result.structuredContent
  } else if (text && (text.startsWith('{') || text.startsWith('['))) {
    try { parsed = JSON.parse(text) } catch { parsed = null }
  }
  return { isError: Boolean(result?.isError), text, parsed, content }
}

function buildSpawnEnv(customEnv = {}) {
  const base = { ...process.env }
  if (process.platform === 'darwin') {
    const extra = ['/usr/local/bin', '/opt/homebrew/bin', join(homedir(), '.cargo/bin')]
    const parts = String(base.PATH || '').split(':').filter(Boolean)
    for (const dir of extra) if (!parts.includes(dir)) parts.unshift(dir)
    base.PATH = parts.join(':')
  }
  return { ...base, ...customEnv }
}

function defaultDiscoverPaths() {
  const home = homedir()
  return [
    { source: 'Antigravity', path: join(home, '.gemini', 'config', 'mcp_config.json') },
    { source: 'Antigravity', path: join(home, '.gemini', 'antigravity', 'mcp_config.json') },
    { source: 'Cursor', path: join(home, '.cursor', 'mcp.json') },
    { source: 'Claude Desktop', path: join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json') },
    { source: 'Claude Code', path: join(home, '.claude.json') },
  ]
}

export function registerMcp(app, db, { discoverPaths = defaultDiscoverPaths } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS mcp_servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    transport TEXT NOT NULL,
    command TEXT NOT NULL DEFAULT '',
    args TEXT NOT NULL DEFAULT '[]',
    cwd TEXT NOT NULL DEFAULT '',
    env TEXT NOT NULL DEFAULT '{}',
    url TEXT NOT NULL DEFAULT '',
    headers TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL
  );`)

  const toModel = row => row && {
    id: row.id,
    name: row.name,
    transport: row.transport,
    command: row.command || '',
    args: parseJson(row.args, []),
    cwd: row.cwd || '',
    env: parseJson(row.env, {}),
    url: row.url || '',
    headers: parseJson(row.headers, {}),
    enabled: Boolean(row.enabled),
    created: row.created,
    updated: row.updated,
  }

  const getRow = id => toModel(db.prepare('SELECT * FROM mcp_servers WHERE id=?').get(id))
  const listRows = () => db.prepare('SELECT * FROM mcp_servers ORDER BY created ASC, id ASC').all().map(toModel)

  // 运行时连接池：serverId -> { client, transport, status, error, tools, stderr, connecting, connectedAt }
  const runtime = new Map()
  const stateOf = id => runtime.get(id) || { status: 'disconnected', error: '', tools: [], stderr: '', connectedAt: 0 }

  function publicView(server) {
    const rt = stateOf(server.id)
    return {
      ...server,
      status: rt.status,
      error: rt.error,
      toolCount: rt.tools.length,
      connectedAt: rt.connectedAt || 0,
      adapter: detectAdapter(server, rt.tools),
    }
  }

  async function disconnect(id) {
    const rt = runtime.get(id)
    if (!rt) return
    runtime.delete(id)
    try { await rt.client?.close?.() } catch {}
    try { await rt.transport?.close?.() } catch {}
  }

  async function connect(id) {
    const server = getRow(id)
    if (!server) throw httpError(404, `找不到名为「${id}」的 MCP 服务，请先在“设置 → MCP 服务”里添加`)
    if (!server.enabled) throw httpError(400, `MCP 服务「${server.name}」已停用，请先在“设置 → MCP 服务”里启用`)

    const existing = runtime.get(id)
    if (existing?.status === 'connected' && existing.client) return existing
    if (existing?.connecting) return existing.connecting

    const entry = {
      client: null,
      transport: null,
      status: 'connecting',
      error: '',
      tools: existing?.tools || [],
      stderr: '',
      connectedAt: 0,
      connecting: null,
    }
    runtime.set(id, entry)

    const task = (async () => {
      let transport
      if (server.transport === 'stdio') {
        transport = new StdioClientTransport({
          command: server.command,
          args: server.args,
          cwd: server.cwd || undefined,
          env: buildSpawnEnv(server.env),
          stderr: 'pipe',
        })
        if (transport.stderr) {
          transport.stderr.on('data', chunk => {
            entry.stderr = (entry.stderr + String(chunk)).slice(-STDERR_LIMIT)
          })
        }
      } else if (server.transport === 'sse') {
        transport = new SSEClientTransport(new URL(server.url), {
          requestInit: Object.keys(server.headers).length ? { headers: server.headers } : undefined,
        })
      } else {
        transport = new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: Object.keys(server.headers).length ? { headers: server.headers } : undefined,
        })
      }

      const client = new Client({ name: 'personal-workbench', version: '1.0.0' }, { capabilities: {} })
      transport.onclose = () => {
        if (runtime.get(id) === entry && entry.status === 'connected') {
          entry.status = 'disconnected'
          entry.client = null
          entry.transport = null
        }
      }
      transport.onerror = err => {
        if (runtime.get(id) === entry) {
          entry.error = err?.message || String(err || '连接异常')
        }
      }

      try {
        await client.connect(transport)
        const listed = await client.listTools()
        entry.client = client
        entry.transport = transport
        entry.tools = (listed?.tools || []).map(t => ({
          name: t.name,
          description: t.description || '',
          inputSchema: t.inputSchema || null,
        }))
        entry.status = 'connected'
        entry.error = ''
        entry.connectedAt = Date.now()
        entry.connecting = null
        return entry
      } catch (error) {
        try { await client.close() } catch {}
        try { await transport.close() } catch {}
        const tail = entry.stderr.trim().split('\n').slice(-4).join(' | ')
        entry.status = 'error'
        entry.error = (error?.message || '连接 MCP 服务失败') + (tail ? `（${tail}）` : '')
        entry.client = null
        entry.transport = null
        entry.connecting = null
        throw httpError(502, `连接 MCP「${server.name}」失败：${entry.error}`)
      }
    })()

    entry.connecting = task
    return task
  }

  async function listTools(id) {
    const entry = await connect(id)
    return entry.tools
  }

  async function callTool(id, name, args = {}, { timeoutMs = 120000, signal } = {}) {
    if (!name || typeof name !== 'string') throw badRequest('请提供要调用的工具名称')
    const entry = await connect(id)
    try {
      const raw = await entry.client.callTool(
        { name, arguments: args && typeof args === 'object' ? args : {} },
        undefined,
        { timeout: timeoutMs, signal },
      )
      return parseToolResult(raw)
    } catch (error) {
      if (signal?.aborted) throw httpError(499, '已取消')
      // 若子进程意外退出，自动标记为断开以便下次重连
      if (/closed|not connected|eof|broken pipe/i.test(String(error?.message || ''))) {
        await disconnect(id)
      }
      throw httpError(502, `MCP 工具 ${name} 调用失败：${error?.message || error}`)
    }
  }

  function upsert(body) {
    const clean = cleanMcpServer(body)
    const now = Date.now()
    const existing = getRow(clean.id)
    if (existing) {
      db.prepare(`UPDATE mcp_servers SET name=?, transport=?, command=?, args=?, cwd=?, env=?, url=?, headers=?, enabled=?, updated=? WHERE id=?`)
        .run(clean.name, clean.transport, clean.command, JSON.stringify(clean.args), clean.cwd, JSON.stringify(clean.env), clean.url, JSON.stringify(clean.headers), clean.enabled ? 1 : 0, now, clean.id)
    } else {
      db.prepare(`INSERT INTO mcp_servers (id,name,transport,command,args,cwd,env,url,headers,enabled,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(clean.id, clean.name, clean.transport, clean.command, JSON.stringify(clean.args), clean.cwd, JSON.stringify(clean.env), clean.url, JSON.stringify(clean.headers), clean.enabled ? 1 : 0, now, now)
    }
    return getRow(clean.id)
  }

  function discover() {
    const existingIds = new Set(listRows().map(s => s.id))
    const found = []
    const seen = new Set()
    for (const entry of discoverPaths()) {
      if (!existsSync(entry.path)) continue
      let json
      try { json = JSON.parse(readFileSync(entry.path, 'utf8')) } catch { continue }
      const map = json?.mcpServers && typeof json.mcpServers === 'object' ? json.mcpServers : null
      if (!map) continue
      for (const [id, raw] of Object.entries(map)) {
        if (!raw || typeof raw !== 'object' || seen.has(id) || !ID_PATTERN.test(id)) continue
        const transport = raw.url || raw.serverUrl ? (raw.type === 'sse' ? 'sse' : 'http') : 'stdio'
        if (transport === 'stdio' && !raw.command) continue
        const args = cleanArgs(raw.args)
        // 跳过工作台自身对外暴露的 MCP Server，避免自循环导入
        if (args.some(a => /personal-workbench[\\/]+server[\\/]+mcp-server\.js$/i.test(a))) continue
        seen.add(id)
        const server = {
          id,
          name: raw.name || (id === 'flow' ? 'Google Flow' : id),
          transport,
          command: String(raw.command || ''),
          args,
          cwd: String(raw.cwd || ''),
          env: cleanStringMap(raw.env),
          url: String(raw.url || raw.serverUrl || ''),
          headers: cleanStringMap(raw.headers),
          enabled: true,
        }
        found.push({
          ...server,
          source: entry.source,
          configPath: entry.path,
          installed: existingIds.has(id),
          adapter: detectAdapter(server),
        })
      }
    }
    return found
  }

  async function dispose() {
    await Promise.all([...runtime.keys()].map(id => disconnect(id)))
  }

  // ───── REST 路由 ─────
  app.get('/api/mcp/servers', () => ({ items: listRows().map(publicView) }))

  app.post('/api/mcp/servers', async (req, reply) => {
    try {
      const saved = upsert(req.body)
      await disconnect(saved.id)
      return reply.code(200).send(publicView(saved))
    } catch (error) {
      return reply.code(error.statusCode || 400).send({ error: error.message })
    }
  })

  app.post('/api/mcp/servers/import-json', async (req, reply) => {
    try {
      const text = typeof req.body?.json === 'string' ? req.body.json : JSON.stringify(req.body || {})
      let data
      try { data = JSON.parse(text) } catch { throw badRequest('JSON 格式不正确，请检查语法') }
      const map = data?.mcpServers && typeof data.mcpServers === 'object'
        ? data.mcpServers
        : (data?.id ? { [data.id]: data } : null)
      if (!map || !Object.keys(map).length) throw badRequest('未找到 mcpServers 配置块')
      const imported = []
      for (const [id, raw] of Object.entries(map)) {
        if (!raw || typeof raw !== 'object') continue
        const saved = upsert({
          id,
          name: raw.name || (id === 'flow' ? 'Google Flow' : id),
          transport: raw.transport || (raw.url || raw.serverUrl ? (raw.type === 'sse' ? 'sse' : 'http') : 'stdio'),
          command: raw.command,
          args: raw.args,
          cwd: raw.cwd,
          env: raw.env,
          url: raw.url || raw.serverUrl,
          headers: raw.headers,
          enabled: raw.disabled === true ? false : raw.enabled !== false,
        })
        await disconnect(saved.id)
        imported.push(publicView(saved))
      }
      if (!imported.length) throw badRequest('没有可导入的有效 MCP 服务')
      return { items: imported }
    } catch (error) {
      return reply.code(error.statusCode || 400).send({ error: error.message })
    }
  })

  app.delete('/api/mcp/servers/:id', async req => {
    const id = req.params.id
    await disconnect(id)
    const deleted = db.prepare('DELETE FROM mcp_servers WHERE id=?').run(id).changes
    return { deleted }
  })

  app.post('/api/mcp/servers/:id/connect', async (req, reply) => {
    try {
      const entry = await connect(req.params.id)
      const server = getRow(req.params.id)
      return { server: publicView(server), tools: entry.tools }
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: error.message })
    }
  })

  app.post('/api/mcp/servers/:id/disconnect', async req => {
    await disconnect(req.params.id)
    const server = getRow(req.params.id)
    return { ok: true, server: server ? publicView(server) : null }
  })

  app.get('/api/mcp/servers/:id/tools', async (req, reply) => {
    try {
      const tools = await listTools(req.params.id)
      return { items: tools }
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: error.message })
    }
  })

  app.post('/api/mcp/servers/:id/call', async (req, reply) => {
    try {
      const name = req.body?.name
      const args = req.body?.arguments ?? {}
      const timeoutMs = Math.max(5000, Math.min(300000, Number(req.body?.timeoutMs) || 60000))
      const result = await callTool(req.params.id, name, args, { timeoutMs })
      return result
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: error.message })
    }
  })

  app.get('/api/mcp/discover', () => ({ items: discover() }))

  return { getServer: getRow, listServers: listRows, upsert, connect, disconnect, listTools, callTool, discover, dispose }
}
