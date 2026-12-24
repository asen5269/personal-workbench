// 画布的接口封装与卡片数据转换。后端校验规则在 server/lib/canvas.js。
export async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(Error(data.error || '操作失败'), { status: response.status, item: data.item })
  return data
}
export const post = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const put = body => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export const listCanvases = () => api('/api/canvases').then(r => r.items)
export const loadCanvas = id => api('/api/canvases/' + encodeURIComponent(id))
export const saveCanvas = (id, canvas) => api('/api/canvases/' + encodeURIComponent(id), put(canvas))
export const deleteCanvas = id => api('/api/canvases/' + encodeURIComponent(id), { method: 'DELETE' })
export const uploadAsset = dataUrl => api('/api/canvases/assets', post({ dataUrl }))
export const upscaleCanvasAsset = (dataUrl, scale = 2) => api('/api/canvases/assets/upscale', post({ dataUrl, scale }))
export const chromaCutoutCanvasAsset = (dataUrl, tolerance = 30) => api('/api/canvases/assets/chroma-cutout', post({ dataUrl, tolerance }))
export const listAiImages = () => api('/api/images').then(r => r.items)
export const listNotes = (query = '') => api('/api/notes?size=30&query=' + encodeURIComponent(query)).then(r => r.items)
export const getNote = id => api('/api/notes/' + encodeURIComponent(id))

export const newId = () => crypto.randomUUID()

// 图片结果的地址：AI 生成的图片按编号取，手动贴进来的按文件名取，资产库按资产编号取
export const imageUrl = result => result.source === 'asset'
  ? `/api/canvases/assets/${result.ref}`
  : result.source === 'library'
    ? `/api/ai-assets/${result.ref}/file`
    : `/api/images/${result.ref}/file`
export const currentResult = data => data.results?.[data.active || 0] || null
export const videoResultsOf = data => {
  const list = Array.isArray(data?.results) ? data.results.filter(Boolean) : []
  if (list.length) return list
  return data?.videoId ? [data.videoId] : []
}
export const currentVideoId = data => {
  const list = videoResultsOf(data)
  return list[data?.active || 0] || list[0] || ''
}

/**
 * 把结果数组按批次分组（每批最多 4 项用于 1×2 / 2×2 宫格直览；没有 batch 标记的旧数据自动按每 4 项分批）。
 * 返回 { batches: [{ key, items: [{ item, index }] }], activeBatchIndex, activeBatch }
 */
export function groupResultBatches(list, activeIndex = 0, getBatch = item => item?.batch || '') {
  const batches = []
  const byKey = new Map()
  let legacyBucket = 0
  list.forEach((item, index) => {
    const raw = getBatch(item)
    let key
    if (raw) {
      key = `b:${raw}`
    } else {
      const last = batches[batches.length - 1]
      if (last && last.isLegacy && last.items.length < 4) key = last.key
      else key = `legacy:${++legacyBucket}`
    }
    let group = byKey.get(key)
    if (!group) {
      group = { key, isLegacy: !raw, items: [] }
      byKey.set(key, group)
      batches.push(group)
    }
    group.items.push({ item, index })
  })
  const safeActive = Math.min(Math.max(0, activeIndex || 0), Math.max(0, list.length - 1))
  let activeBatchIndex = batches.findIndex(b => b.items.some(e => e.index === safeActive))
  if (activeBatchIndex < 0) activeBatchIndex = 0
  return { batches, activeBatchIndex, activeBatch: batches[activeBatchIndex] || { key: '', items: [] } }
}

// 卡片类型：名称、默认宽度（带表单的卡片高度由内容决定，不存高度）、默认数据
export const NODE_TYPES = {
  text: { label: '文本', width: 260, height: 170, data: () => ({ text: '', color: '' }) },
  image: { label: '图片', width: 320, data: () => ({ prompt: '', ratio: '1:1', tier: '1k', n: 1, results: [], active: 0, jobId: '', view: '', editSelf: false, modelId: '' }) },
  video: { label: '视频', width: 320, data: () => ({ prompt: '', size: '1280x720', seconds: '8', n: 1, videoId: '', results: [], active: 0, batches: {}, view: '', modelId: '' }) },
  note: { label: '笔记', width: 280, height: 180, data: () => ({ noteId: '', title: '' }) },
  group: { label: '分组', width: 520, height: 420, data: () => ({ title: '新分组', color: 'blue' }) },
}
export const AUTO_HEIGHT = new Set(['image', 'video'])

export const TEXT_COLORS = [['', '默认'], ['yellow', '黄'], ['green', '绿'], ['blue', '蓝'], ['pink', '粉']]
export const IMAGE_RATIOS = ['auto', '1:1', '3:4', '16:9', '4:3', '9:16', '2:3', '3:2', '21:9']
export const IMAGE_TIERS = [['1k', '1K'], ['2k', '2K'], ['4k', '4K']]
// ───── 全模型统一视频规格表（比例 / 清晰度 / 像素尺寸 / 时长范围单一事实源） ─────
export const VIDEO_RATIO_META = {
  '21:9': { label: '21:9', desc: '超宽银幕' },
  '16:9': { label: '16:9', desc: '标准横屏' },
  '4:3':  { label: '4:3',  desc: '传统横向' },
  '1:1':  { label: '1:1',  desc: '正方形' },
  '3:4':  { label: '3:4',  desc: '竖向海报' },
  '9:16': { label: '9:16', desc: '手机竖屏' },
}

export const VIDEO_RESOLUTION_META = {
  '360p':  { label: '360P',  short: '360p',  premium: false },
  '480p':  { label: '480P',  short: '480p',  premium: false },
  '720p':  { label: '720P',  short: '720p',  premium: false },
  '1080p': { label: '1080P', short: '1080p', premium: true },
  '4k':    { label: '4K',    short: '4K',    premium: true },
}

export const ALL_VIDEO_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']
export const MUSE_VIDEO_RATIOS = [...ALL_VIDEO_RATIOS]

// 标准像素映射表：[ratio][resolution] -> WxH
export const VIDEO_SIZE_MATRIX = {
  '21:9': { '480p': '1120x480', '720p': '1680x720', '1080p': '2520x1080', '4k': '3840x1648' },
  '16:9': { '360p': '640x360',  '480p': '854x480',  '720p': '1280x720',  '1080p': '1920x1080', '4k': '3840x2160' },
  '4:3':  { '480p': '640x480',  '720p': '960x720',  '1080p': '1440x1080', '4k': '2880x2160' },
  '1:1':  { '480p': '480x480',  '720p': '720x720',  '1080p': '1024x1024', '4k': '2160x2160' },
  '3:4':  { '480p': '480x640',  '720p': '720x960',  '1080p': '1080x1440', '4k': '2160x2880' },
  '9:16': { '360p': '360x640',  '480p': '480x854',  '720p': '720x1280',  '1080p': '1080x1920', '4k': '2160x3840' },
}

// 像素尺寸反查表：WxH -> { ratio, resolution }
const VIDEO_SIZE_LOOKUP = new Map([
  ['1792x1024', { ratio: '16:9', resolution: '1080p' }],
  ['1024x1792', { ratio: '9:16', resolution: '1080p' }],
])
for (const [ratio, resMap] of Object.entries(VIDEO_SIZE_MATRIX)) {
  for (const [resolution, size] of Object.entries(resMap)) {
    if (!VIDEO_SIZE_LOOKUP.has(size)) VIDEO_SIZE_LOOKUP.set(size, { ratio, resolution })
  }
}

export const isValidVideoSize = size => VIDEO_SIZE_LOOKUP.has(String(size || '').trim())
export const isMuseVideoModel = model => /muse/i.test(String(model || ''))

// 按视频模型名称返回完整的受支持比例、清晰度与时长规格
export function videoModelSpec(model) {
  const m = String(model || '').toLowerCase()
  if (/seedance[\s._-]*2[\s._-]*6/.test(m)) {
    return {
      family: 'seedance-2.6', label: 'Seedance 2.6',
      ratios: [...ALL_VIDEO_RATIOS], resolutions: ['720p', '1080p', '4k'],
      defaultRatio: '16:9', defaultResolution: '720p',
      minSeconds: 4, maxSeconds: 30, durations: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30], exactDurations: false, isSoraPro: false,
    }
  }
  if (/seedance[\s._-]*2[\s._-]*5/.test(m)) {
    return {
      family: 'seedance-2.5', label: 'Seedance 2.5',
      ratios: [...ALL_VIDEO_RATIOS], resolutions: ['480p', '720p', '1080p'],
      defaultRatio: '16:9', defaultResolution: '720p',
      minSeconds: 4, maxSeconds: 30, durations: [4, 5, 6, 8, 10, 12, 15, 20, 25, 30], exactDurations: false, isSoraPro: false,
    }
  }
  if (/seedance/.test(m)) {
    return {
      family: 'seedance', label: 'Seedance 2.0',
      ratios: [...ALL_VIDEO_RATIOS], resolutions: ['480p', '720p', '1080p'],
      defaultRatio: '16:9', defaultResolution: '720p',
      minSeconds: 4, maxSeconds: 15, durations: [4, 5, 6, 8, 10, 12, 15], exactDurations: false, isSoraPro: false,
    }
  }
  if (/muse/.test(m)) {
    return {
      family: 'muse', label: 'Muse Video',
      ratios: [...ALL_VIDEO_RATIOS], resolutions: ['720p', '1080p'],
      defaultRatio: '16:9', defaultResolution: '720p',
      minSeconds: 4, maxSeconds: 10, durations: [4, 5, 6, 8, 10], exactDurations: false, isSoraPro: false,
    }
  }
  if (/sora.*pro/.test(m)) {
    return {
      family: 'sora-2-pro', label: 'Sora 2 Pro',
      ratios: ['16:9', '9:16'], resolutions: ['720p', '1080p'],
      defaultRatio: '16:9', defaultResolution: '720p',
      minSeconds: 4, maxSeconds: 25, durations: [4, 8, 12, 16, 20, 25], exactDurations: false, isSoraPro: true,
    }
  }
  if (/sora/.test(m)) {
    return {
      family: 'sora-2', label: 'Sora 2',
      ratios: ['16:9', '9:16'], resolutions: ['720p'],
      defaultRatio: '16:9', defaultResolution: '720p',
      minSeconds: 4, maxSeconds: 12, durations: [4, 8, 12], exactDurations: false, isSoraPro: false,
    }
  }
  if (/omni[\s._-]*1[\s._-]*2/.test(m)) {
    return {
      family: 'omni-1.2', label: 'Omni 1.2',
      ratios: ['16:9', '9:16'], resolutions: ['360p', '720p', '1080p'],
      defaultRatio: '16:9', defaultResolution: '720p',
      minSeconds: 3, maxSeconds: 15, durations: [3, 4, 5, 6, 8, 10, 12, 15], exactDurations: false, isSoraPro: false,
    }
  }
  if (/omni[\s._-]*1[\s._-]*1/.test(m)) {
    return {
      family: 'omni-1.1', label: 'Omni 1.1',
      ratios: ['16:9', '9:16'], resolutions: ['360p', '720p'],
      defaultRatio: '16:9', defaultResolution: '720p',
      minSeconds: 4, maxSeconds: 10, durations: [4, 6, 8, 10], exactDurations: true, isSoraPro: false,
    }
  }
  if (/veo/.test(m)) {
    return {
      family: 'veo', label: 'Veo 3.1',
      ratios: ['16:9', '9:16'], resolutions: ['720p', '1080p', '4k'],
      defaultRatio: '16:9', defaultResolution: '720p',
      minSeconds: 8, maxSeconds: 8, durations: [8], exactDurations: true, isSoraPro: false,
    }
  }
  if (/kling[\s._-]*4/.test(m)) {
    return {
      family: 'kling-4', label: '可灵 4.0',
      ratios: [...ALL_VIDEO_RATIOS], resolutions: ['720p', '1080p'],
      defaultRatio: '16:9', defaultResolution: '720p',
      minSeconds: 3, maxSeconds: 30, durations: [3, 5, 8, 10, 15, 20, 30], exactDurations: false, isSoraPro: false,
    }
  }
  if (/kling/.test(m)) {
    return {
      family: 'kling', label: '可灵 3.0',
      ratios: [...ALL_VIDEO_RATIOS], resolutions: ['720p', '1080p'],
      defaultRatio: '16:9', defaultResolution: '720p',
      minSeconds: 3, maxSeconds: 15, durations: [3, 5, 8, 10, 15], exactDurations: false, isSoraPro: false,
    }
  }
  return {
    family: 'default', label: '通用视频模型',
    ratios: [...ALL_VIDEO_RATIOS], resolutions: ['720p', '1080p'],
    defaultRatio: '16:9', defaultResolution: '720p',
    minSeconds: 1, maxSeconds: 15, durations: [4, 5, 6, 8, 10, 12, 15], exactDurations: false, isSoraPro: false,
  }
}

const RATIO_ALIASES = { '5:4': '4:3', '4:5': '3:4', '9:21': '9:16' }
const RES_ORDER = ['360p', '480p', '720p', '1080p', '4k']

function clampRatioForSpec(ratio, spec) {
  const raw = RATIO_ALIASES[ratio] || ratio
  if (spec.ratios.includes(raw)) return raw
  if (raw === '3:4' || raw === '9:16') return spec.ratios.includes('9:16') ? '9:16' : spec.defaultRatio
  return spec.defaultRatio
}

function clampResolutionForSpec(resolution, spec) {
  const raw = String(resolution || '').toLowerCase()
  if (spec.resolutions.includes(raw)) return raw
  const idx = RES_ORDER.indexOf(raw)
  if (idx >= 0) {
    // 优先就近向下回退（如 4k -> 1080p -> 720p），再向上找
    for (let d = 1; d < RES_ORDER.length; d++) {
      if (idx - d >= 0 && spec.resolutions.includes(RES_ORDER[idx - d])) return RES_ORDER[idx - d]
      if (idx + d < RES_ORDER.length && spec.resolutions.includes(RES_ORDER[idx + d])) return RES_ORDER[idx + d]
    }
  }
  return spec.defaultResolution
}

/** 按（比例 + 清晰度 + 模型）拼装精确像素尺寸 WxH，并自动夹紧到该模型支持的合法范围 */
export function composeVideoSize(ratio, resolution, model = '') {
  const spec = videoModelSpec(model)
  const safeRatio = clampRatioForSpec(!ratio || ratio === 'auto' ? spec.defaultRatio : ratio, spec)
  const safeRes = clampResolutionForSpec(!resolution || resolution === 'auto' ? spec.defaultResolution : resolution, spec)
  if (spec.isSoraPro && safeRes === '1080p') {
    return safeRatio === '9:16' ? '1024x1792' : '1792x1024'
  }
  return VIDEO_SIZE_MATRIX[safeRatio]?.[safeRes]
    || VIDEO_SIZE_MATRIX[safeRatio]?.['720p']
    || '1280x720'
}

/** 将像素尺寸 WxH 反解析为 { ratio, resolution }；传入 model 时会同步夹紧到该模型受支持集合 */
export function parseVideoSize(size, model = '') {
  const s = String(size || '').trim()
  let parsed = VIDEO_SIZE_LOOKUP.get(s)
  if (!parsed) {
    const m = s.match(/^(\d{3,4})x(\d{3,4})$/)
    if (m) {
      const w = Number(m[1]), h = Number(m[2])
      const target = w && h ? w / h : 16 / 9
      const candidates = [['21:9', 21 / 9], ['16:9', 16 / 9], ['4:3', 4 / 3], ['1:1', 1], ['3:4', 3 / 4], ['9:16', 9 / 16]]
      let ratio = '16:9', bestDiff = Infinity
      for (const [r, val] of candidates) {
        const diff = Math.abs(Math.log(target / val))
        if (diff < bestDiff) { bestDiff = diff; ratio = r }
      }
      const shortEdge = Math.min(w, h)
      const resolution = shortEdge <= 400 ? '360p' : shortEdge <= 540 ? '480p' : shortEdge <= 820 ? '720p' : shortEdge <= 1500 ? '1080p' : '4k'
      parsed = { ratio, resolution }
    } else {
      parsed = { ratio: '16:9', resolution: '720p' }
    }
  }
  if (!model) return { ...parsed }
  const spec = videoModelSpec(model)
  return {
    ratio: clampRatioForSpec(parsed.ratio, spec),
    resolution: clampResolutionForSpec(parsed.resolution, spec),
  }
}

/** 将视频时长按模型规则夹紧（Veo 固定 8s，Omni 1.1 自动吸附到 4/6/8/10s，其余按 min..max 截断） */
export function clampVideoSeconds(seconds, model = '', fallback = 8) {
  const spec = videoModelSpec(model)
  const raw = Number(seconds)
  const base = Number.isFinite(raw) ? Math.round(raw) : fallback
  const clamped = Math.max(spec.minSeconds, Math.min(spec.maxSeconds, base))
  if (spec.exactDurations && spec.durations.length) {
    const init = spec.durations.includes(fallback) ? fallback : spec.durations[0]
    const snapped = spec.durations.reduce((best, cur) => (Math.abs(cur - clamped) < Math.abs(best - clamped) ? cur : best), init)
    return String(snapped)
  }
  return String(clamped)
}

export const MUSE_VIDEO_SIZES = [
  ['1280x720', '16:9 标准横屏 720p'],
  ['1920x1080', '16:9 标准横屏 1080p'],
  ['720x1280', '9:16 手机竖屏 720p'],
  ['1080x1920', '9:16 手机竖屏 1080p'],
  ['1680x720', '21:9 超宽银幕 720p'],
  ['2520x1080', '21:9 超宽银幕 1080p'],
  ['960x720', '4:3 传统横向 720p'],
  ['1440x1080', '4:3 传统横向 1080p'],
  ['720x720', '1:1 正方形 720p'],
  ['1024x1024', '1:1 正方形 1024'],
  ['720x960', '3:4 竖向海报 720p'],
  ['1080x1440', '3:4 竖向海报 1080p'],
]
export const VIDEO_SIZES = [
  ['640x360', '16:9 横屏 360p'],
  ['360x640', '9:16 竖屏 360p'],
  ['854x480', '16:9 横屏 480p'],
  ['480x854', '9:16 竖屏 480p'],
  ['1120x480', '21:9 超宽 480p'],
  ['640x480', '4:3 横向 480p'],
  ['480x480', '1:1 方形 480p'],
  ['480x640', '3:4 竖向 480p'],
  ['1280x720', '16:9 横屏 720p'],
  ['720x1280', '9:16 竖屏 720p'],
  ['1920x1080', '16:9 横屏 1080p'],
  ['1080x1920', '9:16 竖屏 1080p'],
  ['1680x720', '21:9 超宽 720p'],
  ['2520x1080', '21:9 超宽 1080p'],
  ['960x720', '4:3 横向 720p'],
  ['1440x1080', '4:3 横向 1080p'],
  ['720x720', '1:1 方形 720p'],
  ['1024x1024', '1:1 方形 1024'],
  ['720x960', '3:4 竖向 720p'],
  ['1080x1440', '3:4 竖向 1080p'],
  ['1792x1024', '16:9 横屏 1792（pro）'],
  ['1024x1792', '9:16 竖屏 1024（pro）'],
  ['3840x2160', '16:9 横屏 4K'],
  ['2160x3840', '9:16 竖屏 4K'],
  ['3840x1648', '21:9 超宽 4K'],
  ['2880x2160', '4:3 横向 4K'],
  ['2160x2160', '1:1 方形 4K'],
  ['2160x2880', '3:4 竖向 4K'],
]

export function videoSizesForModel(model) {
  const spec = videoModelSpec(model)
  const out = []
  for (const r of spec.ratios) {
    const desc = VIDEO_RATIO_META[r]?.desc || ''
    for (const res of spec.resolutions) {
      const size = composeVideoSize(r, res, model)
      const resLabel = VIDEO_RESOLUTION_META[res]?.label || res.toUpperCase()
      out.push([size, `${r} ${desc} ${resLabel}`])
    }
  }
  return out
}
export const videoRatioLabelOf = size => parseVideoSize(size).ratio
export const videoResolutionLabelOf = size => parseVideoSize(size).resolution

export const VIDEO_SECONDS = [['4', '4 秒'], ['8', '8 秒'], ['12', '12 秒']]
export function videoDurationBounds(model) {
  const spec = videoModelSpec(model)
  return { min: spec.minSeconds, max: spec.maxSeconds }
}
export const videoMaxSeconds = model => videoDurationBounds(model).max
// 占位框的宽高比（没有结果时用）
export const ratioOf = ratio => { const [w, h] = String(ratio).split(':').map(Number); return w && h ? w / h : 1 }
export const videoRatioOf = size => { const [w, h] = String(size).split('x').map(Number); return w && h ? w / h : 16 / 9 }

// 把画布里的卡片和连线整理成要保存的 JSON（只留后端认的字段）。带表单的卡片不存高度，由内容撑开。
export function serialize({ nodes, edges, viewport }) {
  return {
    nodes: nodes.map(n => ({
      id: n.id, type: n.type, position: { x: n.position.x, y: n.position.y },
      width: Number(n.width) || n.dimensions?.width || undefined,
      height: AUTO_HEIGHT.has(n.type) ? undefined : Number(n.height) || n.dimensions?.height || undefined,
      data: JSON.parse(JSON.stringify(n.data || {})),
    })),
    edges: edges.map(e => ({ id: e.id, source: e.source, target: e.target, label: typeof e.label === 'string' ? e.label : '' })),
    viewport: { x: viewport.x, y: viewport.y, zoom: viewport.zoom },
  }
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('图片读取失败'))
    reader.readAsDataURL(file)
  })
}

// 图片结果转成 data URL，作为参考图发给生成接口（接口只收 PNG / JPG / WebP，≤ 20MB）
export async function resultToDataUrl(result) {
  const response = await fetch(imageUrl(result))
  if (!response.ok) throw Error('参考图读取失败，文件可能已经不存在')
  const blob = await response.blob()
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(blob.type)) return null // GIF、SVG 不能当参考图，跳过
  if (blob.size > 20 * 1024 * 1024) throw Error('参考图超过 20MB')
  return readFileAsDataUrl(blob)
}
