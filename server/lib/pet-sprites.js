// 桌宠素材的图片处理：把 AI 生成的透明背景图整理成桌宠能直接用的素材。
// - 所有动作的画布一样高（SPRITE_HEIGHT）、比例尺一样（按“待机”的身高），底边居中：桌宠把每个动作缩放到同一个显示高度，
//   比例尺统一了，趴着睡觉的猫团子才不会被放得很大。画布宽度按各个动作自己的姿势留：站着的人很瘦，
//   躺下睡觉却很宽，如果都用站着的宽度，躺着的人会被压成一条。
// - 宫格（2×2 的 4 帧、4×3 的 12 帧）切成单帧，对齐后按给定顺序横向拼成序列帧（重复某帧就能控制节奏）。
// - 宫格是否真的画成了分开的角色（模型有时只画一个大的，或者格子数不对）用 gridLooksSplit 判断。
import sharp from 'sharp'

/** 画布高度（像素）：桌宠最高显示 340，Retina 下也基本清晰 */
export const SPRITE_HEIGHT = 600
const ALPHA_NOISE = 14 // 低于这个透明度的像素当作杂色清掉（生成图边缘常有几乎全透明的彩色噪点）
const ALPHA_SOLID = 40 // 计算外框时，高于这个透明度才算角色本体

/** 读成 RGBA 原始像素，可先裁一块；顺手清掉几乎全透明的杂色 */
export async function loadRaw(input, crop) {
  let image = sharp(input).ensureAlpha()
  if (crop) image = image.extract(crop)
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true })
  for (let i = 3; i < data.length; i += 4) if (data[i] < ALPHA_NOISE) { data[i] = 0; data[i - 1] = 0; data[i - 2] = 0; data[i - 3] = 0 }
  return { data, width: info.width, height: info.height }
}

/** 角色本体的外框；整张图都是透明的返回 null */
export function contentBox({ data, width, height }) {
  let x0 = width, y0 = height, x1 = -1, y1 = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= ALPHA_SOLID) continue
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  return x1 < 0 ? null : { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }
}

/**
 * 宫格图是不是真的分成了 cols×rows 个角色：每条分隔线附近几乎是透明的，并且每个格子里都有东西。
 * 模型没按要求出宫格、只画了一个大角色（或格子数不对）时，分隔线会穿过角色，判为 false。
 */
export function gridLooksSplit(raw, { cols = 2, rows = 2 } = {}) {
  const { data, width, height } = raw
  const solid = (x, y) => data[(y * width + x) * 4 + 3] > ALPHA_SOLID
  const band = Math.max(1, Math.round(Math.min(width, height) * 0.006))
  // 每条线单独看：被角色挡住的比例不超过 4%
  for (let c = 1; c < cols; c++) {
    const mid = Math.floor(width * c / cols)
    let hits = 0, pixels = 0
    for (let y = 0; y < height; y++) for (let x = mid - band; x <= mid + band; x++) { pixels++; if (solid(x, y)) hits++ }
    if (hits / pixels > 0.04) return false
  }
  for (let r = 1; r < rows; r++) {
    const mid = Math.floor(height * r / rows)
    let hits = 0, pixels = 0
    for (let x = 0; x < width; x++) for (let y = mid - band; y <= mid + band; y++) { pixels++; if (solid(x, y)) hits++ }
    if (hits / pixels > 0.04) return false
  }
  const cw = Math.floor(width / cols), ch = Math.floor(height / rows)
  for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
    let count = 0
    for (let y = cy * ch; y < cy * ch + ch; y += 2) for (let x = cx * cw; x < cx * cw + cw; x += 2) if (solid(x, y)) count++
    if (count / ((cw / 2) * (ch / 2)) < 0.03) return false
  }
  return true
}

const MAX_CANVAS_WIDTH = SPRITE_HEIGHT * 3
const scaleOf = reference => SPRITE_HEIGHT / Math.round(reference.height * 1.18)

/**
 * 画布：高度固定，上方留出跳起 / 被拎起的高度；比例尺 scale 由待机角色的身高决定（所有动作一样）。
 * 宽度至少是待机角色宽度 × 1.2；这个动作的内容更宽（contentWidth，画布像素）时再加宽，左右各留一点。
 */
export function spriteCanvas(reference, contentWidth = 0) {
  const k = scaleOf(reference)
  const width = Math.min(MAX_CANVAS_WIDTH, Math.max(Math.round(reference.width * 1.2 * k), Math.ceil(contentWidth * 1.08)))
  return { width, height: SPRITE_HEIGHT, scale: k }
}

/**
 * 这个动作在画布上的尺寸：高度 = 待机身高 × ratio，宽度按内容比例。
 * maxLength 限制最长的一边（相对待机角色较长的一边），比如躺着睡觉的人不应该比站着还长；也不超过画布高度和最大宽度。
 */
function fitSize(reference, box, ratio, { maxLength } = {}) {
  const k = scaleOf(reference)
  const height = reference.height * ratio * k, width = box.width * height / box.height
  const limits = [SPRITE_HEIGHT / height, MAX_CANVAS_WIDTH / 1.08 / width]
  if (maxLength) limits.push(Math.max(reference.width, reference.height) * maxLength * k / Math.max(width, height))
  const shrink = Math.min(1, ...limits)
  return { width: Math.max(1, Math.round(width * shrink)), height: Math.max(1, Math.round(height * shrink)) }
}

const blank = (width, height) => sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
const rawImage = raw => sharp(raw.data, { raw: { width: raw.width, height: raw.height, channels: 4 } })

/** 把 raw 里 box 那块缩放成 width×height，贴到画布的 (left, top)；返回一帧 PNG */
async function frameOn(canvas, raw, box, size, position) {
  const piece = await rawImage(raw).extract(box).png().toBuffer()
  const width = Math.max(1, Math.min(canvas.width, size.width)), height = Math.max(1, Math.min(canvas.height, size.height))
  const fitted = await sharp(piece).resize(width, height, { fit: 'fill' }).png().toBuffer()
  const left = Math.max(0, Math.min(canvas.width - width, position.left)), top = Math.max(0, Math.min(canvas.height - height, position.top))
  return blank(canvas.width, canvas.height).composite([{ input: fitted, left, top }]).png().toBuffer()
}

/** 单张静态图：高度对到“待机高度 × ratio”，底边居中 */
export async function stillSprite(input, reference, ratio, { maxLength } = {}) {
  const raw = await loadRaw(input), box = contentBox(raw)
  if (!box) throw Error('生成的图片是空的')
  const { width, height } = fitSize(reference, box, ratio, { maxLength })
  const canvas = spriteCanvas(reference, width)
  const frame = await frameOn(canvas, raw, box, { width, height }, { left: Math.round((canvas.width - width) / 2), top: canvas.height - height })
  return { buffer: await sharp(frame).png({ compressionLevel: 9 }).toBuffer(), frames: 1 }
}

/**
 * 按动作差异重新分配每帧的时间，让动作看起来匀速。
 * distances[i] 是第 i 帧到下一帧（最后一帧到第 1 帧）的差异；一帧停留的时间一半平均分、一半和它到下一帧的差异成正比：
 * 差不多的几帧（模型画得几乎一样）少停，变化大的多停。分到不足半格的帧直接去掉（至少留 minFrames 帧）。
 * 返回长度为 ticks 的帧号序列（从 1 开始，可重复），按 ticks / 秒 播放就是一个循环。
 */
export function retimeOrder(distances, { ticks = 24, minFrames = 6 } = {}) {
  // 一半平均分、一半按差异分：完全按差异分时，模型漏掉中间姿势的地方会先停很久再一下跳过去，反而更显眼
  const mean = distances.reduce((sum, d) => sum + (Number(d) || 0), 0) / Math.max(1, distances.length)
  const items = distances.map((d, i) => ({ frame: i + 1, span: Math.max(((Number(d) || 0) + mean) / 2, 1e-6) }))
  const total = () => items.reduce((sum, item) => sum + item.span, 0)
  while (items.length > minFrames) {
    let min = 0
    items.forEach((item, i) => { if (item.span < items[min].span) min = i })
    if (items[min].span / total() * ticks >= 0.5) break
    // 去掉这一帧：上一帧直接接到下一帧，差异约等于两段之和
    items[(min - 1 + items.length) % items.length].span += items[min].span
    items.splice(min, 1)
  }
  const sum = total(), exact = items.map(item => item.span / sum * ticks)
  const counts = exact.map(value => Math.max(1, Math.round(value)))
  for (let diff = ticks - counts.reduce((a, b) => a + b, 0), guard = 0; diff !== 0 && guard < 100; diff = ticks - counts.reduce((a, b) => a + b, 0), guard++) {
    let pick = -1
    exact.forEach((value, i) => {
      if (diff > 0 && (pick < 0 || value - counts[i] > exact[pick] - counts[pick])) pick = i
      if (diff < 0 && counts[i] > 1 && (pick < 0 || value - counts[i] < exact[pick] - counts[pick])) pick = i
    })
    if (pick < 0) break
    counts[pick] += diff > 0 ? 1 : -1
  }
  return items.flatMap((item, i) => Array(counts[i]).fill(item.frame))
}

/** 两帧轮廓（透明度）的平均差异，0～1；先缩小再比，快 */
async function silhouettes(frames, width, height) {
  const w = Math.max(8, Math.round(width / 4)), h = Math.max(8, Math.round(height / 4))
  return Promise.all(frames.map(frame => sharp(frame).ensureAlpha().extractChannel(3).resize(w, h, { fit: 'fill' }).raw().toBuffer()))
}
const difference = (a, b) => { let sum = 0; for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]); return sum / a.length / 255 }

/** 一格里角色上半身（躯干、头）的水平中心：走路时腿前后摆，外框会变，躯干基本不动 */
function torsoCenter(raw, box) {
  const { data, width } = raw
  let sum = 0, count = 0
  for (let y = box.top; y < box.top + Math.round(box.height * 0.4); y++) {
    for (let x = box.left; x < box.left + box.width; x++) if (data[(y * width + x) * 4 + 3] > ALPHA_SOLID) { sum += x; count++ }
  }
  return count ? sum / count : box.left + box.width / 2
}

/**
 * cols×rows 宫格（从左到右、从上到下是第 1、2、3… 帧）→ 序列帧。
 * anchor = 'torso'：每帧按上半身对齐、脚底对齐地面（走路：模型每格里人的位置不一样，按外框对齐会前后晃）；
 * anchor = 'union'：4 帧用共同的外框裁切，保留帧间的相对位置；
 * anchor = 'right'：每帧按自己的右边（头）和底边对齐到第 1 帧（尾巴在左边摆，头和脚不动，不会整只抖）。
 * order 是从 1 开始的帧号，可以重复，用来控制节奏；retime = { ticks, seconds } 时按动作差异自动排节奏（见 retimeOrder），
 * 返回的 fps 就是 ticks / seconds。
 */
export async function gridSprite(input, reference, ratio, { cols = 2, rows = 2, order, anchor = 'right', maxLength, retime } = {}) {
  const meta = await sharp(input).metadata()
  const cw = Math.floor(meta.width / cols), ch = Math.floor(meta.height / rows)
  const cells = []
  for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) cells.push(await loadRaw(input, { left: cx * cw, top: cy * ch, width: cw, height: ch }))
  const boxes = cells.map(contentBox)
  if (boxes.some(box => !box)) throw Error('动画帧里有空白的格子')
  const frames = []
  let canvas
  if (anchor === 'torso') {
    // 比例尺按最高的一帧定（所有帧同一比例），每帧的躯干中心对到同一条竖线上，脚底贴地
    const tallest = boxes.reduce((a, b) => (b.height > a.height ? b : a))
    const scale = fitSize(reference, tallest, ratio, { maxLength }).height / tallest.height
    const centers = cells.map((cell, i) => torsoCenter(cell, boxes[i]))
    const lefts = boxes.map((b, i) => (centers[i] - b.left) * scale), rights = boxes.map((b, i) => (b.left + b.width - centers[i]) * scale)
    const L = Math.max(...lefts), R = Math.max(...rights)
    canvas = spriteCanvas(reference, L + R)
    const axis = (canvas.width - (L + R)) / 2 + L
    for (let i = 0; i < cells.length; i++) {
      const width = Math.round(boxes[i].width * scale), height = Math.round(boxes[i].height * scale)
      frames.push(await frameOn(canvas, cells[i], boxes[i], { width, height }, { left: Math.round(axis - lefts[i]), top: canvas.height - height }))
    }
  } else if (anchor === 'union') {
    const left = Math.min(...boxes.map(b => b.left)), top = Math.min(...boxes.map(b => b.top))
    const union = { left, top, width: Math.max(...boxes.map(b => b.left + b.width)) - left, height: Math.max(...boxes.map(b => b.top + b.height)) - top }
    const { width, height } = fitSize(reference, union, ratio, { maxLength })
    canvas = spriteCanvas(reference, width)
    for (const cell of cells) frames.push(await frameOn(canvas, cell, union, { width, height }, { left: Math.round((canvas.width - width) / 2), top: canvas.height - height }))
  } else {
    // 比例尺按第 1 帧定，其他帧同一比例；右边都对齐在第 1 帧的右边，画布宽到能放下每一帧
    const scale = fitSize(reference, boxes[0], ratio, { maxLength }).height / boxes[0].height
    canvas = spriteCanvas(reference, Math.max(...boxes.map(b => 2 * b.width - boxes[0].width), boxes[0].width) * scale)
    const right = Math.round((canvas.width + boxes[0].width * scale) / 2)
    for (let i = 0; i < cells.length; i++) {
      const width = Math.round(boxes[i].width * scale), height = Math.round(boxes[i].height * scale)
      frames.push(await frameOn(canvas, cells[i], boxes[i], { width, height }, { left: right - width, top: canvas.height - height }))
    }
  }
  let fps
  if (retime) {
    const shapes = await silhouettes(frames, canvas.width, canvas.height)
    order = retimeOrder(shapes.map((shape, i) => difference(shape, shapes[(i + 1) % shapes.length])), { ticks: retime.ticks })
    fps = retime.ticks / (retime.seconds || 1)
  }
  const sequence = (order || frames.map((_, i) => i + 1)).map(n => frames[n - 1]).filter(Boolean)
  const buffer = await blank(canvas.width * sequence.length, canvas.height)
    .composite(sequence.map((frame, i) => ({ input: frame, left: i * canvas.width, top: 0 }))).png({ compressionLevel: 9 }).toBuffer()
  return { buffer, frames: sequence.length, ...(fps ? { fps } : {}) }
}
