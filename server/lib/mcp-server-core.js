// 工作台 MCP Server 核心：
// - 以无端口内存 Fastify 实例复用全部已开放的业务模块，直接并发读写同一份 SQLite（WAL）与文件目录
// - 物理不注册密码库（Vault）、财务（Finance）、备份（Backup）、客户与个人习惯模块，从根源杜绝越权访问
// - 每次列出/调用工具均实时读取 app_settings['mcp_expose']，在桌面端设置里切换开关立即生效
import { existsSync, mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { dataDirectory } from './app-paths.js'
import { registerSettings } from './backup.js'
import { registerNotes } from './notes.js'
import { registerTasks } from './tasks.js'
import { registerBookmarks } from './bookmarks.js'
import { registerCountdowns } from './countdowns.js'
import { registerKnowledge } from './knowledge.js'
import { registerLibrary } from './library.js'
import { libraryPath } from './library-storage.js'
import { registerCanvas } from './canvas.js'
import { registerAiAssets } from './ai-assets.js'
import { registerDrama } from './drama.js'
import { registerNovel } from './novel.js'
import { registerMcp } from './mcp.js'
import { registerMcpFlow } from './mcp-flow.js'
import { registerImageStudio } from './image-studio.js'
import { registerVideoStudio } from './video-studio.js'
import { registerParseHistory } from './parse-history.js'
import { registerParseRoutes } from './parse-routes.js'
import { parseMedia } from './media-parser.js'
import { prepareMedia } from './media-quality.js'
import { platformReferer } from './platforms.js'
import { registerTranscribe } from './transcribe.js'
import {
  publicModelView,
  readExposeConfig,
  readSharedModels,
  resolveSharedModel,
} from './mcp-expose.js'

const IMAGE_MIMES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

async function fileToDataUrl(filePath) {
  if (!filePath || typeof filePath !== 'string' || !isAbsolute(filePath)) {
    throw new Error('参考图路径必须是本机绝对路径')
  }
  const ext = extname(filePath).toLowerCase()
  const mime = IMAGE_MIMES[ext]
  if (!mime) throw new Error(`不支持的图片格式：${ext || '未知'}（仅支持 PNG/JPG/WebP）`)
  const buf = await readFile(filePath)
  return `data:${mime};base64,${buf.toString('base64')}`
}

function okResult(payload) {
  return {
    content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }],
  }
}

function errResult(message) {
  return {
    isError: true,
    content: [{ type: 'text', text: String(message || '操作失败') }],
  }
}

export async function createWorkbenchMcpServer({
  dataDir = dataDirectory,
  fetchImpl = fetch,
  mcpFlowOverride = null,
} = {}) {
  mkdirSync(dataDir, { recursive: true })
  const db = new Database(join(dataDir, 'workbench.db'))
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('busy_timeout = 5000')

  const app = Fastify({ logger: false })
  app.setErrorHandler((error, req, reply) => {
    const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500
    reply.code(status).send({ error: error.message || '内部错误' })
  })

  const imgDir = join(dataDir, 'generated', 'images')
  const vidDir = join(dataDir, 'generated', 'videos')
  const canvasDir = join(dataDir, 'canvas')
  const aiAssetsDir = join(dataDir, 'ai-assets')
  const libDir = join(dataDir, 'library')

  const settings = registerSettings(db)
  registerNotes(app, db)
  registerTasks(app, db)
  registerBookmarks(app, db)
  registerCountdowns(app, db)
  registerKnowledge(app, db, { settings })
  registerLibrary(app, db, libDir)
  registerCanvas(app, db, { directory: canvasDir })
  registerAiAssets(app, db, { directory: aiAssetsDir })
  registerDrama(app, db)
  registerNovel(app, db)

  const mcp = registerMcp(app, db)
  const mcpFlow = mcpFlowOverride || registerMcpFlow(app, mcp, { tempDir: join(dataDir, 'tmp', 'mcp-flow') })
  registerImageStudio(app, db, { directory: imgDir, mcpFlow, fetchImpl })
  registerVideoStudio(app, db, { directory: vidDir, mcpFlow, fetchImpl })
  const parseHistory = registerParseHistory(app, db)
  registerParseRoutes(app, db, { parseMedia, prepareMedia, platformReferer, history: parseHistory })
  registerTranscribe(app, db)

  await app.ready()

  async function callApi(method, url, { payload, headers } = {}) {
    const res = await app.inject({ method, url, payload, headers })
    let body = null
    try { body = res.json() } catch { body = res.body }
    if (res.statusCode >= 400) {
      const msg = (body && typeof body === 'object' && body.error) || `HTTP ${res.statusCode}`
      throw new Error(msg)
    }
    return body
  }

  async function resolveReferenceDataUrl(ref) {
    if (!ref || typeof ref !== 'string') return ''
    if (ref.startsWith('data:image/')) return ref
    if (isAbsolute(ref)) return fileToDataUrl(ref)
    // 支持直接传工作台已生成的 imageId
    const row = db.prepare('SELECT file FROM gen_images WHERE id=?').get(ref)
    if (row?.file) return fileToDataUrl(join(imgDir, row.file))
    const asset = db.prepare('SELECT file FROM ai_assets WHERE id=?').get(ref)
    if (asset?.file) return fileToDataUrl(join(aiAssetsDir, asset.file))
    throw new Error(`找不到参考图：${ref}（请传入本机绝对路径、dataUrl 或工作台 imageId）`)
  }

  function resolveModelOrThrow(kind, args = {}) {
    const expose = readExposeConfig(settings)
    if (!expose.shareModels) {
      throw new Error('工作台尚未开启「共享模型配置给外部 Agent」，请在「设置 → MCP 服务」里开启并同步模型')
    }
    const picked = resolveSharedModel(settings, kind, { modelId: args.modelId, model: args.model })
    if (!picked) {
      throw new Error(`工作台尚未同步任何可用的${kind === 'image' ? '图片' : kind === 'video' ? '视频' : '语言'}模型，请在桌面端打开「设置 → MCP 服务」点一次同步模型`)
    }
    return { baseUrl: picked.baseUrl, apiKey: picked.apiKey, model: picked.model }
  }

  // ────────────── 30 个工具定义（按 5 个权限分组） ──────────────
  const tools = [
    // ===== 1. canvas =====
    {
      group: 'canvas',
      name: 'workbench_canvas_list',
      description: '列出工作台所有无限画布（返回 id、标题、节点数、更新时间）。',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => callApi('GET', '/api/canvases'),
    },
    {
      group: 'canvas',
      name: 'workbench_canvas_get',
      description: '读取指定无限画布的完整节点（nodes）、连线（edges）与视口状态。',
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', description: '画布 ID' } },
      },
      handler: async args => callApi('GET', `/api/canvases/${encodeURIComponent(args.id)}`),
    },
    {
      group: 'canvas',
      name: 'workbench_canvas_save',
      description: '新建或完整保存一张无限画布（节点类型为 text / image / video / note）。',
      inputSchema: {
        type: 'object',
        required: ['nodes'],
        properties: {
          id: { type: 'string', description: '画布 ID（留空则自动生成新 ID）' },
          title: { type: 'string', description: '画布标题' },
          nodes: { type: 'array', description: '节点数组' },
          edges: { type: 'array', description: '连线数组（默认空数组）' },
          viewport: { type: 'object', description: '视口 { x, y, zoom }' },
        },
      },
      handler: async args => {
        const id = args.id ? String(args.id).trim() : randomUUID()
        const saved = await callApi('PUT', `/api/canvases/${encodeURIComponent(id)}`, {
          payload: {
            title: args.title || '未命名画布',
            nodes: Array.isArray(args.nodes) ? args.nodes : [],
            edges: Array.isArray(args.edges) ? args.edges : [],
            viewport: args.viewport || { x: 0, y: 0, zoom: 1 },
          },
        })
        return { id, ...saved }
      },
    },
    {
      group: 'canvas',
      name: 'workbench_canvas_add_nodes',
      description: '向已有画布（或新建画布）批量追加文本/笔记/图片/视频卡片并自动排布坐标与连线，无需手动传回旧节点。',
      inputSchema: {
        type: 'object',
        required: ['nodes'],
        properties: {
          canvasId: { type: 'string', description: '目标画布 ID（留空则创建新画布）' },
          title: { type: 'string', description: '新建画布时的标题（可选）' },
          nodes: {
            type: 'array',
            description: '要追加的卡片列表，每项含 { id?, type: "text"|"image"|"video"|"note", position?: {x,y}, data: {...} }',
          },
          edges: {
            type: 'array',
            description: '要追加的连线列表，每项含 { id?, source, target, label? }',
          },
        },
      },
      handler: async args => {
        const id = args.canvasId ? String(args.canvasId).trim() : randomUUID()
        let current = { title: args.title || '未命名画布', nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }
        if (args.canvasId) {
          try { current = await callApi('GET', `/api/canvases/${encodeURIComponent(id)}`) } catch { /* 不存在则按新建处理 */ }
        }
        const existingNodes = Array.isArray(current.nodes) ? current.nodes : []
        const maxY = existingNodes.reduce((m, n) => Math.max(m, Number(n.position?.y) || 0), 0)
        const baseY = existingNodes.length ? maxY + 380 : 120
        const addedNodes = (Array.isArray(args.nodes) ? args.nodes : []).map((raw, idx) => ({
          id: raw.id || `n_${randomUUID().slice(0, 8)}`,
          type: raw.type || 'text',
          position: raw.position && Number.isFinite(raw.position.x) && Number.isFinite(raw.position.y)
            ? raw.position
            : { x: 120 + (idx % 4) * 380, y: baseY + Math.floor(idx / 4) * 360 },
          data: raw.data && typeof raw.data === 'object' ? raw.data : {},
        }))
        const addedEdges = (Array.isArray(args.edges) ? args.edges : []).map(e => ({
          id: e.id || `e_${randomUUID().slice(0, 8)}`,
          source: e.source,
          target: e.target,
          label: e.label || '',
        }))
        const saved = await callApi('PUT', `/api/canvases/${encodeURIComponent(id)}`, {
          payload: {
            title: args.title || current.title || '未命名画布',
            nodes: [...existingNodes, ...addedNodes],
            edges: [...(current.edges || []), ...addedEdges],
            viewport: current.viewport || { x: 0, y: 0, zoom: 1 },
          },
        })
        return {
          canvasId: id,
          addedNodeIds: addedNodes.map(n => n.id),
          totalNodes: saved.nodes?.length ?? (existingNodes.length + addedNodes.length),
          totalEdges: saved.edges?.length ?? ((current.edges || []).length + addedEdges.length),
        }
      },
    },
    {
      group: 'canvas',
      name: 'workbench_canvas_delete',
      description: '删除指定无限画布。',
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', description: '画布 ID' } },
      },
      handler: async args => callApi('DELETE', `/api/canvases/${encodeURIComponent(args.id)}`),
    },
    {
      group: 'canvas',
      name: 'workbench_canvas_upload_image',
      description: '将本机图片文件上传为无限画布资产，返回 { name, url }，可用于图片卡 results: [{ source: "asset", ref: name }]。',
      inputSchema: {
        type: 'object',
        properties: {
          filePath: { type: 'string', description: '本机图片绝对路径（PNG/JPG/WebP）' },
          dataUrl: { type: 'string', description: '或者直接传 data:image/...;base64,...' },
        },
      },
      handler: async args => {
        const dataUrl = args.dataUrl || await fileToDataUrl(args.filePath)
        const uploaded = await callApi('POST', '/api/canvases/assets', { payload: { dataUrl } })
        return { ...uploaded, filePath: join(canvasDir, uploaded.name) }
      },
    },

    // ===== 2. media =====
    {
      group: 'media',
      name: 'workbench_models_list',
      description: '列出工作台已共享的可用图片、视频与语言模型（含 Flow MCP 模型；绝不返回 API Key）。',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => {
        const expose = readExposeConfig(settings)
        if (!expose.shareModels) {
          return { shareModels: false, hint: '工作台未开启模型共享，请在设置 → MCP 服务中开启', chat: [], image: [], video: [] }
        }
        const shared = readSharedModels(settings)
        return {
          shareModels: true,
          updatedAt: shared.updatedAt,
          chat: shared.chat.map(m => publicModelView(m, 'chat')),
          image: shared.image.map(m => publicModelView(m, 'image')),
          video: shared.video.map(m => publicModelView(m, 'video')),
        }
      },
    },
    {
      group: 'media',
      name: 'workbench_image_generate',
      description: '使用工作台已配置的图片模型（含 Flow MCP）生成图片并自动落盘到工作台图片历史，返回图片 ID 与本机文件路径。',
      inputSchema: {
        type: 'object',
        required: ['prompt'],
        properties: {
          prompt: { type: 'string', description: '图片提示词' },
          model: { type: 'string', description: '可选：指定模型名称（留空使用工作台默认图片模型）' },
          modelId: { type: 'string', description: '可选：指定模型条目 ID（来自 workbench_models_list）' },
          size: { type: 'string', description: '可选：尺寸如 1024x1024、1792x1024、1024x1792' },
          n: { type: 'integer', description: '生成张数（1-4，默认 1）' },
          references: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：参考图列表，每项可为本机绝对路径、dataUrl 或工作台已有 imageId',
          },
        },
      },
      handler: async args => {
        const config = resolveModelOrThrow('image', args)
        const refs = []
        for (const r of (Array.isArray(args.references) ? args.references : []).slice(0, 4)) {
          refs.push(await resolveReferenceDataUrl(r))
        }
        const started = await callApi('POST', '/api/images/generate', {
          payload: {
            config,
            prompt: args.prompt,
            size: args.size,
            n: args.n || 1,
            references: refs,
          },
        })
        const deadline = Date.now() + 8 * 60 * 1000
        for (;;) {
          const job = await callApi('GET', `/api/images/jobs/${encodeURIComponent(started.id)}`)
          if (job.status === 'done') {
            const items = (job.items || []).map(it => {
              const row = db.prepare('SELECT file FROM gen_images WHERE id=?').get(it.id)
              return { ...it, filePath: row?.file ? join(imgDir, row.file) : '' }
            })
            return { jobId: started.id, model: config.model, items }
          }
          if (job.status === 'failed') throw new Error(job.error || '生图失败')
          if (Date.now() > deadline) throw new Error('等待图片生成超时')
          await new Promise(r => setTimeout(r, 800))
        }
      },
    },
    {
      group: 'media',
      name: 'workbench_image_list',
      description: '列出工作台最近生成的图片历史（返回 ID、提示词、模型、尺寸和本机文件路径）。',
      inputSchema: {
        type: 'object',
        properties: { limit: { type: 'integer', description: '返回数量（默认 20，最大 100）' } },
      },
      handler: async args => {
        const res = await callApi('GET', '/api/images')
        const limit = Math.max(1, Math.min(100, Number(args.limit) || 20))
        const items = (res.items || []).slice(0, limit).map(it => {
          const row = db.prepare('SELECT file FROM gen_images WHERE id=?').get(it.id)
          return { ...it, filePath: row?.file ? join(imgDir, row.file) : '' }
        })
        return { total: (res.items || []).length, items }
      },
    },
    {
      group: 'media',
      name: 'workbench_video_generate',
      description: '使用工作台已配置的视频模型（含 Flow MCP）提交视频生成任务；支持首帧参考图，可选等待生成完成并落盘 MP4。',
      inputSchema: {
        type: 'object',
        required: ['prompt'],
        properties: {
          prompt: { type: 'string', description: '视频提示词' },
          model: { type: 'string', description: '可选：指定模型名称（留空使用工作台默认视频模型）' },
          modelId: { type: 'string', description: '可选：指定模型条目 ID' },
          size: { type: 'string', description: '可选：分辨率如 1280x720、720x1280' },
          seconds: { type: 'string', description: '可选：时长秒数如 "8"、"10"' },
          reference: { type: 'string', description: '可选：首帧参考图（本机绝对路径、dataUrl 或工作台 imageId）' },
          wait: { type: 'boolean', description: '是否阻塞等待完成并下载 MP4（默认 false，建议耗时较长时设为 false 再轮询 workbench_video_status）' },
        },
      },
      handler: async args => {
        const config = resolveModelOrThrow('video', args)
        const reference = args.reference ? await resolveReferenceDataUrl(args.reference) : undefined
        let item = await callApi('POST', '/api/videos/generate', {
          payload: {
            config,
            prompt: args.prompt,
            size: args.size,
            seconds: args.seconds ? String(args.seconds) : undefined,
            reference,
          },
        })
        if (args.wait) {
          const deadline = Date.now() + 10 * 60 * 1000
          while (item.status === 'queued' || item.status === 'in_progress' || item.status === 'downloading') {
            if (Date.now() > deadline) break
            await new Promise(r => setTimeout(r, 3000))
            item = await callApi('POST', `/api/videos/${encodeURIComponent(item.id)}/sync`, { payload: { config } })
          }
        }
        const row = db.prepare('SELECT file FROM gen_videos WHERE id=?').get(item.id)
        return { ...item, filePath: row?.file ? join(vidDir, row.file) : '' }
      },
    },
    {
      group: 'media',
      name: 'workbench_video_status',
      description: '同步并查询工作台视频任务的最新状态与进度；完成后自动下载 MP4 并返回本机文件路径。',
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string', description: '视频记录 ID' },
          modelId: { type: 'string', description: '可选：若非 MCP 视频，可指定模型 ID' },
        },
      },
      handler: async args => {
        const rowBefore = db.prepare('SELECT remote_id, model FROM gen_videos WHERE id=?').get(args.id)
        if (!rowBefore) throw new Error('视频记录不存在')
        const payload = {}
        if (!String(rowBefore.remote_id || '').startsWith('mcp:')) {
          payload.config = resolveModelOrThrow('video', { modelId: args.modelId, model: rowBefore.model })
        }
        const item = await callApi('POST', `/api/videos/${encodeURIComponent(args.id)}/sync`, { payload })
        const row = db.prepare('SELECT file FROM gen_videos WHERE id=?').get(item.id)
        return { ...item, filePath: row?.file ? join(vidDir, row.file) : '' }
      },
    },
    {
      group: 'media',
      name: 'workbench_video_list',
      description: '列出工作台最近生成的视频历史（含状态、进度与 MP4 本机文件路径）。',
      inputSchema: {
        type: 'object',
        properties: { limit: { type: 'integer', description: '返回数量（默认 20，最大 100）' } },
      },
      handler: async args => {
        const res = await callApi('GET', '/api/videos')
        const limit = Math.max(1, Math.min(100, Number(args.limit) || 20))
        const items = (res.items || []).slice(0, limit).map(it => {
          const row = db.prepare('SELECT file FROM gen_videos WHERE id=?').get(it.id)
          return { ...it, filePath: row?.file ? join(vidDir, row.file) : '' }
        })
        return { total: (res.items || []).length, items }
      },
    },

    // ===== 3. creative =====
    {
      group: 'creative',
      name: 'workbench_drama_list',
      description: '列出工作台所有短剧/漫剧项目。',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => callApi('GET', '/api/drama/projects'),
    },
    {
      group: 'creative',
      name: 'workbench_drama_get',
      description: '获取指定短剧项目的完整信息（项目设定、全部集数、角色/场景/道具资产与分镜）。',
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', description: '短剧项目 ID' } },
      },
      handler: async args => callApi('GET', `/api/drama/projects/${encodeURIComponent(args.id)}`),
    },
    {
      group: 'creative',
      name: 'workbench_drama_upsert',
      description: '新建或更新短剧项目、分集、角色/场景/道具资产或分镜。',
      inputSchema: {
        type: 'object',
        required: ['action', 'data'],
        properties: {
          action: {
            type: 'string',
            enum: ['create_project', 'update_project', 'upsert_episode', 'upsert_asset', 'upsert_shot'],
            description: '操作类型',
          },
          projectId: { type: 'string', description: '项目 ID（create_project 外均必填）' },
          episodeId: { type: 'string', description: '分集 ID（更新分集或操作分镜时传）' },
          assetId: { type: 'string', description: '资产 ID（更新已有资产时传）' },
          shotId: { type: 'string', description: '分镜 ID（更新已有分镜时传）' },
          data: { type: 'object', description: '对应实体的字段对象' },
        },
      },
      handler: async args => {
        const d = args.data || {}
        if (args.action === 'create_project') return callApi('POST', '/api/drama/projects', { payload: d })
        if (!args.projectId) throw new Error('缺少 projectId')
        const pid = encodeURIComponent(args.projectId)
        if (args.action === 'update_project') return callApi('PUT', `/api/drama/projects/${pid}`, { payload: d })
        if (args.action === 'upsert_episode') {
          return args.episodeId
            ? callApi('PUT', `/api/drama/projects/${pid}/episodes/${encodeURIComponent(args.episodeId)}`, { payload: d })
            : callApi('POST', `/api/drama/projects/${pid}/episodes`, { payload: d })
        }
        if (args.action === 'upsert_asset') {
          return args.assetId
            ? callApi('PUT', `/api/drama/projects/${pid}/assets/${encodeURIComponent(args.assetId)}`, { payload: d })
            : callApi('POST', `/api/drama/projects/${pid}/assets`, { payload: d })
        }
        if (args.action === 'upsert_shot') {
          if (!args.episodeId) throw new Error('操作分镜必须提供 episodeId')
          const eid = encodeURIComponent(args.episodeId)
          return args.shotId
            ? callApi('PUT', `/api/drama/projects/${pid}/episodes/${eid}/shots/${encodeURIComponent(args.shotId)}`, { payload: d })
            : callApi('POST', `/api/drama/projects/${pid}/episodes/${eid}/shots`, { payload: d })
        }
        throw new Error(`不支持的 action：${args.action}`)
      },
    },
    {
      group: 'creative',
      name: 'workbench_novel_list',
      description: '列出工作台所有小说项目。',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => callApi('GET', '/api/novels'),
    },
    {
      group: 'creative',
      name: 'workbench_novel_get',
      description: '获取小说项目详情（世界观、角色、分卷、章节目录）；若传 chapterId 则直接返回该章节完整正文与上下文。',
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string', description: '小说 ID' },
          chapterId: { type: 'string', description: '可选：读取单章完整正文' },
        },
      },
      handler: async args => {
        const nid = encodeURIComponent(args.id)
        if (args.chapterId) return callApi('GET', `/api/novels/${nid}/chapters/${encodeURIComponent(args.chapterId)}`)
        return callApi('GET', `/api/novels/${nid}`)
      },
    },
    {
      group: 'creative',
      name: 'workbench_novel_upsert',
      description: '新建或更新小说、世界观设定、人物档案、分卷或章节正文。',
      inputSchema: {
        type: 'object',
        required: ['action', 'data'],
        properties: {
          action: {
            type: 'string',
            enum: ['create_novel', 'update_novel', 'upsert_world', 'upsert_character', 'upsert_volume', 'upsert_chapter'],
          },
          novelId: { type: 'string', description: '小说 ID（create_novel 外均必填）' },
          itemId: { type: 'string', description: '可选：更新已有条目/角色/分卷/章节时的 ID' },
          data: { type: 'object', description: '字段内容' },
        },
      },
      handler: async args => {
        const d = args.data || {}
        if (args.action === 'create_novel') return callApi('POST', '/api/novels', { payload: d })
        if (!args.novelId) throw new Error('缺少 novelId')
        const nid = encodeURIComponent(args.novelId)
        const iid = args.itemId ? encodeURIComponent(args.itemId) : ''
        if (args.action === 'update_novel') return callApi('PUT', `/api/novels/${nid}`, { payload: d })
        const map = { upsert_world: 'world', upsert_character: 'characters', upsert_volume: 'volumes', upsert_chapter: 'chapters' }
        const seg = map[args.action]
        if (!seg) throw new Error(`不支持的 action：${args.action}`)
        return iid
          ? callApi('PUT', `/api/novels/${nid}/${seg}/${iid}`, { payload: d })
          : callApi('POST', `/api/novels/${nid}/${seg}`, { payload: d })
      },
    },
    {
      group: 'creative',
      name: 'workbench_ai_assets_list',
      description: '列出或搜索工作台 AI 资产库（角色/场景/道具参考图等，附带本机文件路径）。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词筛选' },
          category: { type: 'string', description: '分类筛选（如 character / scene / prop / style / all）' },
        },
      },
      handler: async args => {
        const qs = new URLSearchParams()
        if (args.query) qs.set('q', args.query)
        if (args.category) qs.set('category', args.category)
        const res = await callApi('GET', `/api/ai-assets${qs.toString() ? '?' + qs : ''}`)
        const items = (res.items || []).map(it => {
          const row = db.prepare('SELECT file FROM ai_assets WHERE id=?').get(it.id)
          return { ...it, filePath: row?.file ? join(aiAssetsDir, row.file) : '' }
        })
        return { items }
      },
    },

    // ===== 4. productivity =====
    {
      group: 'productivity',
      name: 'workbench_notes_list',
      description: '搜索或分页列出工作台笔记（支持按关键词与分类筛选）。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词' },
          category: { type: 'string', description: '分类名称' },
          page: { type: 'integer', description: '页码（默认 1）' },
          size: { type: 'integer', description: '每页条数（1-50，默认 20）' },
        },
      },
      handler: async args => {
        const qs = new URLSearchParams()
        if (args.query) qs.set('query', args.query)
        if (args.category) qs.set('category', args.category)
        qs.set('page', String(args.page || 1))
        qs.set('size', String(args.size || 20))
        return callApi('GET', `/api/notes?${qs}`)
      },
    },
    {
      group: 'productivity',
      name: 'workbench_notes_get',
      description: '读取指定笔记的完整内容。',
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', description: '笔记 ID' } },
      },
      handler: async args => callApi('GET', `/api/notes/${encodeURIComponent(args.id)}`),
    },
    {
      group: 'productivity',
      name: 'workbench_notes_save',
      description: '新建或更新一篇工作台笔记。',
      inputSchema: {
        type: 'object',
        required: ['title', 'content'],
        properties: {
          id: { type: 'string', description: '笔记 ID（留空则自动新建）' },
          title: { type: 'string', description: '笔记标题' },
          content: { type: 'string', description: '笔记正文（纯文本或 Markdown）' },
          category: { type: 'string', description: '分类（默认“工作”）' },
          pinned: { type: 'boolean', description: '是否置顶' },
        },
      },
      handler: async args => {
        const id = args.id ? String(args.id).trim() : randomUUID()
        const res = await callApi('PUT', `/api/notes/${encodeURIComponent(id)}`, {
          payload: {
            title: args.title,
            content: args.content,
            category: args.category || '工作',
            ...(args.pinned !== undefined ? { pinned: Boolean(args.pinned) } : {}),
          },
        })
        return { id, ...res }
      },
    },
    {
      group: 'productivity',
      name: 'workbench_tasks_list',
      description: '列出工作台待办任务（默认返回未完成 + 最近 7 天已完成；可按清单过滤或包含更早的已完成记录）。',
      inputSchema: {
        type: 'object',
        properties: {
          list: { type: 'string', description: '可选：按清单名筛选' },
          includeDone: { type: 'boolean', description: '是否额外附带历史已完成任务' },
        },
      },
      handler: async args => {
        const res = await callApi('GET', '/api/tasks')
        let items = Array.isArray(res) ? res : (res.items || res.tasks || [])
        if (args.list) items = items.filter(t => t.list === args.list)
        if (args.includeDone) {
          const doneRes = await callApi('GET', '/api/tasks/done?limit=50')
          const doneItems = Array.isArray(doneRes) ? doneRes : (doneRes.items || [])
          const seen = new Set(items.map(i => i.id))
          for (const d of doneItems) {
            if (!seen.has(d.id) && (!args.list || d.list === args.list)) items.push(d)
          }
        }
        return { count: items.length, items }
      },
    },
    {
      group: 'productivity',
      name: 'workbench_tasks_manage',
      description: '新建、修改、完成、重开或删除工作台待办任务。',
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['create', 'update', 'complete', 'reopen', 'delete'] },
          id: { type: 'string', description: '任务 ID（create 之外均必填）' },
          title: { type: 'string', description: '任务标题' },
          note: { type: 'string', description: '备注' },
          list: { type: 'string', description: '所属清单名称' },
          important: { type: 'boolean', description: '是否标记为重要' },
          plannedOn: { type: 'string', description: '安排日期 YYYY-MM-DD' },
          time: { type: 'string', description: '提醒时间 HH:MM（需配合 plannedOn）' },
          deadline: { type: 'string', description: '截止日期 YYYY-MM-DD' },
          checklist: { type: 'array', description: '子步骤 [{ title, done }]' },
        },
      },
      handler: async args => {
        const fields = {}
        for (const k of ['title', 'note', 'list', 'important', 'plannedOn', 'time', 'deadline', 'checklist']) {
          if (args[k] !== undefined) fields[k] = args[k]
        }
        if (args.action === 'create') return callApi('POST', '/api/tasks', { payload: fields })
        if (!args.id) throw new Error('缺少任务 id')
        const tid = encodeURIComponent(args.id)
        if (args.action === 'update') return callApi('PATCH', `/api/tasks/${tid}`, { payload: fields })
        if (args.action === 'complete') return callApi('POST', `/api/tasks/${tid}/done`, { payload: { done: true } })
        if (args.action === 'reopen') return callApi('POST', `/api/tasks/${tid}/done`, { payload: { done: false } })
        if (args.action === 'delete') return callApi('DELETE', `/api/tasks/${tid}`)
        throw new Error(`不支持的 action：${args.action}`)
      },
    },
    {
      group: 'productivity',
      name: 'workbench_knowledge_search',
      description: '浏览工作台本地知识库目录树，或按关键词全文检索 Markdown 知识文档。',
      inputSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['search', 'tree'], description: '模式（有 query 时默认 search，否则 tree）' },
          query: { type: 'string', description: '检索关键词' },
        },
      },
      handler: async args => {
        const mode = args.mode || (args.query ? 'search' : 'tree')
        if (mode === 'search') {
          return callApi('GET', `/api/knowledge/search?q=${encodeURIComponent(args.query || '')}`)
        }
        return callApi('GET', '/api/knowledge/tree')
      },
    },
    {
      group: 'productivity',
      name: 'workbench_knowledge_note',
      description: '读取、新建或更新工作台本地知识库中的 Markdown 文档。',
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['read', 'create', 'update'] },
          path: { type: 'string', description: '相对路径，例如 "项目/方案.md"' },
          dir: { type: 'string', description: 'create 时可选：目录路径' },
          title: { type: 'string', description: 'create 时可选：标题' },
          content: { type: 'string', description: 'Markdown 正文（create/update 时传）' },
        },
      },
      handler: async args => {
        if (args.action === 'read') return callApi('GET', `/api/knowledge/note?path=${encodeURIComponent(args.path || '')}`)
        if (args.action === 'create') {
          return callApi('POST', '/api/knowledge/note', {
            payload: { path: args.path, dir: args.dir, title: args.title, content: args.content },
          })
        }
        if (args.action === 'update') {
          return callApi('PUT', '/api/knowledge/note', { payload: { path: args.path, content: args.content } })
        }
        throw new Error(`不支持的 action：${args.action}`)
      },
    },
    {
      group: 'productivity',
      name: 'workbench_bookmarks_countdowns',
      description: '查看、新增或删除工作台的书签或倒数日。',
      inputSchema: {
        type: 'object',
        required: ['kind', 'action'],
        properties: {
          kind: { type: 'string', enum: ['bookmarks', 'countdowns'] },
          action: { type: 'string', enum: ['list', 'save', 'delete'] },
          id: { type: 'string', description: '条目 ID（更新或删除时传）' },
          data: { type: 'object', description: '书签 { name, url, icon?, color? } 或倒数日 { title, date, ... }' },
        },
      },
      handler: async args => {
        if (args.kind === 'bookmarks') {
          if (args.action === 'list') return { items: await callApi('GET', '/api/bookmarks') }
          if (args.action === 'delete') return callApi('DELETE', `/api/bookmarks/${encodeURIComponent(args.id || '')}`)
          const id = args.id || randomUUID()
          const d = args.data || {}
          return callApi('PUT', `/api/bookmarks/${encodeURIComponent(id)}`, {
            payload: { name: d.name, url: d.url, icon: d.icon || '', color: d.color || '#3b82f6' },
          })
        }
        if (args.kind === 'countdowns') {
          if (args.action === 'list') return { items: await callApi('GET', '/api/countdowns') }
          if (args.action === 'delete') return callApi('DELETE', `/api/countdowns/${encodeURIComponent(args.id || '')}`)
          const d = args.data || {}
          return args.id
            ? callApi('PUT', `/api/countdowns/${encodeURIComponent(args.id)}`, { payload: d })
            : callApi('POST', '/api/countdowns', { payload: d })
        }
        throw new Error('kind 仅支持 bookmarks 或 countdowns')
      },
    },

    // ===== 5. tools =====
    {
      group: 'tools',
      name: 'workbench_library_list',
      description: '浏览工作台本地资料库文件夹与文件（返回本机绝对路径），也支持创建文件夹或将本机文件导入资料库。',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'mkdir', 'import'], description: '默认 list' },
          parent: { type: 'string', description: '父文件夹 ID（留空表示根目录）' },
          name: { type: 'string', description: 'mkdir 时的文件夹名称' },
          paths: { type: 'array', items: { type: 'string' }, description: 'import 时的本机文件绝对路径数组' },
        },
      },
      handler: async args => {
        const action = args.action || 'list'
        if (action === 'mkdir') return callApi('POST', '/api/library/folders', { payload: { parent: args.parent || '', name: args.name } })
        if (action === 'import') {
          return callApi('POST', '/api/library/import', {
            headers: { 'x-workbench-drop': '1' },
            payload: { parent: args.parent || '', paths: args.paths || [] },
          })
        }
        const res = await callApi('GET', `/api/library${args.parent ? '?parent=' + encodeURIComponent(args.parent) : ''}`)
        const get = id => db.prepare('SELECT * FROM library_items WHERE id=?').get(id)
        const items = (res.items || []).map(it => ({
          ...it,
          filePath: existsSync(libraryPath(libDir, it, get)) ? libraryPath(libDir, it, get) : '',
        }))
        return { crumbs: res.crumbs || [], items }
      },
    },
    {
      group: 'tools',
      name: 'workbench_media_parse',
      description: '使用工作台媒体解析引擎解析视频/图文链接（抖音、B站、小红书等），返回标题、作者、清晰度与媒体信息。',
      inputSchema: {
        type: 'object',
        required: ['url'],
        properties: {
          url: { type: 'string', description: '要解析的链接或分享文案' },
          quality: { type: 'string', description: '可选：画质偏好' },
        },
      },
      handler: async args => callApi('POST', '/api/parse', { payload: { url: args.url, quality: args.quality } }),
    },
    {
      group: 'tools',
      name: 'workbench_transcribe_status',
      description: '查看工作台本机音视频转写引擎（ASR / FFmpeg）状态，或读取已保存的历史转写文稿。',
      inputSchema: {
        type: 'object',
        properties: {
          historyId: { type: 'integer', description: '可选：解析历史 ID（与 videoIndex 配合读取已保存文稿）' },
          videoIndex: { type: 'integer', description: '可选：视频序号（默认 0）' },
        },
      },
      handler: async args => {
        if (args.historyId != null) {
          return callApi('GET', `/api/transcribe/saved/${encodeURIComponent(args.historyId)}/${encodeURIComponent(args.videoIndex || 0)}`)
        }
        return callApi('GET', '/api/transcribe/status')
      },
    },
  ]

  const toolByName = new Map(tools.map(t => [t.name, t]))

  const isAllowed = group => {
    const cfg = readExposeConfig(settings)
    return Boolean(cfg.enabled && cfg.modules?.[group])
  }

  const server = new Server(
    { name: 'personal-workbench', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const cfg = readExposeConfig(settings)
    if (!cfg.enabled) return { tools: [] }
    return {
      tools: tools
        .filter(t => cfg.modules?.[t.group])
        .map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    }
  })

  server.setRequestHandler(CallToolRequestSchema, async req => {
    const { name, arguments: args = {} } = req.params
    const tool = toolByName.get(name)
    if (!tool) return errResult(`未知工具：${name}`)
    const cfg = readExposeConfig(settings)
    if (!cfg.enabled) return errResult('工作台 MCP 服务当前已关闭，请在桌面端「设置 → MCP 服务」里开启对外开放开关')
    if (!isAllowed(tool.group)) return errResult(`工作台未开放「${tool.group}」模块权限，请在桌面端「设置 → MCP 服务」中勾选开启`)
    try {
      const data = await tool.handler(args && typeof args === 'object' ? args : {})
      return okResult(data)
    } catch (error) {
      return errResult(error?.message || String(error))
    }
  })

  async function close() {
    await mcp.dispose().catch(() => {})
    await app.close().catch(() => {})
    try { db.close() } catch {}
  }

  return { server, app, db, settings, close }
}
