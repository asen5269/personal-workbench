// 工作台作为 MCP Server 对外开放的配置与模型共享桥接：
// - 权限开关持久化到 app_settings['mcp_expose']，mcp-server.js 每次列出/调用工具时实时读取
// - 模型配置快照持久化到 app_settings['mcp_shared_models']（仅在用户开启 shareModels 时写入；对外只暴露脱敏摘要，绝不泄露 API Key）
// - 密码库（Vault）、财务（Finance）、备份恢复（Backup）等隐私模块在 MCP Server 中物理不注册，无法被外部 Agent 访问
import { join, resolve } from 'node:path'
import { dataDirectory } from './app-paths.js'
import { badRequest } from './http-error.js'

export const MCP_EXPOSE_KEY = 'mcp_expose'
export const MCP_MODELS_KEY = 'mcp_shared_models'

export const EXPOSE_MODULE_LIST = [
  { id: 'canvas', label: '无限画布', desc: '读写画布、自动排布添加图文/视频卡片、连线与上传参考图' },
  { id: 'media', label: '生图 / 生视频', desc: '调用工作台已配置的图片/视频模型（含 Flow MCP）生成并落盘，查看历史' },
  { id: 'creative', label: '短剧 / 小说 / AI 资产', desc: '管理短剧项目、分集、角色/场景/分镜、小说章节与 AI 资产库' },
  { id: 'productivity', label: '笔记 / 待办 / 知识库', desc: '读写笔记、管理待办任务、检索/编辑本地知识库、书签与倒数日' },
  { id: 'tools', label: '资料库与媒体工具', desc: '浏览/导入资料库文件、解析视频链接、查看音视频转写状态与文稿' },
]

export const DEFAULT_EXPOSE_CONFIG = {
  enabled: true,
  shareModels: true,
  modules: {
    canvas: true,
    media: true,
    creative: true,
    productivity: true,
    tools: true,
  },
}

const VALID_MODULES = new Set(EXPOSE_MODULE_LIST.map(m => m.id))

export function cleanExposeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const modules = {}
  for (const id of VALID_MODULES) {
    modules[id] = src.modules && typeof src.modules === 'object' && id in src.modules
      ? Boolean(src.modules[id])
      : DEFAULT_EXPOSE_CONFIG.modules[id]
  }
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : DEFAULT_EXPOSE_CONFIG.enabled,
    shareModels: src.shareModels !== undefined ? Boolean(src.shareModels) : DEFAULT_EXPOSE_CONFIG.shareModels,
    modules,
  }
}

export function readExposeConfig(settings) {
  const raw = settings?.get?.(MCP_EXPOSE_KEY)
  if (!raw) return cleanExposeConfig(DEFAULT_EXPOSE_CONFIG)
  if (typeof raw === 'object') return cleanExposeConfig(raw)
  try { return cleanExposeConfig(JSON.parse(raw)) } catch { return cleanExposeConfig(DEFAULT_EXPOSE_CONFIG) }
}

const cleanModelEntry = item => {
  if (!item || typeof item !== 'object') return null
  const baseUrl = String(item.baseUrl || '').trim().slice(0, 500)
  const model = String(item.model || '').trim().slice(0, 200)
  const apiKey = String(item.apiKey || '').trim().slice(0, 500)
  const isMcp = /^mcp:\/\//i.test(baseUrl)
  if (!baseUrl || !model || (!apiKey && !isMcp)) return null
  return {
    id: String(item.id || `${model}:${baseUrl}`).trim().slice(0, 120),
    label: String(item.label || '').trim().slice(0, 80),
    baseUrl,
    apiKey: apiKey || 'mcp',
    model,
    isDefault: Boolean(item.isDefault),
  }
}

export function cleanSharedModels(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const pick = list => (Array.isArray(list) ? list.map(cleanModelEntry).filter(Boolean).slice(0, 40) : [])
  return {
    chat: pick(src.chat),
    image: pick(src.image),
    video: pick(src.video),
    updatedAt: Date.now(),
  }
}

export function readSharedModels(settings) {
  const raw = settings?.get?.(MCP_MODELS_KEY)
  if (!raw) return { chat: [], image: [], video: [], updatedAt: 0 }
  let parsed = raw
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw) } catch { return { chat: [], image: [], video: [], updatedAt: 0 } }
  }
  return {
    chat: Array.isArray(parsed?.chat) ? parsed.chat : [],
    image: Array.isArray(parsed?.image) ? parsed.image : [],
    video: Array.isArray(parsed?.video) ? parsed.video : [],
    updatedAt: Number(parsed?.updatedAt) || 0,
  }
}

export function publicModelView(entry, kind) {
  const isMcp = /^mcp:\/\//i.test(entry.baseUrl)
  let source = ''
  try {
    source = isMcp ? `MCP · ${entry.baseUrl.replace(/^mcp:\/\//i, '')}` : new URL(entry.baseUrl).host
  } catch { source = entry.baseUrl }
  return {
    id: entry.id,
    kind,
    label: entry.label || entry.model,
    model: entry.model,
    source,
    isDefault: Boolean(entry.isDefault),
  }
}

export function resolveSharedModel(settings, kind, { modelId = '', model = '' } = {}) {
  const pool = readSharedModels(settings)[kind] || []
  if (!pool.length) return null
  if (modelId) {
    const exact = pool.find(m => m.id === modelId)
    if (exact) return exact
  }
  if (model) {
    const lower = String(model).trim().toLowerCase()
    const exact = pool.find(m => m.model.toLowerCase() === lower || (m.label && m.label.toLowerCase() === lower))
    if (exact) return exact
  }
  return pool.find(m => m.isDefault) || pool[0]
}

export function buildClientSnippets({
  nodePath = process.execPath,
  scriptPath = resolve(join(import.meta.dirname, '../mcp-server.js')),
  dataDir = resolve(dataDirectory),
} = {}) {
  const env = { WORKBENCH_DATA_DIR: dataDir }
  const agyJson = JSON.stringify({
    mcpServers: {
      workbench: {
        command: nodePath,
        args: [scriptPath],
        env,
      },
    },
  }, null, 2)

  const escToml = s => String(s).replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  const codexToml = [
    '[mcp_servers.workbench]',
    `command = "${escToml(nodePath)}"`,
    `args = ["${escToml(scriptPath)}"]`,
    '',
    '[mcp_servers.workbench.env]',
    `WORKBENCH_DATA_DIR = "${escToml(dataDir)}"`,
  ].join('\n')

  const claudeCmd = `claude mcp add workbench -e WORKBENCH_DATA_DIR="${dataDir}" -- "${nodePath}" "${scriptPath}"`

  return { antigravity: agyJson, codex: codexToml, claude: claudeCmd }
}

export function registerMcpExpose(app, db, settings, {
  scriptPath = resolve(join(import.meta.dirname, '../mcp-server.js')),
  dataDir = resolve(dataDirectory),
} = {}) {
  const summaryOf = () => {
    const models = readSharedModels(settings)
    return {
      chat: models.chat.map(m => publicModelView(m, 'chat')),
      image: models.image.map(m => publicModelView(m, 'image')),
      video: models.video.map(m => publicModelView(m, 'video')),
      updatedAt: models.updatedAt,
    }
  }

  app.get('/api/mcp/expose', () => {
    const config = readExposeConfig(settings)
    return {
      config,
      modules: EXPOSE_MODULE_LIST,
      scriptPath,
      dataDir,
      nodePath: process.execPath,
      sharedModels: summaryOf(),
      snippets: buildClientSnippets({ scriptPath, dataDir }),
    }
  })

  app.put('/api/mcp/expose', (req, reply) => {
    try {
      if (!req.body || typeof req.body !== 'object') throw badRequest('配置格式无效')
      const next = cleanExposeConfig(req.body)
      settings.set(MCP_EXPOSE_KEY, next)
      if (!next.shareModels) settings.set(MCP_MODELS_KEY, { chat: [], image: [], video: [], updatedAt: Date.now() })
      return { config: next, sharedModels: summaryOf() }
    } catch (error) {
      return reply.code(error.statusCode || 400).send({ error: error.message })
    }
  })

  app.put('/api/mcp/expose/models', (req, reply) => {
    try {
      const expose = readExposeConfig(settings)
      if (!expose.shareModels) {
        settings.set(MCP_MODELS_KEY, { chat: [], image: [], video: [], updatedAt: Date.now() })
        return { synced: false, sharedModels: summaryOf() }
      }
      const cleaned = cleanSharedModels(req.body)
      settings.set(MCP_MODELS_KEY, cleaned)
      return { synced: true, sharedModels: summaryOf() }
    } catch (error) {
      return reply.code(error.statusCode || 400).send({ error: error.message })
    }
  })
}
