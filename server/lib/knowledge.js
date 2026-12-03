// Obsidian 本地知识库连接模块：
// 必须连接本机已有的 Obsidian 仓库（Vault）目录后使用；自动扫描本机 Obsidian 配置发现已有仓库，
// 并支持一键调用 obsidian:// 协议在 Obsidian 客户端中定位当前笔记。
//   GET    /api/knowledge/tree              获取连接状态、本机发现的 Obsidian 仓库、文件树、标签与图谱
//   GET    /api/knowledge/note?path=        读取单篇 Markdown 原文、大纲、出链与反向链接
//   POST   /api/knowledge/note              新建笔记
//   PUT    /api/knowledge/note              保存笔记内容
//   POST   /api/knowledge/folder            新建文件夹
//   POST   /api/knowledge/rename            重命名或移动笔记/文件夹
//   DELETE /api/knowledge/item?path=        删除笔记或文件夹
//   GET    /api/knowledge/search?q=         全文检索
//   POST   /api/knowledge/vault             连接/切换/断开本机 Obsidian 仓库（{ path }，空串断开）
//   POST   /api/knowledge/open-in-obsidian  用本机 Obsidian 客户端打开指定笔记或仓库
//   POST   /api/knowledge/attachments       保存粘贴/上传的图片到仓库 attachments/
//   GET    /api/knowledge/attachments/*     读取附件图片
import { readdir, readFile, writeFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { join, resolve, relative, dirname, basename, extname, posix, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { badRequest, httpError } from './http-error.js'
import { sendFile, sniffImage } from './send-file.js'
import { cleanConfig, upstreamError } from './rewrite.js'

const execFileAsync = promisify(execFile)
const IGNORED_DIRS = new Set(['.git', '.obsidian', '.trash', 'node_modules', '.DS_Store'])
const VAULT_SETTING_KEY = 'knowledge_vault_dir'
const MAX_NOTE_BYTES = 5 * 1024 * 1024
const MAX_IMAGE_BYTES = 20 * 1024 * 1024

const toPosix = p => p.split('\\').join('/')
const stripExt = name => name.replace(/\.md$/i, '')

/** 校验并规范化相对路径，严防目录穿越 */
export function normalizeRelPath(raw) {
  const s = String(raw || '').trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
  if (!s || s.includes('\0')) return ''
  const parts = s.split('/').filter(Boolean)
  if (parts.some(p => p === '.' || p === '..' || /[<>:"|?*]/.test(p))) {
    throw badRequest('路径包含非法字符')
  }
  return parts.join('/')
}

export function resolveInside(root, relPath) {
  const clean = normalizeRelPath(relPath)
  const full = resolve(root, clean)
  const rel = relative(root, full)
  if (rel.startsWith('..') || isAbsolute(rel)) throw badRequest('路径超出知识库范围')
  return { clean, full }
}

/** 从 Markdown 文本提取 [[双向链接]]、#标签、H1-H4 大纲 */
export function parseMarkdownMeta(content = '') {
  const links = []
  const linkSet = new Set()
  const tags = []
  const tagSet = new Set()
  const headings = []

  const stripped = String(content).replace(/```[\s\S]*?```/g, m => m.replace(/[^\n]/g, ' '))

  const linkRe = /(?<!!)\[\[([^\]|#\n]+)(?:#[^\]|\n]+)?(?:\|[^\]\n]+)?\]\]/g
  let m
  while ((m = linkRe.exec(stripped)) !== null) {
    const target = m[1].trim()
    if (target && !linkSet.has(target)) {
      linkSet.add(target)
      links.push(target)
    }
  }

  const tagRe = /(?:^|[\s(（\[【])#([\p{L}\p{N}_/-]{1,32})/gu
  while ((m = tagRe.exec(stripped)) !== null) {
    const tag = m[1].replace(/\/+$/, '')
    if (tag && !/^\d+$/.test(tag) && !tagSet.has(tag)) {
      tagSet.add(tag)
      tags.push(tag)
    }
  }

  const lines = String(content).split('\n')
  let inFence = false
  lines.forEach((line, idx) => {
    if (/^\s*```/.test(line)) { inFence = !inFence; return }
    if (inFence) return
    const hm = line.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/)
    if (hm) headings.push({ level: hm[1].length, text: hm[2].trim(), line: idx + 1 })
  })

  const words = String(content).replace(/\s+/g, '').length
  return { links, tags, headings, words }
}

/** 读取本机 Obsidian 配置文件，自动发现所有已创建的本地仓库 */
export async function discoverObsidianVaults({ configPath } = {}) {
  const candidates = configPath
    ? [configPath]
    : process.platform === 'darwin'
      ? [join(homedir(), 'Library', 'Application Support', 'obsidian', 'obsidian.json')]
      : process.platform === 'win32'
        ? [join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'obsidian', 'obsidian.json')]
        : [join(homedir(), '.config', 'obsidian', 'obsidian.json')]

  for (const cfg of candidates) {
    const raw = await readFile(cfg, 'utf8').catch(() => '')
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw)
      const vaultsObj = parsed?.vaults
      if (!vaultsObj || typeof vaultsObj !== 'object') continue
      const list = []
      for (const [id, v] of Object.entries(vaultsObj)) {
        if (!v || typeof v.path !== 'string' || !isAbsolute(v.path)) continue
        const p = resolve(v.path)
        const dirStat = await stat(p).catch(() => null)
        if (!dirStat?.isDirectory()) continue
        const hasObs = Boolean((await stat(join(p, '.obsidian')).catch(() => null))?.isDirectory())
        list.push({
          id,
          name: basename(p) || p,
          path: p,
          open: Boolean(v.open),
          ts: Number(v.ts) || 0,
          hasObsidianConfig: hasObs,
        })
      }
      list.sort((a, b) => Number(b.open) - Number(a.open) || b.ts - a.ts)
      return list
    } catch {}
  }
  return []
}

async function openExternalUri(uri) {
  if (process.platform === 'darwin') {
    await execFileAsync('/usr/bin/open', [uri])
  } else if (process.platform === 'win32') {
    await execFileAsync('cmd.exe', ['/c', 'start', '', uri])
  } else {
    await execFileAsync('xdg-open', [uri])
  }
}

export function registerKnowledge(app, db, { settings, obsidianConfigPath } = {}) {
  async function getConnectedVault() {
    const saved = settings?.get?.(VAULT_SETTING_KEY)
    if (typeof saved !== 'string' || !saved.trim() || !isAbsolute(saved.trim())) return null
    const root = resolve(saved.trim())
    const info = await stat(root).catch(() => null)
    if (!info?.isDirectory()) return null
    return root
  }

  async function requireVault() {
    const root = await getConnectedVault()
    if (!root) throw httpError(400, '尚未连接 Obsidian 仓库，请先选择并连接本机 Obsidian 文件夹')
    return root
  }

  /** 递归扫描整个已连接 Vault */
  async function scanVault(root) {
    const notes = []
    const tagCounts = new Map()

    async function walk(dir, relDir) {
      const dirents = await readdir(dir, { withFileTypes: true }).catch(() => [])
      const folders = []
      const files = []
      for (const d of dirents) {
        if (d.name.startsWith('.') || IGNORED_DIRS.has(d.name)) continue
        const rel = relDir ? `${relDir}/${d.name}` : d.name
        const full = join(dir, d.name)
        if (d.isDirectory()) {
          if (rel === 'attachments') continue
          const children = await walk(full, rel)
          folders.push({ type: 'folder', name: d.name, path: rel, children })
        } else if (d.isFile() && /\.md$/i.test(d.name)) {
          const info = await stat(full).catch(() => null)
          if (!info || info.size > MAX_NOTE_BYTES) continue
          const content = await readFile(full, 'utf8').catch(() => '')
          const meta = parseMarkdownMeta(content)
          const title = stripExt(d.name)
          const entry = {
            type: 'note',
            name: d.name,
            title,
            path: rel,
            updated: Math.round(info.mtimeMs),
            size: info.size,
            words: meta.words,
            tags: meta.tags,
            links: meta.links,
          }
          notes.push({ ...entry, content })
          for (const t of meta.tags) tagCounts.set(t, (tagCounts.get(t) || 0) + 1)
          files.push(entry)
        }
      }
      folders.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
      files.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
      return [...folders, ...files]
    }

    const tree = await walk(root, '')

    const byNoExt = new Map()
    const byTitle = new Map()
    for (const n of notes) {
      byNoExt.set(stripExt(n.path).toLowerCase(), n)
      if (!byTitle.has(n.title.toLowerCase())) byTitle.set(n.title.toLowerCase(), n)
    }
    const resolveTarget = raw => {
      const clean = stripExt(String(raw || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')).toLowerCase()
      return byNoExt.get(clean) || byTitle.get(clean) || null
    }

    const edgeSet = new Set()
    const edges = []
    const degree = new Map()
    for (const n of notes) {
      for (const rawLink of n.links) {
        const target = resolveTarget(rawLink)
        if (!target || target.path === n.path) continue
        const key = `${n.path}->${target.path}`
        if (edgeSet.has(key)) continue
        edgeSet.add(key)
        edges.push({ source: n.path, target: target.path })
        degree.set(n.path, (degree.get(n.path) || 0) + 1)
        degree.set(target.path, (degree.get(target.path) || 0) + 1)
      }
    }

    const nodes = notes.map(n => ({
      id: n.path,
      title: n.title,
      folder: dirname(n.path) === '.' ? '' : toPosix(dirname(n.path)),
      tags: n.tags,
      degree: degree.get(n.path) || 0,
    }))

    const tags = [...tagCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))

    const hasObsidianConfig = Boolean((await stat(join(root, '.obsidian')).catch(() => null))?.isDirectory())

    return {
      connected: true,
      vaultPath: root,
      vaultName: basename(root) || 'Obsidian',
      hasObsidianConfig,
      tree,
      notes,
      tags,
      graph: { nodes, edges },
      resolveTarget,
    }
  }

  app.get('/api/knowledge/tree', async () => {
    const [root, vaults] = await Promise.all([
      getConnectedVault(),
      discoverObsidianVaults({ configPath: obsidianConfigPath }),
    ])
    if (!root) {
      return {
        connected: false,
        vaultPath: '',
        vaultName: '',
        hasObsidianConfig: false,
        vaults,
        tree: [],
        notes: [],
        tags: [],
        graph: { nodes: [], edges: [] },
      }
    }
    const snap = await scanVault(root)
    return {
      connected: true,
      vaultPath: snap.vaultPath,
      vaultName: snap.vaultName,
      hasObsidianConfig: snap.hasObsidianConfig,
      vaults,
      tree: snap.tree,
      notes: snap.notes.map(({ content, ...rest }) => rest),
      tags: snap.tags,
      graph: snap.graph,
    }
  })

  app.get('/api/knowledge/note', async req => {
    const root = await requireVault()
    const { clean, full } = resolveInside(root, req.query?.path)
    if (!clean || !/\.md$/i.test(clean)) throw badRequest('请指定有效的 Markdown 笔记路径')
    const info = await stat(full).catch(() => null)
    if (!info?.isFile()) throw httpError(404, '笔记不存在')
    const content = await readFile(full, 'utf8')
    const meta = parseMarkdownMeta(content)
    const snap = await scanVault(root)

    const outlinks = meta.links.map(raw => {
      const target = snap.resolveTarget(raw)
      return { raw, exists: Boolean(target), path: target?.path || '', title: target?.title || raw }
    })

    const backlinks = []
    for (const other of snap.notes) {
      if (other.path === clean) continue
      const matched = other.links.some(raw => snap.resolveTarget(raw)?.path === clean)
      if (!matched) continue
      const hitLine = other.content.split('\n').find(l => l.includes('[[') && (l.includes(stripExt(basename(clean))) || l.includes(stripExt(clean)))) || ''
      backlinks.push({
        path: other.path,
        title: other.title,
        excerpt: hitLine.trim().slice(0, 140),
        updated: other.updated,
      })
    }

    return {
      path: clean,
      title: stripExt(basename(clean)),
      content,
      updated: Math.round(info.mtimeMs),
      words: meta.words,
      tags: meta.tags,
      headings: meta.headings,
      outlinks,
      backlinks,
    }
  })

  app.post('/api/knowledge/note', async req => {
    const root = await requireVault()
    const body = req.body || {}
    let rel = ''
    if (body.path) {
      rel = normalizeRelPath(body.path)
      if (!/\.md$/i.test(rel)) rel += '.md'
    } else {
      const dir = body.dir ? normalizeRelPath(body.dir) : ''
      const rawTitle = String(body.title || '未命名笔记').trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, '').slice(0, 80) || '未命名笔记'
      const baseName = /\.md$/i.test(rawTitle) ? rawTitle : `${rawTitle}.md`
      rel = dir ? `${dir}/${baseName}` : baseName
    }
    const { clean, full } = resolveInside(root, rel)
    if (!clean) throw badRequest('笔记名称无效')
    const exists = await stat(full).catch(() => null)
    if (exists) {
      if (body.openIfExists) return { path: clean, title: stripExt(basename(clean)), existed: true }
      throw httpError(409, '同名笔记已存在')
    }
    await mkdir(dirname(full), { recursive: true })
    const title = stripExt(basename(clean))
    const content = typeof body.content === 'string' ? body.content : `# ${title}\n\n`
    await writeFile(full, content, 'utf8')
    return { path: clean, title, existed: false }
  })

  app.put('/api/knowledge/note', { bodyLimit: 6 * 1024 * 1024 }, async req => {
    const root = await requireVault()
    const body = req.body || {}
    const { clean, full } = resolveInside(root, body.path)
    if (!clean || !/\.md$/i.test(clean)) throw badRequest('无效的笔记路径')
    if (typeof body.content !== 'string') throw badRequest('笔记内容格式无效')
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, body.content, 'utf8')
    const meta = parseMarkdownMeta(body.content)
    return { path: clean, updated: Date.now(), words: meta.words, tags: meta.tags, headings: meta.headings }
  })

  app.post('/api/knowledge/folder', async req => {
    const root = await requireVault()
    const { clean, full } = resolveInside(root, req.body?.path)
    if (!clean) throw badRequest('请填写文件夹名称')
    await mkdir(full, { recursive: true })
    return { path: clean, name: basename(clean) }
  })

  app.post('/api/knowledge/rename', async req => {
    const root = await requireVault()
    const from = resolveInside(root, req.body?.from)
    let toRaw = String(req.body?.to || '').trim()
    if (!from.clean || !toRaw) throw badRequest('请提供原路径和目标路径')
    const fromStat = await stat(from.full).catch(() => null)
    if (!fromStat) throw httpError(404, '原文件或文件夹不存在')
    if (fromStat.isFile() && /\.md$/i.test(from.clean) && !/\.md$/i.test(toRaw)) toRaw += '.md'
    const to = resolveInside(root, toRaw)
    if (!to.clean) throw badRequest('目标路径无效')
    if (from.clean === to.clean) return { from: from.clean, to: to.clean }
    if (await stat(to.full).catch(() => null)) throw httpError(409, '目标位置已存在同名项')
    await mkdir(dirname(to.full), { recursive: true })
    await rename(from.full, to.full)
    return { from: from.clean, to: to.clean }
  })

  app.delete('/api/knowledge/item', async req => {
    const root = await requireVault()
    const { clean, full } = resolveInside(root, req.query?.path)
    if (!clean) throw badRequest('请指定要删除的路径')
    const info = await stat(full).catch(() => null)
    if (!info) return { deleted: 0 }
    await rm(full, { recursive: true, force: true })
    return { deleted: 1 }
  })

  app.get('/api/knowledge/search', async req => {
    const q = String(req.query?.q || '').trim().toLowerCase()
    if (!q) return { items: [] }
    const root = await requireVault()
    const snap = await scanVault(root)
    const items = []
    for (const n of snap.notes) {
      const inTitle = n.title.toLowerCase().includes(q) || n.path.toLowerCase().includes(q)
      const lines = n.content.split('\n')
      const hitLine = lines.find(l => l.toLowerCase().includes(q)) || ''
      if (!inTitle && !hitLine) continue
      items.push({
        path: n.path,
        title: n.title,
        tags: n.tags,
        updated: n.updated,
        excerpt: (hitLine || lines.find(l => l.trim() && !l.startsWith('#')) || '').trim().slice(0, 140),
        score: inTitle ? 2 : 1,
      })
    }
    items.sort((a, b) => b.score - a.score || b.updated - a.updated)
    return { items: items.slice(0, 80) }
  })

  app.post('/api/knowledge/vault', async req => {
    const next = typeof req.body?.path === 'string' ? req.body.path.trim() : ''
    if (!next) {
      settings?.set?.(VAULT_SETTING_KEY, '')
      return { connected: false, vaultPath: '', vaultName: '', hasObsidianConfig: false }
    }
    if (!isAbsolute(next)) throw badRequest('请提供有效的本机 Obsidian 仓库绝对路径')
    const resolved = resolve(next)
    const info = await stat(resolved).catch(() => null)
    if (!info?.isDirectory()) throw badRequest('所选路径不是有效文件夹')
    const hasObsidianConfig = Boolean((await stat(join(resolved, '.obsidian')).catch(() => null))?.isDirectory())
    if (!hasObsidianConfig && !req.body?.force) {
      throw httpError(400, '该目录中未检测到 .obsidian 文件夹，请确认它是否为 Obsidian 仓库')
    }
    settings?.set?.(VAULT_SETTING_KEY, resolved)
    return { connected: true, vaultPath: resolved, vaultName: basename(resolved), hasObsidianConfig }
  })

  app.post('/api/knowledge/open-in-obsidian', async req => {
    const root = await requireVault()
    const vaultName = basename(root)
    const rel = typeof req.body?.path === 'string' && req.body.path.trim() ? normalizeRelPath(req.body.path) : ''
    const uri = rel
      ? `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(stripExt(rel))}`
      : `obsidian://open?vault=${encodeURIComponent(vaultName)}`
    try {
      await openExternalUri(uri)
    } catch {
      throw httpError(500, '未能唤起 Obsidian，请确认本机已安装 Obsidian 客户端')
    }
    return { ok: true, uri }
  })

  app.post('/api/knowledge/attachments', { bodyLimit: 30 * 1024 * 1024 }, async req => {
    const root = await requireVault()
    const dataUrl = req.body?.dataUrl
    const match = typeof dataUrl === 'string' && dataUrl.match(/^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/=]+)$/)
    if (!match) throw badRequest('请提供 PNG、JPEG 或 WebP 图片')
    const buffer = Buffer.from(match[1], 'base64')
    if (buffer.length > MAX_IMAGE_BYTES) throw badRequest('图片不能超过 20MB')
    const type = sniffImage(buffer)
    if (!type) throw badRequest('只支持 PNG、JPEG、WebP 图片')
    const attachDir = join(root, 'attachments')
    await mkdir(attachDir, { recursive: true })
    const filename = `img-${Date.now()}-${randomUUID().slice(0, 6)}.${type.ext}`
    await writeFile(join(attachDir, filename), buffer)
    return {
      name: filename,
      path: posix.join('attachments', filename),
      url: `/api/knowledge/attachments/${encodeURIComponent(filename)}`,
    }
  })

  app.get('/api/knowledge/attachments/*', async (req, reply) => {
    const root = await requireVault()
    const rawRel = decodeURIComponent(req.params['*'] || '')
    const { clean, full } = resolveInside(join(root, 'attachments'), rawRel)
    if (!clean) throw badRequest('无效附件路径')
    const ext = extname(clean).toLowerCase()
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' }[ext] || 'application/octet-stream'
    return sendFile(req, reply, full, { type: mime, missing: '附件图片不存在' })
  })

  app.post('/api/knowledge/ask', { bodyLimit: 2 * 1024 * 1024 }, async req => {
    const config = cleanConfig(req.body?.config)
    const question = String(req.body?.question || '').trim().slice(0, 4000)
    if (!question) throw badRequest('请输入问题或指令')
    const root = await requireVault()
    const notePath = typeof req.body?.path === 'string' ? req.body.path : ''
    const contextBlocks = []
    if (notePath) {
      try {
        const { clean, full } = resolveInside(root, notePath)
        const content = await readFile(full, 'utf8')
        contextBlocks.push(`【当前笔记：${stripExt(basename(clean))}】\n${content.slice(0, 12000)}`)
        const meta = parseMarkdownMeta(content)
        if (meta.links.length) {
          const snap = await scanVault(root)
          for (const rawLink of meta.links.slice(0, 4)) {
            const linked = snap.resolveTarget(rawLink)
            if (linked && linked.path !== clean) {
              contextBlocks.push(`【关联双链笔记：${linked.title}】\n${linked.content.slice(0, 4000)}`)
            }
          }
        }
      } catch {}
    }
    const system = '你是用户的本地 Obsidian 知识库助手。请优先基于提供的当前笔记与关联双链笔记内容回答，保持结构清晰、简洁准确，使用 Markdown 格式输出。'
    const userMsg = contextBlocks.length ? `${contextBlocks.join('\n\n---\n\n')}\n\n---\n用户请求：${question}` : question
    const res = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: userMsg }],
        temperature: 0.4,
      }),
      signal: AbortSignal.timeout(90_000),
    })
    if (!res.ok) throw await upstreamError(res)
    const json = await res.json()
    const answer = json?.choices?.[0]?.message?.content || ''
    return { answer }
  })
}
