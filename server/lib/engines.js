// 离线引擎包：LibreOffice / FFmpeg / Pandoc / PDF 转 Word 不再打进核心安装包，
// 而是以 <id>.wbpack（7z 或 tar/zip 归档，根目录含 manifest.json）单独分发，
// 安装时勾选或在设置页导入，解压到数据目录下的 engines/<id>/。
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, readFileSync, readdirSync, createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rm, rename, readdir, stat, readFile } from 'node:fs/promises'
import { join, delimiter, basename } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { dataDirectory } from './app-paths.js'
import { findEngine } from './conversion-catalog.js'

const exec = promisify(execFile)
const win = process.platform === 'win32'
const exe = name => win ? name + '.exe' : name
export const PLATFORM = `${process.platform}-${process.arch}`

export const ENGINES = [
  { id: 'office', name: 'Office 文档转换', vendor: 'LibreOffice', features: 'Word、Excel、PPT、ODF 互转，文档导出 PDF', env: 'WORKBENCH_SOFFICE', bin: win ? 'program/soffice.com' : process.platform === 'darwin' ? 'LibreOffice.app/Contents/MacOS/soffice' : 'program/soffice', lookup: 'libreoffice' },
  { id: 'media', name: '音视频处理', vendor: 'FFmpeg', features: '音视频与字幕转换，自媒体解析的最高画质探测与音视频合并', env: 'WORKBENCH_FFMPEG', bin: exe('ffmpeg'), also: [exe('ffprobe')], onPath: true, lookup: 'ffmpeg' },
  { id: 'pandoc', name: '文档结构转换', vendor: 'Pandoc', features: 'Markdown、HTML、EPUB、RST、LaTeX 等互转', env: 'WORKBENCH_PANDOC', bin: exe('pandoc'), onPath: true, lookup: 'pandoc' },
  { id: 'pdf-word', name: 'PDF 转 Word', vendor: 'Python + pdf2docx', features: 'PDF 转 Word、PDF 提取文字、PDF 分页导出图片', env: 'WORKBENCH_PDF_PYTHON', bin: win ? 'python.exe' : 'bin/python3', lookup: 'python' },
  // 语音转写：Python 运行时 + models/ 下的 SeACo-Paraformer、VAD、标点模型；models 目录另由 WORKBENCH_ASR_MODELS 指出
  { id: 'asr', name: '语音转文字', vendor: 'FunASR SeACo-Paraformer（ONNX）', features: '视频、音频转文字稿和字幕，支持热词；仅普通话', env: 'WORKBENCH_ASR_PYTHON', bin: win ? 'python.exe' : 'bin/python3', also: ['models/seaco/model_quant.onnx', 'models/vad/model_quant.onnx', 'models/punc/model_quant.onnx'], dirs: { WORKBENCH_ASR_MODELS: 'models' }, lookup: 'asr' },
]
const byId = Object.fromEntries(ENGINES.map(engine => [engine.id, engine]))
// 在线引擎目录：发布在 GitHub Releases（tag 固定为 engines），每个平台一个目录文件，由 desktop/engine-catalog.js 生成。
// 可用 WORKBENCH_ENGINE_CATALOG 指向别的地址（镜像、内网）。
export const DEFAULT_CATALOG = `https://github.com/asen5269/personal-workbench/releases/download/engines/engines-${PLATFORM}.json`
const ACTIVE = new Set(['downloading', 'verifying', 'installing'])
const failure = (statusCode, message) => Object.assign(new Error(message), { statusCode })
const complete = (engine, dir) => [engine.bin, ...(engine.also || [])].every(file => existsSync(join(dir, file)))

export function createEngineManager({
  userDir = join(dataDirectory, 'engines'),
  bundledDir = process.env.WORKBENCH_BUNDLED_ENGINES || '',
  packDirs = (process.env.WORKBENCH_PACK_DIRS || '').split(delimiter).filter(Boolean),
  sevenZip = process.env.WORKBENCH_7Z || '',
  env = process.env,
  catalogUrl = process.env.WORKBENCH_ENGINE_CATALOG || DEFAULT_CATALOG,
  fetchImpl = (...args) => fetch(...args),
} = {}) {
  const dropDir = join(userDir, '..', 'engine-packs')
  const basePath = env.PATH || ''
  const managed = new Map()
  const sizes = new Map()
  let busy = ''

  function locate(engine) {
    for (const [source, root] of [['imported', userDir], ['bundled', bundledDir]]) {
      if (!root) continue
      const dir = join(root, engine.id)
      if (complete(engine, dir)) return { source, dir }
    }
    return null
  }

  // 把找到的引擎写入环境变量和 PATH，转换模块在每次调用时读取，导入后无需重启
  function apply() {
    const pathDirs = []
    for (const engine of ENGINES) {
      const found = locate(engine)
      if (found) {
        env[engine.env] = join(found.dir, engine.bin)
        for (const [name, sub] of Object.entries(engine.dirs || {})) env[name] = join(found.dir, sub)
        managed.set(engine.id, found)
        if (engine.onPath) pathDirs.push(found.dir)
      } else {
        if (managed.has(engine.id)) { delete env[engine.env]; for (const name of Object.keys(engine.dirs || {})) delete env[name] }
        managed.delete(engine.id)
      }
    }
    env.PATH = [...pathDirs, basePath].filter(Boolean).join(delimiter)
  }

  async function dirSize(dir) {
    if (sizes.has(dir)) return sizes.get(dir)
    let total = 0
    const walk = async path => {
      for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
        const child = join(path, entry.name)
        if (entry.isDirectory()) await walk(child)
        else total += (await stat(child).catch(() => ({ size: 0 }))).size
      }
    }
    await walk(dir)
    sizes.set(dir, total)
    return total
  }

  const manifestOf = dir => { try { return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) } catch { return {} } }

  async function status() {
    return Promise.all(ENGINES.map(async engine => {
      const found = managed.get(engine.id)
      const base = { id: engine.id, name: engine.name, vendor: engine.vendor, features: engine.features }
      if (found) return { ...base, source: found.source, version: manifestOf(found.dir).version || '', size: await dirSize(found.dir), removable: true }
      const system = findEngine(engine.lookup)
      return { ...base, source: system ? 'system' : null, path: system || '', removable: false }
    }))
  }

  async function extract(archive, target, only) {
    const sevenZipCandidates = [sevenZip, ...basePath.split(delimiter).flatMap(dir => [join(dir, exe('7z')), join(dir, exe('7zz'))])]
    const tool = sevenZipCandidates.find(path => path && existsSync(path))
    const options = { windowsHide: true, timeout: 30 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 }
    if (tool) await exec(tool, ['x', archive, '-o' + target, '-y', '-bd', '-bso0', ...(only ? [only] : [])], options)
    // -q：只取单个文件时读到即停，不必解压整个大包（打包时 manifest.json 放在最前）
    else await exec('tar', ['-xf', archive, '-C', target, ...(only ? ['-q', only] : [])], options)
  }

  // 只解出 manifest.json 来识别引擎包
  async function peek(archive) {
    const temp = join(userDir, '.peek-' + randomUUID())
    await mkdir(temp, { recursive: true })
    try {
      await extract(archive, temp, 'manifest.json')
      return JSON.parse(await readFile(join(temp, 'manifest.json'), 'utf8'))
    } finally { await rm(temp, { recursive: true, force: true }) }
  }

  function check(manifest) {
    if (manifest?.format !== 'workbench-engine') throw failure(400, '这不是磨坊工作台的引擎包')
    const engine = byId[manifest.id]
    if (!engine) throw failure(400, `未知的引擎「${manifest.id}」，可能需要更新应用`)
    if (manifest.platform && manifest.platform !== PLATFORM) throw failure(400, `该引擎包适用于 ${manifest.platform}，本机是 ${PLATFORM}`)
    return engine
  }

  async function install(archive) {
    if (busy) throw failure(409, `正在安装「${busy}」，请稍后再试`)
    busy = basename(archive)
    const temp = join(userDir, '.import-' + randomUUID())
    try {
      await mkdir(temp, { recursive: true })
      try { await extract(archive, temp) } catch { throw failure(400, '引擎包解压失败，文件可能损坏或不完整') }
      let manifest
      try { manifest = JSON.parse(await readFile(join(temp, 'manifest.json'), 'utf8')) } catch { throw failure(400, '引擎包缺少 manifest.json') }
      const engine = check(manifest)
      if (!complete(engine, temp)) throw failure(400, `引擎包不完整：缺少 ${engine.bin}`)
      const target = join(userDir, engine.id), old = target + '.old-' + Date.now()
      if (existsSync(target)) await rename(target, old)
      await rename(temp, target)
      await rm(old, { recursive: true, force: true })
      sizes.delete(target)
      apply()
      return { id: engine.id, name: engine.name, version: manifest.version || '' }
    } finally {
      busy = ''
      await rm(temp, { recursive: true, force: true })
    }
  }

  function packFiles() {
    const files = []
    for (const dir of [...new Set([dropDir, ...packDirs])]) {
      let names = []
      try { names = readdirSync(dir) } catch { continue }
      for (const name of names) if (name.toLowerCase().endsWith('.wbpack')) files.push(join(dir, name))
    }
    return files
  }

  async function packs() {
    const installed = Object.fromEntries((await status()).filter(e => e.source === 'imported' || e.source === 'bundled').map(e => [e.id, e.version]))
    return Promise.all(packFiles().map(async file => {
      const item = { file, name: basename(file), size: (await stat(file)).size }
      try {
        const manifest = await peek(file), engine = check(manifest)
        return { ...item, id: engine.id, engine: engine.name, version: manifest.version || '', installed: engine.id in installed, current: installed[engine.id] === (manifest.version || '') }
      } catch (error) { return { ...item, error: error.message } }
    }))
  }

  async function installLocal(file) {
    if (!packFiles().includes(file)) throw failure(404, '没有找到这个引擎包，请刷新后重试')
    return install(file)
  }

  async function remove(id) {
    const engine = byId[id]
    if (!engine) throw failure(404, '未知引擎')
    const found = managed.get(id)
    if (!found) throw failure(404, '该引擎不是由本应用安装的')
    if (busy) throw failure(409, '正在安装引擎，请稍后再试')
    await rm(found.dir, { recursive: true, force: true })
    sizes.delete(found.dir)
    apply()
  }

  // ── 在线下载 ──
  // 只在用户点击时联网；目录里每个引擎带 sha256，下载完成后必须校验通过才安装。
  let job = null
  const secureUrl = text => {
    const url = new URL(text)
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw failure(502, '引擎下载地址必须是 https')
    return url
  }

  async function catalog() {
    let data
    try {
      const response = await fetchImpl(secureUrl(catalogUrl), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20000) })
      if (response.status === 404) throw failure(502, '在线引擎目录尚未发布，请先使用离线引擎包')
      if (!response.ok) throw failure(502, `获取引擎目录失败（HTTP ${response.status}）`)
      data = await response.json()
    } catch (error) {
      if (error.statusCode) throw error
      throw failure(502, '无法连接引擎下载服务，请检查网络后重试，或改用离线引擎包导入')
    }
    if (data?.format !== 'workbench-engine-catalog' || !Array.isArray(data.engines)) throw failure(502, '引擎目录格式不正确')
    if (data.platform && data.platform !== PLATFORM) throw failure(502, `引擎目录适用于 ${data.platform}，本机是 ${PLATFORM}`)
    return data.engines.flatMap(entry => {
      const engine = byId[entry?.id]
      if (!engine || !/^[0-9a-f]{64}$/i.test(entry.sha256 || '') || !(entry.size > 0)) return []
      let url
      try { url = secureUrl(new URL(entry.url || entry.file || '', catalogUrl).href).href } catch { return [] }
      return [{ id: engine.id, name: engine.name, vendor: engine.vendor, version: String(entry.version || ''), size: Number(entry.size), sha256: entry.sha256.toLowerCase(), url }]
    })
  }

  async function online() {
    const entries = await catalog()
    const installed = Object.fromEntries((await status()).filter(e => e.source === 'imported' || e.source === 'bundled').map(e => [e.id, e.version]))
    return entries.map(({ sha256, url, ...entry }) => ({ ...entry, installed: entry.id in installed, current: installed[entry.id] === entry.version }))
  }

  const jobView = () => job && ({ id: job.id, name: job.name, state: job.state, received: job.received, total: job.total, error: job.error, version: job.version })

  async function fetchPack(entry, part) {
    let have = (await stat(part).catch(() => null))?.size || 0
    if (have > entry.size) { await rm(part, { force: true }); have = 0 }
    if (have === entry.size) return
    const headers = have ? { Range: `bytes=${have}-` } : {}
    let stall
    const poke = () => { clearTimeout(stall); stall = setTimeout(() => job.controller.abort(failure(504, '下载长时间没有数据，已中断，可稍后继续')), 45000) }
    try {
      poke()
      const response = await fetchImpl(entry.url, { headers, signal: job.controller.signal })
      if (response.status === 416) { await rm(part, { force: true }); throw failure(502, '续传位置无效，请重新下载') }
      if (!response.ok || !response.body) throw failure(502, `下载失败（HTTP ${response.status}）`)
      const resumed = have > 0 && response.status === 206
      if (!resumed) have = 0
      const out = createWriteStream(part, { flags: resumed ? 'a' : 'w' })
      job.received = have
      try {
        for await (const chunk of response.body) {
          poke()
          job.received += chunk.length
          if (job.received > entry.size) throw failure(502, '下载内容超过目录标注的大小，已中断')
          if (!out.write(chunk)) await new Promise(resolve => out.once('drain', resolve))
        }
      } finally { await new Promise(resolve => out.end(resolve)) }
    } catch (error) {
      if (job.controller.signal.aborted) throw job.controller.signal.reason?.statusCode ? job.controller.signal.reason : failure(499, '已取消下载，已下载的部分会保留，下次继续')
      throw error.statusCode ? error : failure(502, '下载中断，已下载的部分会保留，重试时继续')
    } finally { clearTimeout(stall) }
  }

  async function sha256(path) {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    return hash.digest('hex')
  }

  async function runDownload(entry) {
    const part = join(userDir, `.download-${entry.id}.part`)
    const current = job
    try {
      await mkdir(userDir, { recursive: true })
      await fetchPack(entry, part)
      current.state = 'verifying'
      if (await sha256(part) !== entry.sha256) { await rm(part, { force: true }); throw failure(502, '下载文件校验失败（可能损坏或被篡改），已丢弃，请重试') }
      current.state = 'installing'
      try { await install(part) } finally { await rm(part, { force: true }) }
      current.state = 'done'
    } catch (error) {
      // 下载中断或取消时保留 .part，下次从断点继续
      current.state = error.statusCode === 499 ? 'cancelled' : 'error'
      current.error = error.message
    }
  }

  async function download(id) {
    if (job && ACTIVE.has(job.state)) throw failure(409, `正在下载「${job.name}」，请稍后再试`)
    if (busy) throw failure(409, `正在安装「${busy}」，请稍后再试`)
    const entry = (await catalog()).find(item => item.id === id)
    if (!entry) throw failure(404, '在线目录里没有这个引擎')
    job = { id: entry.id, name: entry.name, version: entry.version, state: 'downloading', received: 0, total: entry.size, error: '', controller: new AbortController() }
    runDownload(entry)
    return jobView()
  }

  function cancelDownload() {
    if (job && job.state === 'downloading') job.controller.abort(failure(499, '已取消下载'))
    return jobView()
  }

  apply()
  return { apply, status, packs, install, online, download, cancelDownload, downloadStatus: jobView, installLocal, remove, dropDir, userDir, get busy() { return busy } }
}

export function registerEngines(app, manager = createEngineManager()) {
  app.register(async routes => {
    const { default: multipart } = await import('@fastify/multipart')
    const { pipeline } = await import('node:stream/promises')
    const { createWriteStream } = await import('node:fs')
    await routes.register(multipart, { limits: { fileSize: 4 * 1024 ** 3, files: 1, fields: 0, parts: 1 } })
    const send = (reply, error) => reply.code(error.statusCode || 500).send({ error: error.message })
    routes.get('/api/engines', async () => {
      await mkdir(manager.dropDir, { recursive: true }).catch(() => {})
      return { engines: await manager.status(), packs: await manager.packs(), dropDirectory: manager.dropDir, platform: PLATFORM }
    })
    routes.post('/api/engines/import-local', async (req, reply) => {
      try { return await manager.installLocal(String(req.body?.file || '')) } catch (error) { return send(reply, error) }
    })
    routes.post('/api/engines/import', async (req, reply) => {
      const part = await req.file().catch(() => null)
      if (!part) return reply.code(400).send({ error: '请选择 .wbpack 引擎包' })
      if (!part.filename.toLowerCase().endsWith('.wbpack')) { part.file.resume(); return reply.code(400).send({ error: '请选择 .wbpack 引擎包' }) }
      await mkdir(manager.userDir, { recursive: true })
      const temp = join(manager.userDir, '.upload-' + randomUUID() + '.wbpack')
      try {
        await pipeline(part.file, createWriteStream(temp))
        if (part.file.truncated) return reply.code(413).send({ error: '引擎包超过 4GB 上限' })
        return await manager.install(temp)
      } catch (error) { return send(reply, error) }
      finally { await rm(temp, { force: true }) }
    })
    routes.get('/api/engines/online', async (req, reply) => {
      try { return { engines: await manager.online() } } catch (error) { return send(reply, error) }
    })
    routes.post('/api/engines/download', async (req, reply) => {
      try { return await manager.download(String(req.body?.id || '')) } catch (error) { return send(reply, error) }
    })
    routes.get('/api/engines/download', async () => ({ job: manager.downloadStatus() }))
    routes.post('/api/engines/download/cancel', async () => ({ job: manager.cancelDownload() }))
    routes.delete('/api/engines/:id', async (req, reply) => {
      try { await manager.remove(req.params.id); return { ok: true } } catch (error) { return send(reply, error) }
    })
  })
  return manager
}
