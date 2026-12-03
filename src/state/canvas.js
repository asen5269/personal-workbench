// 画布的接口封装与卡片数据转换。后端校验规则在 server/lib/canvas.js。
export async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(Error(data.error || '操作失败'), { item: data.item })
  return data
}
export const post = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const put = body => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export const listCanvases = () => api('/api/canvases').then(r => r.items)
export const loadCanvas = id => api('/api/canvases/' + encodeURIComponent(id))
export const saveCanvas = (id, canvas) => api('/api/canvases/' + encodeURIComponent(id), put(canvas))
export const deleteCanvas = id => api('/api/canvases/' + encodeURIComponent(id), { method: 'DELETE' })
export const uploadAsset = dataUrl => api('/api/canvases/assets', post({ dataUrl }))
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

// 卡片类型：名称、默认宽度（带表单的卡片高度由内容决定，不存高度）、默认数据
export const NODE_TYPES = {
  text: { label: '文本', width: 260, height: 170, data: () => ({ text: '', color: '' }) },
  image: { label: '图片', width: 320, data: () => ({ prompt: '', ratio: '1:1', tier: '1k', n: 1, results: [], active: 0, jobId: '' }) },
  video: { label: '视频', width: 320, data: () => ({ prompt: '', size: '1280x720', seconds: '8', videoId: '' }) },
  note: { label: '笔记', width: 280, height: 180, data: () => ({ noteId: '', title: '' }) },
}
export const AUTO_HEIGHT = new Set(['image', 'video'])

export const TEXT_COLORS = [['', '默认'], ['yellow', '黄'], ['green', '绿'], ['blue', '蓝'], ['pink', '粉']]
export const IMAGE_RATIOS = ['auto', '1:1', '3:4', '16:9', '4:3', '9:16', '2:3', '3:2', '21:9']
export const IMAGE_TIERS = [['1k', '1K'], ['2k', '2K'], ['4k', '4K']]
export const VIDEO_SIZES = [['1280x720', '横屏 720p'], ['720x1280', '竖屏 720p'], ['1792x1024', '横屏 1792（pro）'], ['1024x1792', '竖屏 1024（pro）']]
export const VIDEO_SECONDS = [['4', '4 秒'], ['8', '8 秒'], ['12', '12 秒']]
// 根据视频模型名称返回支持的时长范围（秒）：
// Seedance 2.5：4–30s；Seedance 2.0 / 其他 Seedance：4–15s；其他模型默认 1–15s
export function videoDurationBounds(model) {
  const m = String(model || '').toLowerCase()
  if (/seedance[\s._-]*2[\s._-]*5/.test(m)) return { min: 4, max: 30 }
  if (/seedance/.test(m)) return { min: 4, max: 15 }
  return { min: 1, max: 15 }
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
