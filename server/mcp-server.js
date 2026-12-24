#!/usr/bin/env node
// 工作台标准 MCP Server（stdio 传输）：
// 供 Antigravity (AGY) / Codex CLI / Claude Code / Cursor 直接挂载调用。
// 任何非协议日志一律导向 stderr，确保 stdout 严格只输出 MCP JSON-RPC 帧。
console.log = (...args) => console.error(...args)
console.info = (...args) => console.error(...args)
console.warn = (...args) => console.error(...args)

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createWorkbenchMcpServer } from './lib/mcp-server-core.js'

const instance = await createWorkbenchMcpServer()
const transport = new StdioServerTransport()
await instance.server.connect(transport)

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  await instance.close().catch(() => {})
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
process.stdin.on('close', shutdown)
