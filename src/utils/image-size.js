// 图片生成的“比例 + 分辨率”换算成 OpenAI 协议里的 size（宽x高，像素）。
// 约束取自支持灵活尺寸的图片模型：每条边是 16 的倍数、最长边 ≤ 3840、长宽比不超过 3:1、总像素在 655,360 到 8,294,400 之间。
// 1K / 2K / 4K 指总像素大约是 1024² / 2048² / 3840×2160。
// 只支持固定尺寸的老模型：1K 下的 1:1、3:2、2:3 正好是 OpenAI 的标准尺寸 1024x1024、1536x1024、1024x1536，其他组合服务商会报错。

export const RATIOS = ['auto', '1:1', '2:3', '3:2', '4:5', '5:4', '16:9', '9:16', '21:9', '9:21', '3:4', '4:3', '1:2', '2:1', '1:3', '3:1']
export const TIERS = ['1k', '2k', '4k']

const AREA = { '1k': 1024 * 1024, '2k': 2048 * 2048, '4k': 3840 * 2160 }
const STANDARD = { '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536' }
const MIN_PIXELS = 655360, MAX_PIXELS = 8294400, MAX_EDGE = 3840, STEP = 16

const snap = value => Math.max(STEP, Math.round(value / STEP) * STEP)

/** ratio：'auto' 或 '16:9'；tier：'1k' | '2k' | '4k'。自适应返回空字符串（不指定尺寸，由模型决定）。 */
export function imageSize(ratio, tier = '1k') {
  if (!ratio || ratio === 'auto') return ''
  if (tier === '1k' && STANDARD[ratio]) return STANDARD[ratio]
  const [rw, rh] = ratio.split(':').map(Number)
  if (!rw || !rh || !AREA[tier]) return ''
  let w = Math.sqrt(AREA[tier] * rw / rh), h = w * rh / rw
  const shrink = Math.min(1, MAX_EDGE / Math.max(w, h))
  w = snap(w * shrink); h = snap(h * shrink)
  // 取整到 16 的倍数后可能刚好越界：把长边收一格再试
  for (let guard = 0; guard < 8 && (w * h > MAX_PIXELS || Math.max(w, h) > MAX_EDGE); guard++) { if (w >= h) w -= STEP; else h -= STEP }
  for (let guard = 0; guard < 8 && w * h < MIN_PIXELS; guard++) { if (w >= h) w += STEP; else h += STEP }
  return `${w}x${h}`
}

/** 反过来：给定 size，找出对应的比例和分辨率（历史里的“复用”用）；对不上返回 null，页面改用自定义尺寸。 */
export function matchSize(size) {
  if (!size) return { ratio: 'auto', tier: '1k' }
  for (const tier of TIERS) for (const ratio of RATIOS) if (ratio !== 'auto' && imageSize(ratio, tier) === size) return { ratio, tier }
  return null
}

/** 比例的示意图尺寸：最长边 22px，按比例缩放（给界面画小矩形用）。 */
export function ratioShape(ratio) {
  const [rw, rh] = ratio.split(':').map(Number)
  const side = 22
  return rw >= rh ? { width: side, height: Math.max(6, Math.round(side * rh / rw)) } : { width: Math.max(6, Math.round(side * rw / rh)), height: side }
}

export const sizeLabel = size => size.replace('x', '×')
