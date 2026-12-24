import { registerPublisher } from './lib/publisher.js'
import { foreignOriginError } from './lib/local-origin.js'
import { registerCustomers } from './lib/customers.js'
import { registerRewrite } from './lib/rewrite.js'
import { registerRewriteHistory } from './lib/rewrite-history.js'
import { registerImageStudio } from './lib/image-studio.js'
import { registerVideoStudio } from './lib/video-studio.js'
import { registerParseHistory } from './lib/parse-history.js'
import { registerNotes } from './lib/notes.js'
import { registerTasks, upgradeTasks } from './lib/tasks.js'
import { registerBackup, registerSettings } from './lib/backup.js'
import { registerEntries, upgradeEntries } from './lib/entries.js'
import { registerCountdowns } from './lib/countdowns.js'
import { registerFeeds } from './lib/feeds.js'
import { registerPersonal } from './lib/personal.js'
import { registerBookmarks } from './lib/bookmarks.js'
import { registerDownloadJobs } from './lib/download-jobs.js'
import { registerToolbox } from './lib/toolbox.js'
import { registerLibrary } from './lib/library.js'
import {warmNativeReveal} from './lib/native-open.js'
import { registerFileTools } from './lib/file-tools.js'
import { registerEngines } from './lib/engines.js'
import { registerTranscribe } from './lib/transcribe.js'
import { registerPet } from './lib/pet.js'
import { registerPetStudio } from './lib/pet-studio.js'
import { registerCanvas } from './lib/canvas.js'
import { registerCanvasAgent } from './lib/canvas-agent.js'
import { registerAgentStudio } from './lib/agent-studio.js'
import { registerAiAssets } from './lib/ai-assets.js'
import { registerNovel } from './lib/novel.js'
import { registerDrama } from './lib/drama.js'
import { registerFinance } from './lib/finance.js'
import { registerKnowledge } from './lib/knowledge.js'
import { registerMcp } from './lib/mcp.js'
import { registerMcpFlow } from './lib/mcp-flow.js'
import { registerMcpExpose } from './lib/mcp-expose.js'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { join } from 'node:path'
import { parseMedia } from './lib/media-parser.js'
import { prepareMedia } from './lib/media-quality.js'
import { platformReferer } from './lib/platforms.js'
import { registerParseRoutes } from './lib/parse-routes.js'
import { registerLogs } from './lib/logs.js'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dataDirectory, writablePublic } from './lib/app-paths.js'
import fastifyStatic from '@fastify/static'

const app = Fastify({ logger: true })
app.setErrorHandler((error, req, reply) => {
  const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500
  if (status >= 500) req.log.error(error)
  reply.code(status).send({ error: status >= 500 ? '服务器内部错误，请稍后重试' : error.message })
})
app.addHook('onRequest', async (req, reply) => {
  if (!req.url.startsWith('/api/')) return
  const error = foreignOriginError(req)
  if (error) return reply.code(403).send({ error })
})
mkdirSync(dataDirectory, { recursive: true })
registerLogs(app, { directory: dataDirectory })
const db = new Database(join(dataDirectory, 'workbench.db'))
db.pragma('journal_mode = WAL')
db.pragma('synchronous = NORMAL')
db.pragma('busy_timeout = 5000')
registerPublisher(app, db)
registerNotes(app, db)
registerTasks(app, db)
registerBookmarks(app, db)
registerToolbox(app,db)
registerLibrary(app,db)
registerFileTools(app)
registerEngines(app)
const settings = registerSettings(db)
registerBackup(app, db, { directory: join(dataDirectory, 'backups'), settings, afterRestore: () => { upgradeTasks(db); upgradeEntries(db) } })
registerCustomers(app, db, settings)
registerEntries(app, db, settings)
registerCountdowns(app, db)
registerFeeds(app, db)
registerPersonal(app, db, settings)

const history=registerParseHistory(app,db)
registerTranscribe(app,db)
registerRewrite(app, { history: registerRewriteHistory(app, db) })
const mcp = registerMcp(app, db)
const mcpFlow = registerMcpFlow(app, mcp)
registerMcpExpose(app, db, settings)
registerImageStudio(app, db, { mcpFlow })
registerCanvas(app, db)
registerCanvasAgent(app, db)
registerAgentStudio(app, db)
registerAiAssets(app, db)
registerNovel(app, db)
registerDrama(app, db)
registerFinance(app, db)
registerKnowledge(app, db, { settings })
registerVideoStudio(app, db, { mcpFlow })
const petStore = registerPet(app)
registerPetStudio(app, { petStore })
registerDownloadJobs(app, { parseMedia, prepareMedia, platformReferer, history })
registerParseRoutes(app, db, { parseMedia, prepareMedia, platformReferer, history })
if (process.env.WORKBENCH_DESKTOP === '1') {
  const token = process.env.WORKBENCH_SESSION_TOKEN
  if (!token) throw Error('Missing desktop session token')
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/__desktop/start?') && req.query.token === token) {
      reply.header('Set-Cookie', `workbench_session=${token}; HttpOnly; SameSite=Strict; Path=/`)
      return reply.redirect(req.query.view === 'island' ? '/island.html' : req.query.view === 'pet' ? '/pet.html' : '/')
    }
    const valid = String(req.headers.cookie || '').split(';').some(c => c.trim() === `workbench_session=${token}`)
    if (!valid) return reply.code(403).send({ error: 'Unauthorized' })
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return reply.code(403).send({ error: 'Invalid origin' })
  })
  app.get('/__desktop/start', () => ({}))
  mkdirSync(writablePublic, { recursive: true })
  await app.register(fastifyStatic, { root: [writablePublic, join(import.meta.dirname, '../dist')], index: ['index.html'] })
  app.setNotFoundHandler((req, reply) => req.url.startsWith('/api/') ? reply.code(404).send({ error: 'Not found' }) : reply.sendFile('index.html'))
}

async function startServer() {
  const isDesktop = process.env.WORKBENCH_DESKTOP === '1'
  const explicitPort = process.env.WORKBENCH_PORT !== undefined && process.env.WORKBENCH_PORT !== ''
  const preferredPort = isDesktop ? (explicitPort ? Number(process.env.WORKBENCH_PORT) : 38641) : 3001
  try {
    return await app.listen({ port: preferredPort, host: '127.0.0.1' })
  } catch (error) {
    // 桌面模式下优先固定端口以保持 IndexedDB/localStorage Origin 稳定；若端口被占用则回退到系统分配空闲端口
    if (isDesktop && !explicitPort && error?.code === 'EADDRINUSE') {
      app.log.warn({ port: preferredPort }, '默认桌面端口已被占用，自动回退到随机空闲端口')
      return await app.listen({ port: 0, host: '127.0.0.1' })
    }
    throw error
  }
}

let closing = false
function shutdown(signal) {
  if (closing) return
  closing = true
  app.log.info({ signal }, '收到退出信号，正在优雅关闭服务')
  const forceExit = setTimeout(() => process.exit(0), 2500)
  forceExit.unref()
  Promise.allSettled([app.close(), mcp.dispose()])
    .finally(() => {
      try { db.close() } catch {}
      process.exit(0)
    })
}
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

startServer().then(address => {
  if (process.env.WORKBENCH_READY_FILE) writeFileSync(process.env.WORKBENCH_READY_FILE, address)
  warmNativeReveal().catch(() => {})
}).catch(error => {
  app.log.error(error)
  process.exit(1)
})
