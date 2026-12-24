// Google Flow MCP 媒体桥接层（建立在通用 McpManager 之上）：
// - 将工作台内部 mcp://<serverId> 模型的图片/视频请求自动映射为 flow_generate + flow_wait
// - 复用本地 flow-mcp 的账号登录态、并行批次与下载能力，最终直接落盘到工作台的 gen_images / gen_videos
// - 提供状态查询、停止全部任务、重启 Flow 会话等快捷管理接口
import { mkdirSync } from 'node:fs'
import { copyFile, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { dataDirectory } from './app-paths.js'
import { httpError } from './http-error.js'
import { parseVideoSize } from '../../src/state/canvas.js'

const FLOW_IMAGE_RATIOS = [
  ['16:9', 16 / 9], ['9:16', 9 / 16], ['1:1', 1], ['4:5', 4 / 5], ['3:4', 3 / 4],
  ['2:3', 2 / 3], ['4:3', 4 / 3], ['3:2', 3 / 2], ['5:4', 5 / 4], ['21:9', 21 / 9],
  ['4:1', 4], ['8:1', 8], ['1:4', 1 / 4], ['1:8', 1 / 8],
]

export function parseMcpServerId(baseUrl) {
  const text = String(baseUrl || '').trim()
  if (!/^mcp:\/\//i.test(text)) return ''
  try {
    const parsed = new URL(text)
    return parsed.hostname || parsed.pathname.replace(/^\/+/, '').split('/')[0] || ''
  } catch {
    return ''
  }
}

export function mapImageAspect(size) {
  const m = String(size || '').match(/^(\d{3,4})x(\d{3,4})$/)
  if (!m) return '16:9'
  const w = Number(m[1]), h = Number(m[2])
  if (!w || !h) return '16:9'
  const target = w / h
  let best = '1:1', diff = Infinity
  for (const [label, ratio] of FLOW_IMAGE_RATIOS) {
    const d = Math.abs(Math.log(target / ratio))
    if (d < diff) { diff = d; best = label }
  }
  return best
}

export function mapVideoAspect(size) {
  const m = String(size || '').match(/^(\d{3,4})x(\d{3,4})$/)
  if (!m) return '16:9'
  return Number(m[1]) >= Number(m[2]) ? '16:9' : '9:16'
}

export function mapVideoDuration(seconds, model) {
  const raw = Math.round(Number(seconds) || 10)
  const lower = String(model || '').toLowerCase()
  if (lower.includes('veo')) return 8
  if (lower.includes('1.1')) {
    const allowed = [4, 6, 8, 10]
    return allowed.reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a), 8)
  }
  return Math.max(3, Math.min(15, raw))
}

export function buildFlowImageScene(config, params, refPaths = []) {
  const model = config.model || 'Nano Banana 3'
  const isV21 = /2\.1/.test(model)
  const scene = {
    type: 'image',
    prompt: params.prompt,
    model,
    aspect_ratio: mapImageAspect(params.size),
    quantity: Math.max(1, Math.min(10, Number(params.n) || 1)),
    max_credits: 0,
  }
  if (isV21) {
    scene.download_quality = 'upscaled'
  } else {
    scene.resolution = '2K'
    scene.download_quality = 'original'
  }
  if (refPaths.length) scene.reference_images = refPaths.slice(0, 3)
  return scene
}

export function buildFlowVideoScene(config, params, refPath = '') {
  const model = config.model || 'Omni 1.2 Flash'
  const lower = model.toLowerCase()
  const isVeo = lower.includes('veo')
  const { resolution } = parseVideoSize(params.size, model)
  const scene = {
    type: 'video',
    prompt: params.prompt,
    model,
    aspect_ratio: mapVideoAspect(params.size),
    duration: mapVideoDuration(params.seconds, model),
    quantity: 1,
    download_quality: resolution === '4k' && isVeo ? '4k' : resolution === '1080p' ? '1080p' : '720p',
    max_credits: 35,
  }
  if (!isVeo) {
    // Omni 系列支持 360p / 720p 渲染（选 1080p 时以 720p 渲染 + 1080p 高清放大下载）
    scene.resolution = resolution === '360p' ? '360p' : '720p'
  }
  if (refPath) scene.first_frame = refPath
  return scene
}

function unwrapMcpPayload(res, label) {
  if (res?.isError) {
    throw httpError(502, `${label}失败：${res.text || 'MCP 返回错误'}`)
  }
  if (res?.parsed && typeof res.parsed === 'object') return res.parsed
  throw httpError(502, `${label}返回了无法解析的内容：${String(res?.text || '').slice(0, 200)}`)
}

export function registerMcpFlow(app, mcp, { tempDir = join(dataDirectory, 'tmp', 'mcp-flow') } = {}) {
  mkdirSync(tempDir, { recursive: true })
  // 临时参考图清理映射：flowJobId -> tempPath
  const videoTempRefs = new Map()

  async function writeTempRef(ref) {
    const path = join(tempDir, `ref-${randomUUID()}.${ref.ext || 'png'}`)
    await writeFile(path, ref.buffer)
    return path
  }
  async function cleanupFiles(paths) {
    for (const p of paths) if (p) await unlink(p).catch(() => {})
  }

  async function ensureProjectOpen(serverId, signal) {
    try {
      const res = await mcp.callTool(serverId, 'flow_status', { detailed: false }, { timeoutMs: 25000, signal })
      const data = res?.parsed
      const flow = data?.flow
      if (flow && (flow.signedIn ?? flow.signed_in) && !(flow.inProject ?? flow.in_project)) {
        await mcp.callTool(serverId, 'flow_new_project', {}, { timeoutMs: 45000, signal })
      }
    } catch {
      // 状态预检失败不阻断后续主流程，交给 flow_generate 返回具体错误
    }
  }

  function extractRecoverableTitles(jobs) {
    const titles = []
    for (const j of jobs || []) {
      const err = String(j?.error || '')
      const prog = String(j?.progress || '')
      const isDownloadFailure =
        /flow_download|no longer in the grid|could not be found again|tile menu|no file arrived|download/i.test(err)
        || /download/i.test(prog)
      if (!isDownloadFailure) continue
      const renamed = String(j?.note || '').match(/renamed in Flow to\s+([^\s·]+)/i)?.[1]
      const quoted = err.match(/(?:grid\s*\(|looked for\s*)"([^"]+)"/i)?.[1] || err.match(/"([^"]+)"/)?.[1]
      const title = (renamed || quoted || String(j?.prompt || '')).trim()
      if (title && !titles.includes(title)) titles.push(title)
    }
    return titles
  }

  async function tryDownloadOnce(serverId, titles, quality, signal) {
    const res = await mcp.callTool(serverId, 'flow_download', {
      project: 'Workbench',
      assets: titles,
      quality,
    }, { timeoutMs: 90000, signal })
    const data = unwrapMcpPayload(res, 'Flow 补拉下载')
    if (Array.isArray(data.files) && data.files.length) return data.files
    if (data.still_working && data.task_id) {
      for (let i = 0; i < 6; i++) {
        if (signal?.aborted) throw httpError(499, '已取消')
        const waitRes = await mcp.callTool(serverId, 'flow_wait', {
          job_ids: [data.task_id],
          timeout_seconds: 30,
        }, { timeoutMs: 60000, signal })
        const waitData = unwrapMcpPayload(waitRes, 'Flow 补拉等待')
        const recovered = (waitData.jobs || []).flatMap(j => (Array.isArray(j.files) ? j.files : []))
        if (recovered.length) return recovered
        if (Array.isArray(waitData.files) && waitData.files.length) return waitData.files
        if (waitData.finished) break
      }
    }
    return []
  }

  async function recoverViaFlowDownload(serverId, titles, quality = 'original', signal) {
    if (!titles.length) return []
    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal?.aborted) throw httpError(499, '已取消')
      if (attempt === 0) {
        await new Promise(r => setTimeout(r, 2500))
      } else {
        // 首次补拉仍弹不出菜单时，软重启清遮罩与 CDP 会话再 0 积分拉一次
        await mcp.callTool(serverId, 'flow_restart', { mode: 'soft' }, { timeoutMs: 45000, signal }).catch(() => {})
        await new Promise(r => setTimeout(r, 2000))
      }
      try {
        const files = await tryDownloadOnce(serverId, titles, quality, signal)
        if (files.length) return files
      } catch {
        // 进入下一次软重启补拉
      }
    }
    return []
  }

  /** 图片生成：走 flow_generate(type=image) + 循环 flow_wait，最终返回 [{ buffer }] 供 image-studio 直接落盘 */
  async function generateImages(serverId, config, params, signal) {
    const tempPaths = []
    let jobIds = []
    try {
      await ensureProjectOpen(serverId, signal)
      for (const ref of (params.references || []).slice(0, 3)) {
        tempPaths.push(await writeTempRef(ref))
      }
      const scene = buildFlowImageScene(config, params, tempPaths)
      const genRes = await mcp.callTool(serverId, 'flow_generate', {
        project: 'Workbench',
        scenes: [scene],
      }, { timeoutMs: 60000, signal })
      const genData = unwrapMcpPayload(genRes, 'Flow 生图提交')
      const jobs = Array.isArray(genData.jobs) ? genData.jobs : []
      jobIds = jobs.map(j => j.id).filter(Boolean)
      if (!jobIds.length) throw httpError(502, 'Flow 没有返回生图任务编号，请先在设置里检查 Flow 登录与项目状态')

      const files = []
      const deadline = Date.now() + 8 * 60 * 1000
      for (;;) {
        if (signal?.aborted) throw httpError(499, '已取消')
        if (Date.now() > deadline) throw httpError(502, 'Flow 生图等待超时，请稍后重试')
        const waitRes = await mcp.callTool(serverId, 'flow_wait', {
          job_ids: jobIds,
          timeout_seconds: 35,
        }, { timeoutMs: 60000, signal })
        const waitData = unwrapMcpPayload(waitRes, 'Flow 生图查询')
        const waitJobs = Array.isArray(waitData.jobs) ? waitData.jobs : []
        if (waitData.finished) {
          for (const j of waitJobs) {
            if (Array.isArray(j.files)) files.push(...j.files)
          }
          if (!files.length) {
            // 若 Flow 已出图仅下载丢卡片，自动 0 积分调用 flow_download 补拉一次
            const titles = extractRecoverableTitles(waitJobs)
            if (titles.length) {
              try {
                const recovered = await recoverViaFlowDownload(serverId, titles, scene.download_quality || 'original', signal)
                files.push(...recovered)
              } catch {}
            }
          }
          if (!files.length) {
            const reason = waitJobs.map(j => j.error || j.note).filter(Boolean).join('；')
            throw httpError(502, reason ? `Flow 生图失败：${reason}` : 'Flow 没有产出图片文件')
          }
          break
        }
      }

      const buffers = []
      for (const filePath of files) {
        try { buffers.push({ buffer: await readFile(filePath) }) } catch {}
      }
      if (!buffers.length) throw httpError(502, '未能读取 Flow 下载的图片文件')
      return buffers
    } catch (error) {
      if (signal?.aborted && jobIds.length) {
        for (const jobId of jobIds) mcp.callTool(serverId, 'flow_cancel', { job_id: jobId, force: true }).catch(() => {})
      }
      throw error
    } finally {
      await cleanupFiles(tempPaths)
    }
  }

  /** 视频创建：走 flow_generate(type=video)，返回 { remoteId, status, progress, size, seconds } */
  async function createVideo(serverId, config, params) {
    let tempPath = ''
    try {
      await ensureProjectOpen(serverId)
      if (params.reference) tempPath = await writeTempRef(params.reference)
      const scene = buildFlowVideoScene(config, params, tempPath)
      const genRes = await mcp.callTool(serverId, 'flow_generate', {
        project: 'Workbench',
        scenes: [scene],
      }, { timeoutMs: 60000 })
      const genData = unwrapMcpPayload(genRes, 'Flow 视频提交')
      const job = Array.isArray(genData.jobs) ? genData.jobs[0] : null
      if (!job?.id) throw httpError(502, 'Flow 没有返回视频任务编号，请先在设置里检查 Flow 登录与项目状态')
      if (tempPath) videoTempRefs.set(job.id, tempPath)
      const status = job.status === 'done' ? 'in_progress' : job.status === 'running' ? 'in_progress' : job.status === 'failed' ? 'failed' : 'queued'
      return {
        remoteId: `mcp:${serverId}:${job.id}`,
        status,
        progress: 0,
        size: params.size || (scene.aspect_ratio === '9:16' ? '720x1280' : '1280x720'),
        seconds: String(scene.duration),
      }
    } catch (error) {
      if (tempPath) await cleanupFiles([tempPath])
      throw error
    }
  }

  /** 视频进度同步与文件接管：轮询 flow_wait(5s)，完成后把 Flow 下载的 MP4 复制进工作台 videos 目录 */
  async function syncVideo(row, directory) {
    const match = String(row.remote_id || '').match(/^mcp:([^:]+):(.+)$/)
    if (!match) throw httpError(400, '无效的 MCP 视频任务编号')
    const [, serverId, flowJobId] = match
    const waitRes = await mcp.callTool(serverId, 'flow_wait', {
      job_ids: [flowJobId],
      timeout_seconds: 5,
    }, { timeoutMs: 25000 })
    const waitData = unwrapMcpPayload(waitRes, 'Flow 视频进度查询')
    const job = (Array.isArray(waitData.jobs) ? waitData.jobs : []).find(j => j.id === flowJobId) || waitData.jobs?.[0]
    if (!job) {
      await cleanupFiles([videoTempRefs.get(flowJobId)])
      videoTempRefs.delete(flowJobId)
      return { status: 'failed', progress: 0, error: 'Flow 队列中已找不到该任务（可能服务重启过），请重新生成' }
    }
    if (job.status === 'failed' || job.status === 'cancelled') {
      await cleanupFiles([videoTempRefs.get(flowJobId)])
      videoTempRefs.delete(flowJobId)
      // 若视频已在 Flow 生成完毕仅下载丢卡片，自动 0 积分补拉
      const titles = job.status === 'failed' ? extractRecoverableTitles([job]) : []
      if (titles.length) {
        try {
          const recovered = await recoverViaFlowDownload(serverId, titles, '720p')
          const srcFile = recovered.find(f => /\.mp4$/i.test(f)) || recovered[0]
          if (srcFile) {
            const destName = `${row.id}.mp4`
            const destPath = join(directory, destName)
            await copyFile(srcFile, destPath)
            const info = await stat(destPath)
            return { status: 'completed', progress: 100, file: destName, thumb: null, bytes: info.size, error: null }
          }
        } catch {}
      }
      return { status: 'failed', progress: 0, error: String(job.error || job.note || 'Flow 视频生成失败').slice(0, 500) }
    }
    if (job.status === 'done') {
      await cleanupFiles([videoTempRefs.get(flowJobId)])
      videoTempRefs.delete(flowJobId)
      const srcFile = Array.isArray(job.files) ? job.files.find(f => /\.mp4$/i.test(f)) || job.files[0] : ''
      if (!srcFile) return { status: 'failed', progress: 0, error: 'Flow 任务已完成但没有输出视频文件' }
      const destName = `${row.id}.mp4`
      const destPath = join(directory, destName)
      await copyFile(srcFile, destPath)
      const info = await stat(destPath)
      return { status: 'completed', progress: 100, file: destName, thumb: null, bytes: info.size, error: null }
    }
    const pct = typeof job.progress === 'string' ? Number(job.progress.match(/(\d+)/)?.[1] || 0) : Number(job.progress || 0)
    return {
      status: job.status === 'running' ? 'in_progress' : 'queued',
      progress: Math.max(0, Math.min(99, Math.round(Number.isFinite(pct) ? pct : 0))),
    }
  }

  // ───── Flow 快捷状态与控制接口（供设置页展示登录状态、积分、停止、重启） ─────
  app.get('/api/mcp/flow/:id/status', async (req, reply) => {
    try {
      const detailed = req.query?.detailed !== '0'
      const res = await mcp.callTool(req.params.id, 'flow_status', { detailed }, { timeoutMs: 45000 })
      return unwrapMcpPayload(res, 'Flow 状态查询')
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: error.message })
    }
  })

  app.post('/api/mcp/flow/:id/stop', async (req, reply) => {
    try {
      const res = await mcp.callTool(req.params.id, 'flow_stop', { clear_finished: Boolean(req.body?.clearFinished) }, { timeoutMs: 30000 })
      return unwrapMcpPayload(res, '停止 Flow 任务')
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: error.message })
    }
  })

  app.post('/api/mcp/flow/:id/restart', async (req, reply) => {
    try {
      const mode = req.body?.mode === 'browser' ? 'browser' : 'soft'
      const res = await mcp.callTool(req.params.id, 'flow_restart', { mode }, { timeoutMs: 60000 })
      return unwrapMcpPayload(res, '重启 Flow')
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: error.message })
    }
  })

  app.post('/api/mcp/flow/:id/new-project', async (req, reply) => {
    try {
      const res = await mcp.callTool(req.params.id, 'flow_new_project', {}, { timeoutMs: 45000 })
      return unwrapMcpPayload(res, '新建 Flow 项目')
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: error.message })
    }
  })

  return { parseMcpServerId, generateImages, createVideo, syncVideo }
}
