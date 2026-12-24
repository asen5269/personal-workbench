// 独立「Agent 创作」页面前端状态、SSE 流式消费与真实生图/生视频内联执行层
import {
  api, post, saveCanvas, newId, imageUrl, resultToDataUrl,
  composeVideoSize, clampVideoSeconds, NODE_TYPES,
} from './canvas.js'
import { parseSseEventBlock } from './canvas-agent.js'
import { listEnabledModels } from './model-config.js'
import { readStudioConfig, studioConfigured } from './studio-config.js'
import { imageSize } from '../utils/image-size.js'

const put = body => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const patch = body => ({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

const SETTINGS_KEY = 'workbench-agent-studio-settings-v1'
const CUSTOM_SKILLS_KEY = 'workbench-agent-studio-custom-skills-v1'
const VIDEO_ACTIVE = new Set(['queued', 'in_progress', 'downloading'])
const VIDEO_STATUS = { queued: '排队中…', in_progress: '视频生成中…', downloading: '保存到本机…' }

export const STUDIO_RATIO_OPTIONS = ['auto', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16', '4:5', '5:4', '9:21']

export const DEFAULT_STUDIO_SETTINGS = {
  imageModelId: '',
  videoModelId: '',
  ratio: 'auto',
  tier: 'auto', // 'auto' | '1k' | '2k' | '4k'
  imageCount: 1,
  videoRatio: 'auto',
  videoQuality: 'auto', // 'auto' | '720p' | '1080p'
  videoSize: '1280x720',
  videoSeconds: '8',
  videoCount: 1,
  videoRefMode: 'all', // 'all' | 'first'
  styleMemory: '',
}

/** 将视频比例（智能 / 21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16 等）+ 清晰度（智能 / 360p / 480p / 720p / 1080p / 4k）按模型规格映射为精确像素分辨率 */
export function resolveVideoSizeFromRatioAndQuality(ratio = 'auto', quality = 'auto', model = '') {
  return composeVideoSize(ratio, quality, model)
}

export const BUILTIN_STUDIO_SKILLS = [
  {
    id: 'time-freeze',
    title: '时间静止镜头创作',
    desc: '输出单段 4~30 秒“时间静止”视频：场景与人物全部定格，镜头穿梭推进',
    official: false,
    prompt: '请帮我创作一段 4~15 秒的「时间静止（子弹时间）」镜头视频：主体与飞溅物/环境全部定格在空中，摄影机流畅环绕穿梭，先和我敲定核心主体与画幅，再准备视频生成任务。',
  },
  {
    id: 'video-reverse',
    title: '视频反解',
    desc: '拆解参考图/参考视频的镜头语言、光影色调与节奏，一键生成同款提示词',
    official: true,
    prompt: '请帮我反解分析当前附带参考素材的镜头语言、构图机位、光影色调与运动节奏，提炼可直接复用的高质量同款提示词，并给出 3 种可微调方向供我选择。',
  },
  {
    id: 'storyboard',
    title: '创作分镜',
    desc: '面向 Seedance 等视频模型的专业级虚拟导演与分镜提示词工程',
    official: true,
    prompt: '请作为专业虚拟导演，帮我按镜头景别、运镜轨迹、主体动作与光影氛围拆解一套面向 Seedance 视频模型的可执行分镜提示词，先用选择框和我确认风格与画幅。',
  },
  {
    id: 'marketing-video',
    title: '一站式营销视频创作',
    desc: '提供商品信息、品牌需求或一份广告 Brief，快速制定分镜并出片',
    official: true,
    prompt: '我想制作一条高转化的一站式商品/品牌营销短视频，请先询问我的核心卖点、目标受众与画面调性，再规划关键镜头图片与动态视频方案。',
  },
  {
    id: 'narrative-short',
    title: '剧情短片',
    desc: '从故事梗概到角色一致性锁定、关键帧出图与动态成片',
    official: true,
    prompt: '请帮我策划一部电影感剧情短片：先和我确认题材风格与主角设定，锁定角色视觉特征后，依次规划首帧剧照与连续动态镜头。',
  },
  {
    id: 'char-series',
    title: '角色一致性组图',
    desc: '锁定主体外貌与服装，一次出多张不同场景或动作图',
    official: true,
    prompt: '请以当前附带的主体参考为核心锚点，保持人物外貌与服装严格一致，帮我规划 3 张不同场景/机位的系列组图方案。',
  },
  {
    id: 'multi-ratio',
    title: '多比例海报延展',
    desc: '同风格一次生成 16:9 横版、9:16 竖版与 3:4 封面',
    official: true,
    prompt: '请帮我设计一套「多比例延展」方案，保持画风与核心构图一致，分别生成 16:9 横版、9:16 竖版和 3:4 封面三张图。',
  },
  {
    id: 'ab-models',
    title: '多模型 AB 对比',
    desc: '同一提示词并行跑 2~3 个不同生图模型直接看效果',
    official: true,
    prompt: '请用同一套提示词，并行安排 2 个不同的图片生成模型同时出图做 AB 效果对比。',
  },
]

export function loadCustomSkills() {
  try {
    const list = JSON.parse(localStorage.getItem(CUSTOM_SKILLS_KEY) || '[]')
    if (!Array.isArray(list)) return []
    return list
      .filter(x => x && typeof x === 'object' && x.title && x.prompt)
      .map(x => ({
        id: String(x.id || `custom_${Date.now()}`),
        title: String(x.title).slice(0, 40),
        desc: String(x.desc || '').slice(0, 120),
        prompt: String(x.prompt).slice(0, 2000),
        custom: true,
      }))
  } catch {
    return []
  }
}

export function saveCustomSkills(list) {
  try {
    localStorage.setItem(CUSTOM_SKILLS_KEY, JSON.stringify(Array.isArray(list) ? list : []))
  } catch {}
}

export function loadStudioSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')
    return { ...DEFAULT_STUDIO_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) }
  } catch {
    return { ...DEFAULT_STUDIO_SETTINGS }
  }
}

export function saveStudioSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_STUDIO_SETTINGS, ...(settings || {}) }))
  } catch {}
}

// ───── REST 接口封装 ─────

export const listStudioSessions = () => api('/api/agent-studio/sessions').then(r => r.items || [])
export const createStudioSession = (payload = {}) => api('/api/agent-studio/sessions', post(payload)).then(r => r.session)
export const updateStudioSession = (id, payload = {}) => api(`/api/agent-studio/sessions/${encodeURIComponent(id)}`, put(payload)).then(r => r.session)
export const deleteStudioSession = id => api(`/api/agent-studio/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const listStudioMessages = id => api(`/api/agent-studio/sessions/${encodeURIComponent(id)}/messages`)
export const saveStudioTasks = (msgId, tasks) => api(`/api/agent-studio/messages/${encodeURIComponent(msgId)}/tasks`, patch({ tasks }))
export const saveStudioChoiceState = (msgId, state) => api(`/api/agent-studio/messages/${encodeURIComponent(msgId)}/choice-state`, patch(state))
export const compactStudioSession = (id, payload) => api(`/api/agent-studio/sessions/${encodeURIComponent(id)}/compact`, post(payload))
export const saveStudioSummary = (id, payload) => api(`/api/agent-studio/sessions/${encodeURIComponent(id)}/summary`, put(payload))
export const createDirectTurn = (sessionId, payload) => api(`/api/agent-studio/sessions/${encodeURIComponent(sessionId || 'new')}/direct-turn`, post(payload))

// ───── SSE 流式对话消费 ─────

export async function streamStudioChat(body, {
  signal,
  onMeta,
  onThinking,
  onDelta,
  onStatus,
  onNotice,
  onChoices,
  onTasks,
  onDone,
  onError,
  fetchImpl = fetch,
} = {}) {
  const response = await fetchImpl('/api/agent-studio/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  if (!response.ok) {
    const errData = await response.json().catch(() => ({}))
    throw Object.assign(Error(errData.error || `请求失败（${response.status}）`), { status: response.status })
  }
  if (!response.body) throw Error('浏览器不支持流式读取响应')

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const dispatch = block => {
    const parsed = parseSseEventBlock(block)
    if (!parsed) return
    const { event, data } = parsed
    if (event === 'meta') onMeta?.(data)
    else if (event === 'thinking') onThinking?.(typeof data?.text === 'string' ? data.text : '')
    else if (event === 'delta') onDelta?.(typeof data?.text === 'string' ? data.text : '')
    else if (event === 'status') onStatus?.(data)
    else if (event === 'notice') onNotice?.(data)
    else if (event === 'choices') onChoices?.(data)
    else if (event === 'tasks') onTasks?.(data)
    else if (event === 'done') onDone?.(data)
    else if (event === 'error') onError?.(new Error(data?.error || '对话流中断'))
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      let idx
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 2)
        if (block.trim()) dispatch(block)
      }
    }
    buffer += decoder.decode().replace(/\r\n/g, '\n')
    if (buffer.trim()) dispatch(buffer)
  } finally {
    reader.releaseLock?.()
  }
}

// ───── 对话流内联真实生图 / 生视频执行引擎 ─────

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(Error('已取消')); return }
  const timer = setTimeout(() => { cleanup(); resolve() }, ms)
  const onAbort = () => { clearTimeout(timer); cleanup(); reject(Error('已取消')) }
  const cleanup = () => signal?.removeEventListener('abort', onAbort)
  signal?.addEventListener('abort', onAbort, { once: true })
})

function resolveStudioModelConfig(kind, modelId) {
  if (modelId) {
    const found = listEnabledModels(kind).find(m => m.id === modelId)
    if (found?.effective && studioConfigured(found.effective)) return found.effective
  }
  const fallback = readStudioConfig(kind)
  return studioConfigured(fallback) ? fallback : null
}

/** 直接执行单条内联图片生成任务（复用 /api/images/generate + 轮询 /api/images/jobs/:id） */
export async function executeStudioImageTask(task, { signal, onProgress } = {}) {
  const config = resolveStudioModelConfig('image', task.modelId)
  if (!config) {
    throw Object.assign(Error('请先在“设置 → 模型配置”中启用一个图片生成模型'), { needConfig: 'image' })
  }
  onProgress?.({ status: 'running', progress: 6, statusText: '准备参考图与参数…' })
  const references = []
  for (const ref of (Array.isArray(task.references) ? task.references : []).slice(0, 5)) {
    const dataUrl = await resultToDataUrl(ref)
    if (dataUrl) references.push(dataUrl)
  }
  const size = imageSize(task.ratio || '16:9', task.tier || '2k')
  const n = Math.max(1, Math.min(4, Math.round(Number(task.n) || 1)))
  let jobId = ''
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      onProgress?.({ status: 'running', progress: 15, statusText: '提交图片生成任务…' })
      const res = await api('/api/images/generate', post({
        config,
        prompt: task.prompt,
        n,
        size,
        ...(references.length ? { references } : {}),
      }))
      jobId = res.id
      break
    } catch (error) {
      if (error?.status === 429 && attempt < 29) {
        onProgress?.({ status: 'running', progress: 10, statusText: '排队等待空闲生成槽位…' })
        await sleep(2000, signal)
        continue
      }
      throw error
    }
  }
  onProgress?.({ status: 'running', progress: 28, statusText: '图片生成中…', jobId })
  let step = 0
  let netErrors = 0
  try {
    for (;;) {
      await sleep(1800, signal)
      let job
      try {
        job = await api(`/api/images/jobs/${encodeURIComponent(jobId)}`)
        netErrors = 0
      } catch (error) {
        if (error?.message === '已取消' || signal?.aborted) throw error
        if (++netErrors >= 5) throw error
        continue
      }
      if (job.status === 'done') {
        const items = (job.items || []).map((item, idx) => ({
          source: 'ai',
          ref: item.id,
          name: (task.title || '生成图') + (job.items.length > 1 ? ` #${idx + 1}` : ''),
        }))
        if (!items.length) throw Error('生成完成但未返回图片')
        return { jobId, results: items }
      }
      if (job.status === 'failed') throw Error(job.error || '图片生成失败')
      step++
      const pct = Math.min(92, 30 + step * 5)
      onProgress?.({ status: 'running', progress: pct, statusText: '图片生成中…', jobId })
    }
  } catch (error) {
    if (signal?.aborted && jobId) {
      api(`/api/images/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' }).catch(() => {})
    }
    throw error
  }
}

/** 直接执行单条内联视频生成任务（复用 /api/videos/generate + 轮询 /api/videos/:id/sync） */
export async function executeStudioVideoTask(task, { signal, onProgress, pollMs = 4500 } = {}) {
  const config = resolveStudioModelConfig('video', task.modelId)
  if (!config) {
    throw Object.assign(Error('请先在“设置 → 模型配置”中启用一个视频生成模型'), { needConfig: 'video' })
  }
  onProgress?.({ status: 'running', progress: 5, statusText: '准备首帧与视频参数…' })
  const reference = task.reference ? await resultToDataUrl(task.reference) : undefined
  const seconds = clampVideoSeconds(task.seconds, config.model, 8)
  const count = Math.max(1, Math.min(2, Math.round(Number(task.n) || 1)))

  onProgress?.({ status: 'running', progress: 12, statusText: '提交视频生成任务…' })
  const createdIds = []
  for (let i = 0; i < count; i++) {
    const rec = await api('/api/videos/generate', post({
      config,
      prompt: task.prompt,
      size: task.size || '1280x720',
      seconds,
      ...(reference ? { reference } : {}),
    }))
    if (rec?.id) createdIds.push(rec.id)
  }
  if (!createdIds.length) throw Error('视频任务创建失败')
  onProgress?.({ status: 'running', progress: 18, statusText: '排队中…', videoIds: createdIds })

  const stateMap = new Map(createdIds.map(id => [id, { status: 'queued', progress: 0 }]))
  const report = () => {
    const list = [...stateMap.values()]
    const done = list.filter(s => s.status === 'completed').length
    const avg = Math.round(list.reduce((sum, s) => sum + (s.status === 'completed' ? 100 : (s.progress || 15)), 0) / list.length)
    const statusText = list.length === 1
      ? (VIDEO_STATUS[list[0].status] || '视频生成中…')
      : `生成中 ${done}/${list.length}`
    onProgress?.({ status: 'running', progress: Math.max(15, Math.min(98, avg)), statusText, videoIds: createdIds })
  }

  await Promise.all(createdIds.map(async vid => {
    let netErrors = 0
    for (;;) {
      try {
        await sleep(pollMs, signal)
      } catch {
        throw Error('已停止等待（视频仍在服务商生成，可在「视频生成」页查看）')
      }
      let cur
      try {
        cur = await api(`/api/videos/${encodeURIComponent(vid)}/sync`, post({ config }))
        netErrors = 0
      } catch (error) {
        if (error?.message === '已取消' || signal?.aborted) {
          throw Error('已停止等待（视频仍在服务商生成，可在「视频生成」页查看）')
        }
        // 服务商明确返回带 item.status=failed 的错误对象时立即终止，不再重试
        if (error?.item?.status === 'failed') {
          throw Error(error.item.error || error.message || '视频生成失败')
        }
        if (++netErrors >= 5) throw error
        continue
      }
      if (cur.status === 'failed') throw Error(cur.error || '视频生成失败')
      stateMap.set(vid, { status: cur.status, progress: cur.progress || 0 })
      if (cur.status === 'completed') {
        report()
        return
      }
      if (!VIDEO_ACTIVE.has(cur.status)) {
        throw Error(cur.error || `视频任务异常终止（${cur.status || 'unknown'}）`)
      }
      report()
    }
  }))

  return { videoIds: createdIds }
}

/** 一键把对话流中生成的图片 / 视频发送到一张新无限画布中继续编排 */
export async function exportTaskToNewCanvas(task) {
  const canvasId = newId().replace(/-/g, '').slice(0, 16)
  const nodes = []
  const edges = []
  const promptNodeId = newId()
  nodes.push({
    id: promptNodeId,
    type: 'text',
    position: { x: 80, y: 120 },
    width: NODE_TYPES.text.width,
    height: NODE_TYPES.text.height,
    data: { label: `${task.title || 'Agent 提示词'}`, text: task.prompt || '', color: 'blue' },
  })
  const mediaNodeId = newId()
  if (task.kind === 'video') {
    const vids = Array.isArray(task.videoIds) ? task.videoIds : []
    nodes.push({
      id: mediaNodeId,
      type: 'video',
      position: { x: 460, y: 100 },
      width: NODE_TYPES.video.width,
      data: {
        ...NODE_TYPES.video.data(),
        label: task.title || 'Agent 生成视频',
        prompt: task.prompt || '',
        size: task.size || '1280x720',
        seconds: String(task.seconds || '8'),
        modelId: task.modelId || '',
        videoId: vids[0] || '',
        results: vids,
        active: task.active || 0,
      },
    })
  } else {
    const results = Array.isArray(task.results) ? task.results : []
    nodes.push({
      id: mediaNodeId,
      type: 'image',
      position: { x: 460, y: 100 },
      width: NODE_TYPES.image.width,
      data: {
        ...NODE_TYPES.image.data(),
        label: task.title || 'Agent 生成图片',
        prompt: task.prompt || '',
        ratio: task.ratio || '16:9',
        tier: task.tier || '2k',
        n: task.n || 1,
        modelId: task.modelId || '',
        results,
        active: task.active || 0,
      },
    })
  }
  edges.push({ id: newId(), source: promptNodeId, target: mediaNodeId, label: '' })
  await saveCanvas(canvasId, {
    title: (task.title || '来自 Agent 创作').slice(0, 40),
    nodes,
    edges,
    viewport: { x: 0, y: 0, zoom: 1 },
  })
  return canvasId
}

/** 一键将生成的图片存入 AI 资产库 */
export async function saveResultToAiAssets(result, name = 'Agent 作品') {
  const dataUrl = await resultToDataUrl(result)
  if (!dataUrl) throw Error('无法读取该图片文件')
  return api('/api/ai-assets', post({
    name: String(name || 'Agent 作品').slice(0, 60),
    category: 'other',
    tags: 'Agent创作',
    dataUrl,
  }))
}

export { imageUrl }
