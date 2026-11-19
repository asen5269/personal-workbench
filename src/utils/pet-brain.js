// 桌宠的“脑子”：纯函数，决定下一步做什么、往哪走、现在该显示哪个动作。桌宠页面只负责执行。

export const PET_SLOTS = [
  ['idle', '待机'], ['walk', '走路'], ['sleep', '睡觉'], ['happy', '开心'], ['dance', '跟着音乐摇摆'], ['drag', '被拎起来'],
]
export const PET_SPEEDS = { slow: 28, normal: 55, fast: 95 } // 逻辑像素 / 秒
export const PET_SIZE = { min: 64, max: 240, fallback: 96 }
/** 多久没人理它就可能睡着 */
export const DROWSY_AFTER = 5 * 60_000

const between = (rng, min, max) => min + rng() * (max - min)

/**
 * 待机结束后挑下一件事。
 * @param {{ rng?: () => number, walk: boolean, quietFor: number, x: number, range: [number, number] }} input
 * @returns {{ mode: 'idle'|'walk'|'sleep', duration: number, target?: number }}
 */
export function chooseNext({ rng = Math.random, walk, quietFor, x, range }) {
  const roll = rng()
  if (quietFor >= DROWSY_AFTER && roll < 0.35) return { mode: 'sleep', duration: between(rng, 60_000, 180_000) }
  const [min, max] = range
  if (walk && max - min >= 80 && roll < 0.7) {
    // 至少走 60 像素，免得原地抽一下
    let target = between(rng, min, max)
    if (Math.abs(target - x) < 60) target = x + 60 <= max ? x + 60 + rng() * Math.max(0, max - x - 60) : x - 60 - rng() * Math.max(0, x - 60 - min)
    return { mode: 'walk', duration: Infinity, target: Math.min(max, Math.max(min, target)) }
  }
  return { mode: 'idle', duration: between(rng, 4_000, 10_000) }
}

/** 朝目标走 dt 毫秒；返回新位置和是否到了 */
export function stepToward(x, target, speed, dt) {
  const step = speed * dt / 1000
  if (Math.abs(target - x) <= step) return { x: target, arrived: true }
  return { x: x + Math.sign(target - x) * step, arrived: false }
}

/** 下落：简单的重力加速，落到地面为止 */
export function fall(y, velocity, floor, dt) {
  const v = Math.min(velocity + 2400 * dt / 1000, 2000)
  const next = y + v * dt / 1000
  return next >= floor ? { y: floor, velocity: 0, landed: true } : { y: next, velocity: v, landed: false }
}

/**
 * 现在显示哪个动作：被拎着 > 正在掉 > 开心 > 被叫去睡觉 > 跟着音乐摇 > 平时的安排。
 * 听歌时不乱跑（walk 变成 dance），自己犯困睡着时音乐会把它叫起来。
 * 鼠标停在它身上时走路先暂停（显示待机），移开再接着走。
 */
export function resolveMode({ base, dragging, falling, happy, manualSleep, dancing, hovered = false }) {
  if (dragging || falling) return 'drag'
  if (happy) return 'happy'
  if (manualSleep) return 'sleep'
  if (dancing) return 'dance'
  if (hovered && base === 'walk') return 'idle'
  return base
}

/** 某个动作用哪张素材：没有就退回待机；连待机都没有就用内置形象（返回 null） */
export function pickAsset(slots, mode) {
  return slots?.[mode] || slots?.idle || null
}

/** 窗口在屏幕上能移动的范围：让桌宠本身（窗口中间那块）可以贴到屏幕边 */
export function walkRange(area, windowWidth, petWidth) {
  const [x, , width] = area
  const margin = Math.max(0, (windowWidth - petWidth) / 2)
  return [x - margin, Math.max(x - margin, x + width - windowWidth + margin)]
}

/** 地面：窗口底边贴着可用区域底边（任务栏 / Dock 上方） */
export const floorY = (area, windowHeight) => area[1] + area[3] - windowHeight

export function clampSize(size) {
  const n = Number(size)
  return Number.isFinite(n) ? Math.round(Math.min(PET_SIZE.max, Math.max(PET_SIZE.min, n))) : PET_SIZE.fallback
}

/** 桌宠最高显示多高（逻辑像素）；窗口高度 = 这个 + 头顶气泡的位置，Rust 那边的 WINDOW 要一致 */
export const PET_MAX_HEIGHT = 340
/** 最宽显示多宽：躺着睡觉的人很宽；窗口宽度要比这个大一点 */
export const PET_MAX_WIDTH = 340
// 一般宠物（猫狗）单帧的宽高比大致在 3:4 以上，“大小”设置就是它们的显示高度
const NORMAL_ASPECT = 0.75

/**
 * 显示高度。“大小”对一般宠物就是高度；站着的人这类瘦高素材（单帧宽高比 0.2 左右）如果也只有这么高，
 * 窄得像一根线、显得特别小，所以按面积放大到看起来和猫狗一样大（不超过 PET_MAX_HEIGHT）。
 * 用待机素材来算，同一只桌宠的所有动作用同一个高度，不会换个动作就忽大忽小。
 */
export function displayHeight(natural, frames, size) {
  const base = clampSize(size)
  if (!natural?.width || !natural?.height) return base
  const aspect = natural.width / Math.max(1, frames) / natural.height
  if (!(aspect > 0) || aspect >= NORMAL_ASPECT) return base
  return Math.min(PET_MAX_HEIGHT, Math.round(base * Math.sqrt(NORMAL_ASPECT / aspect)))
}

/** 显示尺寸：高度为 height（默认就是设置的大小），宽度按素材（一帧）的比例，最宽 PET_MAX_WIDTH */
export function assetBox(natural, frames, size, height = clampSize(size)) {
  if (!natural?.width || !natural?.height) return { width: height, height }
  const aspect = natural.width / Math.max(1, frames) / natural.height
  const width = Math.min(PET_MAX_WIDTH, Math.round(height * aspect))
  return { width, height: Math.round(width / aspect) }
}

/** 素材本身朝哪边、现在要朝哪边 → 要不要左右翻转 */
export const shouldFlip = (assetFaces, heading) => (assetFaces === 'left') !== (heading === 'left')

/** 这些后台任务从“进行中”变成“完成 / 失败”时报喜（或报忧） */
export const JOB_KINDS = { download: '视频下载', transcribe: '语音转写', rewrite: 'AI 改写', image: '图片生成', video: '视频生成', publish: '发布' }

/**
 * 比较前后两次的活动列表，找出刚结束的后台任务。
 * 只认“之前见过它没结束”的任务，刚打开页面时恢复出来的已完成任务不算。
 */
export function finishedJobs(previous, list) {
  const out = []
  for (const activity of list) {
    if (!JOB_KINDS[activity.kind]) continue
    const before = previous.get(activity.id)
    if (!before || before === 'done' || before === 'failed') continue
    if (activity.status === 'done' || activity.status === 'failed') out.push(activity)
  }
  return out
}

export function jobBubble(activity) {
  const failed = activity.status === 'failed'
  const name = JOB_KINDS[activity.kind]
  return {
    title: failed ? `${name}失败了` : `${name}完成啦`,
    body: [activity.subtitle, activity.detail].filter(Boolean).join(' · ').slice(0, 120),
    mood: failed ? 'sad' : 'happy',
  }
}
