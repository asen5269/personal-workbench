// 桌宠工坊：说一句想要什么（可以附一张自家宠物的照片），自动生成整套桌宠素材，一键换上。
// 流程（调用 OpenAI 协议图片接口，透明背景 PNG）：
//   1. 设计形象：文字生成待机图；有照片时以照片为参考；“在上一只基础上改”时以上一只的待机图为参考
//   2. 以待机图为参考并行生成：睡觉、开心、跟音乐摇摆、被拎起来 4 张静态图，走路、待机的 2×2 动画帧
//   3. 以睡觉图为参考生成睡觉的 2×2 动画帧
//   4. 切帧、按待机大小统一比例、对齐，拼成序列帧（pet-sprites.js）；每个动作的图一做好就拼，页面上马上能看到
// 宫格动画帧没画成 4 个分开的角色时自动重试一次，还不行就用静态图代替并提示。
// 每次生成存在 <数据目录>/pet-studio/<id>/：job.json（对话记录和进度）、photo.png、base.png、raw-*.png、out-*.png。
//   GET    /api/pet-studio/jobs                 最近的生成记录（新的在前）
//   GET    /api/pet-studio/jobs/:id
//   POST   /api/pet-studio/jobs                 { config, description, photo?: dataURL, parentId? } → 202 job
//   POST   /api/pet-studio/jobs/:id/redo        { config, slot }  只重做一个动作
//   POST   /api/pet-studio/jobs/:id/apply       换上这套素材 → { pet, job }
//   POST   /api/pet-studio/jobs/:id/compose     用已经生成好的原图重新拼帧（拼帧算法改进后用，不调用图片接口）
//   DELETE /api/pet-studio/jobs/:id             生成中：停止；否则删除记录和图片
//   GET    /api/pet-studio/jobs/:id/files/:name 照片、待机图、成品图
// API Key 只用于本次请求的转发，不写进 job.json。
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { dataDirectory } from './app-paths.js'
import { badRequest, httpError } from './http-error.js'
import { cleanBase } from './rewrite.js'
import { createImageClient } from './image-studio.js'
import { sendFile, sniffImage } from './send-file.js'
import { publicManifest } from './pet.js'
import { contentBox, gridLooksSplit, gridSprite, loadRaw, stillSprite } from './pet-sprites.js'
import { checkImageRequest, imageModelCaps } from '../../src/utils/image-models.js'

export const MAX_DESCRIPTION = 2000
const MAX_PHOTO_BYTES = 20 * 1024 * 1024
const HISTORY = 30
const PARALLEL = 3
const CONFIG_HINT = '桌宠工坊的接口设置里'
const ID = /^[0-9a-f-]{36}$/
const FILE = /^(photo|base|out-(idle|walk|sleep|happy|dance|drag))\.png$/

// ---------- 提示词 ----------
const TRANSPARENT = 'Isolated on a fully transparent background: no floor, no ground shadow, no text, no border, no frame.'
const SAME = 'Keep exactly the same character as the reference image: same species and look, same colors and markings, same eyes, same body size and proportions, same art style, rendering and lighting.'
const STYLE_DEFAULT = 'Keep any art style requested above; if no style is mentioned, make it photorealistic with natural soft studio lighting.'
const POSE_BASE = 'Full body, seen from the side and facing right, standing calmly in a relaxed idle pose. The whole character is visible and centered, feet at the bottom of the frame, filling about 80% of the frame height.'
const GRID = (what, frames) => `Animation sprite sheet: the image shows FOUR separate copies of the character from the reference image, arranged in 2 rows and 2 columns, one character centered in each quarter of the image with clear empty space between them, each about 80% of its quarter's height. ${what} They are four consecutive frames and differ only slightly: ${frames} All four copies have identical size, look, art style and lighting as the reference. Fully transparent background, no grid lines, no borders, no floor, no shadows, no text or numbers.`
const STRICT = 'IMPORTANT: draw exactly four small separate characters, one in each quarter of a 2x2 grid, not one large character. '
// 走路 12 帧：一张图 4 列 3 行，从左到右、从上到下是一个完整的步态周期（右腿一步 6 帧 + 左腿一步 6 帧）
const WALK12 = `Animation sprite sheet: the image shows TWELVE separate copies of the character from the reference image, arranged in a grid of 4 columns and 3 rows, one character centered in each of the 12 equal cells with clear empty space between them, each about 80% of its cell's height. Every copy is walking in side view facing right, at the same size and the same horizontal position within its cell, feet on the same baseline near the bottom of the cell. Reading order is left to right, top to bottom: the 12 copies are 12 evenly spaced consecutive frames of ONE complete, smooth, looping walk cycle, each differing only a little from the previous one. Frames 1-6 are the step of the right leg: 1 = right foot just touching the ground in front, left foot behind; 2 = weight shifting onto the right foot, body slightly lower; 3 = lowest point, left foot lifting; 4 = left leg passing under the body; 5 = body at its highest, left leg swinging forward; 6 = left foot reaching forward. Frames 7-12 are the same with the legs swapped (left foot touching the ground in front at 7), so that frame 12 leads smoothly back into frame 1. Four-legged animals use their natural walking gait with the same rhythm. Head level, arms (if any) swinging opposite to the legs. All twelve copies have identical size, look, art style and lighting as the reference. Fully transparent background, no grid lines, no borders, no floor, no shadows, no text or numbers.`
const STRICT12 = 'IMPORTANT: draw exactly twelve small separate characters in a 4 by 3 grid (4 per row, 3 rows), one per cell, not fewer and not one large character. '

export function basePrompt({ description, photo, parent }) {
  const wish = description.trim()
  if (parent) return `Modify the character in the reference image as follows: ${wish}\nKeep everything that is not mentioned exactly the same: identity, colors, art style, rendering and lighting. ${POSE_BASE} ${TRANSPARENT}`
  if (photo) return `Turn the animal or character in the reference photo into a desktop pet. Keep its exact identity: species, breed, coat or skin colors and markings, eye color, face shape and body proportions.${wish ? `\nRequirements: ${wish}` : ''}\n${wish ? STYLE_DEFAULT : 'Make it photorealistic with natural soft studio lighting.'} ${POSE_BASE} Remove the original background completely. ${TRANSPARENT}`
  return `${wish}\n\nCreate this as a desktop pet character. ${STYLE_DEFAULT} ${POSE_BASE} ${TRANSPARENT}`
}

// 每一步：label、依赖哪张参考图、提示词、是不是宫格动画帧
export const STEPS = {
  base: { label: '设计形象' },
  sleepStill: { label: '睡觉', ref: 'base', prompt: () => `The character is fast asleep, curled up in a cozy ball lying on its belly with eyes fully closed, chin resting on its front paws or arms, tail (if any) wrapped around its body. Peaceful. ${SAME} Side view, facing right. Whole character visible, centered, resting at the bottom of the frame. ${TRANSPARENT}` },
  happy: { label: '开心', ref: 'base', prompt: () => `The character is happy and playful: hopping up with its front paws or arms lifted, tail (if any) held high, ears (if any) perked forward, eyes bright and slightly squinted with joy, mouth slightly open. ${SAME} Side view, facing right. Whole character visible and centered, feet near the bottom of the frame. ${TRANSPARENT}` },
  dance: { label: '跟音乐摇摆', ref: 'base', prompt: () => `The character is grooving to music: sitting upright, body swaying and leaning to one side, head tilted happily, one front paw or arm raised in the air as if dancing, eyes half-closed and content. ${SAME} Whole character visible, centered, sitting at the bottom of the frame. ${TRANSPARENT} No music notes.` },
  drag: { label: '被拎起来', ref: 'base', prompt: () => `The character is being lifted up by an invisible hand from behind its shoulders, hanging in the air: body stretched vertically, all limbs dangling loosely, tail (if any) hanging straight down, eyes wide open looking surprised. Do not show any hand or person. ${SAME} Whole character visible and centered. ${TRANSPARENT}` },
  // 支持任意尺寸的模型先画 12 帧（4×3）；画不对再退回 4 帧（2×2）
  walkGrid: { label: '走路动画', ref: 'base', grid: true, wide: { prompt: () => WALK12, strict: STRICT12, cols: 4, rows: 3, size: '2368x1776' }, prompt: () => GRID('Every copy is walking in side view facing right, at the same size and position within its quarter, feet on the same baseline near the bottom of the quarter.', 'top-left = right front leg forward and left hind leg forward; top-right = legs passing under the body; bottom-left = left front leg forward and right hind leg forward; bottom-right = legs passing under the body again. Head level.') },
  idleGrid: { label: '待机动画', ref: 'base', grid: true, prompt: () => GRID('Every copy stands in the same side-view pose facing right as the reference, feet on the same baseline.', 'top-left = reference pose; top-right = tail (or ears) swung a little and chest slightly fuller as it breathes in; bottom-left = eyes closed in a blink; bottom-right = eyes open, head turned slightly toward the viewer.') },
  sleepGrid: { label: '睡觉动画', ref: 'sleepStill', grid: true, prompt: () => GRID('Every copy is curled up asleep in the same pose as the reference with eyes closed, resting on the same baseline.', 'top-left = reference pose; top-right = back rounded a little higher as it breathes in; bottom-left = back at its highest, one ear slightly twitched; bottom-right = back lowered again, tail tip flicked slightly.') },
  compose: { label: '拼成序列帧' },
}
const GENERATE_ORDER = ['sleepStill', 'happy', 'dance', 'drag', 'walkGrid', 'idleGrid']

// 每个动作：用哪些步骤、在画布上多高（相对待机）、动画帧的顺序和帧率
export const MOTIONS = {
  idle: { label: '待机', steps: ['idleGrid'], ratio: 1, grid: 'idleGrid', still: 'base', order: [1, 1, 1, 2, 2, 1, 1, 3, 1, 1, 1, 4, 4, 1], fps: 4, anchor: 'right' },
  // layouts：宫格是 12 帧（4×3）时的节奏；没有记录的旧记录、或退回了 4 帧时用 order / fps
  // 走路按上半身对齐（模型每格里人的位置不一样，按外框对齐会前后晃）；12 帧时按动作差异自动排成 24 帧/秒的匀速节奏
  walk: { label: '走路', steps: ['walkGrid'], ratio: 0.94, grid: 'walkGrid', still: 'base', order: [1, 2, 3, 4], fps: 6, anchor: 'torso', layouts: { '4x3': { retime: { ticks: 24, seconds: 1 } } } },
  // 睡觉 maxLength：躺着的长度不超过站着时较长的一边（猫团子不受影响，躺下的人不会比站着还长）
  sleep: { label: '睡觉', steps: ['sleepStill', 'sleepGrid'], ratio: 0.62, maxLength: 1, grid: 'sleepGrid', still: 'sleepStill', order: [1, 2, 3, 2, 1, 2, 3, 2, 1, 4], fps: 3, anchor: 'right' },
  happy: { label: '开心', steps: ['happy'], ratio: 1.12, still: 'happy' },
  dance: { label: '跟音乐摇摆', steps: ['dance'], ratio: 1.1, still: 'dance' },
  drag: { label: '被拎起来', steps: ['drag'], ratio: 1.17, still: 'drag' },
}

/** 把底层网络错误翻译成看得懂的话（连接中途断开时 Node 只给一个英文的 terminated）；其他错误（服务商的报错等）原样保留 */
export function friendlyError(error) {
  const message = String(error?.message || error || '').trim()
  const code = error?.cause?.code || error?.code || ''
  if (/(^|：)(terminated|other side closed|socket hang up)$/i.test(message) || /ECONNRESET|UND_ERR_SOCKET|EPIPE/.test(code)) return '和服务商的连接中断了，可以重做这个动作'
  if (/^fetch failed$/i.test(message)) return '连不上服务商，请检查网络或接口地址后重做'
  if (/^(The operation was aborted|This operation was aborted)/i.test(message)) return '请求被中断了，可以重做这个动作'
  return (message || '生成失败').slice(0, 200)
}

// ---------- 请求校验 ----------
function cleanPhoto(value) {
  if (value === undefined || value === null || value === '') return null
  const match = typeof value === 'string' ? value.match(/^data:image\/[\w.+-]+;base64,([A-Za-z0-9+/=\s]+)$/) : null
  if (!match) throw badRequest('照片格式无效')
  const buffer = Buffer.from(match[1], 'base64')
  if (buffer.length > MAX_PHOTO_BYTES) throw badRequest('照片不能超过 20MB')
  if (!sniffImage(buffer)) throw badRequest('照片只支持 PNG、JPG、WebP')
  return buffer
}

/** 接口配置 + 这个模型能不能出透明背景 PNG；不能就直接说明，不发给服务商 */
export function cleanStudioConfig(raw) {
  const config = cleanBase(raw, CONFIG_HINT)
  const problem = checkImageRequest(config.model, { background: 'transparent', outputFormat: 'png', quality: 'high' })
  if (problem) throw badRequest(`${problem}。桌宠需要透明背景，请换用 gpt-image-2.5 / 2.6 系列或 gpt-image-1`)
  return config
}

export function registerPetStudio(app, { petStore, fetchImpl = fetch, directory = join(dataDirectory, 'pet-studio'), timeout = 6 * 60 * 1000 } = {}) {
  const client = createImageClient({ fetchImpl })
  const jobs = new Map() // id → job（内存里的最新状态）
  const controllers = new Map() // 正在跑的任务 → AbortController
  const dir = id => join(directory, id)
  const ready = (async () => {
    await mkdir(directory, { recursive: true })
    for (const name of await readdir(directory).catch(() => [])) {
      if (!ID.test(name)) continue
      try {
        const job = JSON.parse(await readFile(join(dir(name), 'job.json'), 'utf8'))
        // 旧记录里的英文网络错误（terminated 等）换成中文提示
        for (const step of job.steps) if (step.error) step.error = friendlyError(step.error)
        // 后端重启时还在跑的任务已经中断
        if (job.status === 'running') {
          job.status = 'failed'; job.error = '后端重启过，这次生成中断了，可以重做没完成的动作'
          for (const step of job.steps) if (step.status === 'running' || step.status === 'pending') { step.status = 'failed'; step.error = '已中断' }
          await save(job)
        }
        jobs.set(job.id, job)
      } catch {}
    }
  })()

  async function save(job) {
    job.updated = Date.now()
    const path = join(dir(job.id), 'job.json'), temp = `${path}.${randomUUID()}`
    await writeFile(temp, JSON.stringify(job, null, 2))
    await rename(temp, path)
  }

  const publicJob = job => ({
    id: job.id, created: job.created, updated: job.updated, description: job.description, hasPhoto: job.hasPhoto, parentId: job.parentId || null,
    model: job.model, status: job.status, error: job.error || '', applied: job.applied || null,
    steps: job.steps.map(({ key, label, status, warn, error }) => ({ key, label, status, warn: warn || '', error: error || '' })),
    outputs: Object.fromEntries(Object.entries(job.outputs).map(([slot, item]) => [slot, { url: `/api/pet-studio/jobs/${job.id}/files/out-${slot}.png?v=${item.version}`, frames: item.frames, fps: item.fps }])),
    base: job.hasBase ? `/api/pet-studio/jobs/${job.id}/files/base.png?v=${job.baseVersion || 0}` : null,
    photo: job.hasPhoto ? `/api/pet-studio/jobs/${job.id}/files/photo.png` : null,
  })

  async function find(id) {
    await ready
    if (!ID.test(id) || !jobs.has(id)) throw httpError(404, '这条记录不存在')
    return jobs.get(id)
  }

  const running = () => [...jobs.values()].some(job => job.status === 'running')

  // ---------- 调用服务商 ----------
  async function generate(config, prompt, reference, size, signal) {
    const data = await client.request(config, {
      prompt, n: 1, size, quality: 'high', background: 'transparent', outputFormat: 'png',
      references: reference ? [{ buffer: reference, mime: 'image/png', ext: 'png' }] : [],
    }, AbortSignal.any([signal, AbortSignal.timeout(timeout)]))
    const item = data[0]
    let buffer
    if (typeof item?.b64_json === 'string' && item.b64_json) buffer = Buffer.from(item.b64_json, 'base64')
    else if (typeof item?.url === 'string' && item.url) buffer = await client.download(item.url, signal)
    if (!buffer || !sniffImage(buffer)) throw httpError(502, '服务商没有返回可用的图片')
    // 统一存成 PNG（服务商可能给 WebP），后面切帧和当参考图都用它
    return sharp(buffer).png().toBuffer()
  }

  async function runStep(job, key, config, signal) {
    const step = job.steps.find(s => s.key === key), def = STEPS[key]
    Object.assign(step, { status: 'running', error: '', warn: '' })
    await save(job)
    try {
      const sizes = imageModelCaps(config.model).flexibleSize ? { still: '1024x1024', grid: '1536x1536' } : { still: '1024x1024', grid: '1024x1024' }
      if (key === 'base') {
        const reference = job.parentId ? await readFile(join(dir(job.parentId), 'base.png')) : job.hasPhoto ? await readFile(join(dir(job.id), 'photo.png')) : null
        step.prompt = basePrompt({ description: job.description, photo: job.hasPhoto, parent: Boolean(job.parentId) })
        await writeFile(join(dir(job.id), 'base.png'), await generate(config, step.prompt, reference, sizes.still, signal))
        job.hasBase = true; job.baseVersion = Date.now()
      } else {
        const reference = await readFile(join(dir(job.id), def.ref === 'base' ? 'base.png' : `raw-${def.ref}.png`))
        let image = null
        if (!def.grid) {
          step.prompt = def.prompt()
          image = await generate(config, step.prompt, reference, sizes.still, signal)
        } else {
          // 依次尝试：（12 帧 → 更强硬的 12 帧）→ 4 帧 → 更强硬的 4 帧；画成了分开的宫格就停。模型只画了一个大角色或格子数不对时换下一种
          const attempts = []
          if (def.wide && imageModelCaps(config.model).flexibleSize) attempts.push(
            { prompt: def.wide.prompt(), cols: def.wide.cols, rows: def.wide.rows, size: def.wide.size },
            { prompt: def.wide.strict + def.wide.prompt(), cols: def.wide.cols, rows: def.wide.rows, size: def.wide.size })
          attempts.push({ prompt: def.prompt(), cols: 2, rows: 2, size: sizes.grid }, { prompt: STRICT + def.prompt(), cols: 2, rows: 2, size: sizes.grid })
          // 12 帧两次都没画对时只再试一次 4 帧，不然调用次数太多
          const tries = def.wide && attempts.length > 2 ? attempts.slice(0, 3) : attempts
          for (const attempt of tries) {
            step.prompt = attempt.prompt
            const candidate = await generate(config, attempt.prompt, reference, attempt.size, signal)
            if (gridLooksSplit(await loadRaw(candidate), attempt)) { image = candidate; step.layout = { cols: attempt.cols, rows: attempt.rows }; break }
          }
          if (image && tries[0].cols * tries[0].rows > step.layout.cols * step.layout.rows) step.warn = '12 帧没画对，先用 4 帧'
          if (!image) { step.warn = '没画成动画帧，先用静态图代替，可以重做这个动作'; delete step.layout }
        }
        const path = join(dir(job.id), `raw-${key}.png`)
        if (image) await writeFile(path, image)
        else await rm(path, { force: true })
      }
      step.status = 'done'
    } catch (error) {
      step.status = 'failed'
      step.error = signal.aborted ? '已停止' : friendlyError(error)
    }
    await save(job)
    return step.status === 'done'
  }

  async function composeSlot(job, slot) {
    const motion = MOTIONS[slot], folder = dir(job.id)
    const exists = name => readFile(join(folder, name)).then(() => true, () => false)
    const reference = contentBox(await loadRaw(join(folder, 'base.png')))
    if (!reference) throw Error('待机图是空的')
    let result, frames = 1, fps = 8
    if (motion.grid && await exists(`raw-${motion.grid}.png`)) {
      // 宫格是几行几列记在生成那一步里（旧记录没有，就是 2×2）
      const layout = job.steps.find(s => s.key === motion.grid)?.layout || { cols: 2, rows: 2 }
      const timing = motion.layouts?.[`${layout.cols}x${layout.rows}`] || motion
      result = await gridSprite(join(folder, `raw-${motion.grid}.png`), reference, motion.ratio, { ...layout, order: timing.order, retime: timing.retime, anchor: motion.anchor, maxLength: motion.maxLength })
      frames = result.frames; fps = result.fps || timing.fps
    } else {
      const still = motion.still === 'base' ? 'base.png' : `raw-${motion.still}.png`
      if (!await exists(still)) { delete job.outputs[slot]; return }
      result = await stillSprite(join(folder, still), reference, motion.ratio, { maxLength: motion.maxLength })
    }
    await writeFile(join(folder, `out-${slot}.png`), result.buffer)
    // 记下这个动作用到的提示词，换上桌宠时一起存，设置页里能看到
    const used = [...new Set([motion.still === 'base' || slot === 'idle' ? 'base' : null, ...motion.steps])].filter(Boolean)
      .map(key => job.steps.find(s => s.key === key)).filter(step => step?.prompt && step.status === 'done')
    const prompt = used.length > 1 ? used.map(step => `【${step.label}】\n${step.prompt}`).join('\n\n') : used[0]?.prompt || ''
    job.outputs[slot] = { frames, fps, version: Date.now(), prompt, promptNote: `${job.model} · 桌宠工坊${frames > 1 ? ` · ${frames} 帧` : ''}` }
  }

  /**
   * 拼帧：每个动作用到的步骤都结束了就立刻拼好，页面上马上能看到这个动作，不用等全部生成完。
   * waiting 是还没拼的动作；final 为 true 时把剩下的都拼掉（停止、出错时已经生成好的也能先用），并结束“拼成序列帧”这一步。
   */
  async function composeReady(job, waiting, { final = false } = {}) {
    if (!job.hasBase) return
    const step = job.steps.find(s => s.key === 'compose')
    const settled = key => ['done', 'failed'].includes(job.steps.find(s => s.key === key).status)
    for (const slot of [...waiting]) {
      if (!final && !MOTIONS[slot].steps.every(settled)) continue
      waiting.delete(slot)
      try { await composeSlot(job, slot) } catch (error) { step.error = `${MOTIONS[slot].label}：${String(error?.message || error).slice(0, 160)}` }
      await save(job)
    }
    if (final) {
      step.status = step.error ? 'failed' : 'done'
      await save(job)
    }
  }

  /** 并行跑一组步骤（最多 PARALLEL 个同时请求），每做完一步调用 onStep */
  async function runAll(job, keys, config, signal, onStep) {
    const queue = [...keys]
    const worker = async () => {
      while (queue.length && !signal.aborted) {
        const key = queue.shift()
        await runStep(job, key, config, signal)
        await onStep()
      }
    }
    await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, worker))
  }

  async function pipeline(job, config, { keys, slots }) {
    const controller = new AbortController()
    controllers.set(job.id, controller)
    const { signal } = controller
    const waiting = new Set(slots)
    const composeStep = job.steps.find(s => s.key === 'compose')
    Object.assign(composeStep, { status: 'pending', error: '' })
    // 拼帧在多个并行步骤之间排队，避免同时写同一个动作
    let composing = Promise.resolve()
    const onStep = () => (composing = composing.then(() => composeReady(job, waiting)).catch(() => {}))
    try {
      if (keys.includes('base')) {
        if (!await runStep(job, 'base', config, signal)) throw Error(job.steps.find(s => s.key === 'base').error || '设计形象失败')
      }
      const parallel = keys.filter(key => key !== 'base' && key !== 'sleepGrid')
      // 睡觉动画要等睡觉静态图，放到它后面
      await runAll(job, parallel, config, signal, onStep)
      if (keys.includes('sleepGrid') && !signal.aborted) {
        const still = job.steps.find(s => s.key === 'sleepStill')
        if (still.status === 'done') await runStep(job, 'sleepGrid', config, signal)
        else Object.assign(job.steps.find(s => s.key === 'sleepGrid'), { status: 'failed', error: '睡觉姿势没生成出来' })
      }
      await composing
      if (signal.aborted) throw Error('已停止')
      composeStep.status = 'running'
      await composeReady(job, waiting, { final: true })
      const failed = job.steps.filter(s => s.status === 'failed')
      job.status = failed.length ? 'partial' : 'done'
      job.error = failed.length ? `${failed.map(s => s.label).join('、')}没有生成成功，可以单独重做` : ''
    } catch (error) {
      const status = signal.aborted ? 'cancelled' : 'failed'
      const message = signal.aborted ? '已停止' : String(error?.message || error).slice(0, 200)
      for (const step of job.steps) if (step.status === 'pending' || step.status === 'running') { step.status = 'failed'; step.error = signal.aborted ? '已停止' : '没有执行' }
      // 停止前已经生成好的动作照样拼出来，可以先用（拼完再改状态，前端看到结束时图已经在了）
      await composing
      await composeReady(job, waiting, { final: true }).catch(() => {})
      Object.assign(job, { status, error: message })
    } finally {
      controllers.delete(job.id)
      await save(job)
    }
  }

  async function prune() {
    const old = [...jobs.values()].sort((a, b) => b.created - a.created).slice(HISTORY)
    for (const job of old) { jobs.delete(job.id); await rm(dir(job.id), { recursive: true, force: true }) }
  }

  const fail = (reply, error) => reply.code(error.statusCode || 500).send({ error: error.message || '操作失败' })

  app.get('/api/pet-studio/jobs', async () => {
    await ready
    return { items: [...jobs.values()].sort((a, b) => a.created - b.created).map(publicJob) }
  })

  app.get('/api/pet-studio/jobs/:id', async (req, reply) => {
    try { return publicJob(await find(req.params.id)) } catch (error) { return fail(reply, error) }
  })

  app.post('/api/pet-studio/jobs', { bodyLimit: 30 * 1024 * 1024 }, async (req, reply) => {
    await ready
    let config, photo, description, parent = null
    try {
      config = cleanStudioConfig(req.body?.config)
      description = typeof req.body?.description === 'string' ? req.body.description.trim() : ''
      if (description.length > MAX_DESCRIPTION) throw badRequest(`描述不能超过 ${MAX_DESCRIPTION} 字`)
      photo = cleanPhoto(req.body?.photo)
      if (req.body?.parentId) {
        parent = await find(String(req.body.parentId)).catch(() => { throw badRequest('要修改的那一只已经不在了') })
        if (!parent.hasBase) throw badRequest('那一只还没有生成出形象，没法在它基础上修改')
        if (photo) throw badRequest('在上一只基础上修改时不能再附照片')
        if (!description) throw badRequest('说一下想怎么改')
      }
      if (!description && !photo) throw badRequest('说一下想要什么样的桌宠，或者附一张照片')
      if (running()) throw httpError(429, '上一只还在生成，等它完成或先停止')
    } catch (error) { return fail(reply, error) }
    const job = {
      id: randomUUID(), created: Date.now(), description, hasPhoto: Boolean(photo), parentId: parent?.id || null, model: config.model,
      status: 'running', error: '', applied: null, hasBase: false, outputs: {},
      steps: Object.entries(STEPS).map(([key, def]) => ({ key, label: def.label, status: 'pending', warn: '', error: '', prompt: '' })),
    }
    await mkdir(dir(job.id), { recursive: true })
    if (photo) {
      // 转正方向、缩到 1536 以内，统一成 PNG 当参考图
      await writeFile(join(dir(job.id), 'photo.png'), await sharp(photo).rotate().resize(1536, 1536, { fit: 'inside', withoutEnlargement: true }).png().toBuffer())
    }
    jobs.set(job.id, job)
    await save(job)
    await prune()
    pipeline(job, config, { keys: ['base', ...GENERATE_ORDER, 'sleepGrid'], slots: Object.keys(MOTIONS) }).catch(error => app.log.error(error))
    return reply.code(202).send(publicJob(job))
  })

  app.post('/api/pet-studio/jobs/:id/redo', async (req, reply) => {
    let job, config, motion
    try {
      job = await find(req.params.id)
      config = cleanStudioConfig(req.body?.config)
      motion = MOTIONS[req.body?.slot]
      if (!motion) throw badRequest('没有这个动作')
      if (!job.hasBase) throw badRequest('这一只还没有生成出形象，请重新发一次')
      if (running()) throw httpError(429, '还有一只在生成，等它完成或先停止')
    } catch (error) { return fail(reply, error) }
    for (const key of motion.steps) Object.assign(job.steps.find(s => s.key === key), { status: 'pending', warn: '', error: '' })
    Object.assign(job, { status: 'running', error: '', model: config.model })
    await save(job)
    pipeline(job, config, { keys: motion.steps, slots: [req.body.slot] }).catch(error => app.log.error(error))
    return reply.code(202).send(publicJob(job))
  })

  app.post('/api/pet-studio/jobs/:id/compose', async (req, reply) => {
    try {
      const job = await find(req.params.id)
      if (job.status === 'running') throw httpError(409, '还在生成，等完成后再重新拼帧')
      if (!job.hasBase) throw badRequest('这一只还没有生成出形象')
      for (const slot of Object.keys(MOTIONS)) await composeSlot(job, slot)
      await save(job)
      return publicJob(job)
    } catch (error) { return fail(reply, error) }
  })

  app.post('/api/pet-studio/jobs/:id/apply', async (req, reply) => {
    try {
      const job = await find(req.params.id)
      if (job.status === 'running') throw httpError(409, '还在生成，等完成后再换上')
      if (!job.outputs.idle) throw badRequest('这一只还没有可用的待机图')
      let manifest
      for (const slot of Object.keys(MOTIONS)) {
        const item = job.outputs[slot]
        // 没生成出来的动作清掉，桌宠会用待机图代替，不会混着上一只的图
        if (!item) { manifest = await petStore.remove(slot); continue }
        manifest = await petStore.put(slot, await readFile(join(dir(job.id), `out-${slot}.png`)), { frames: item.frames, fps: item.fps, prompt: item.prompt, promptNote: item.promptNote })
      }
      for (const other of jobs.values()) if (other.applied && other.id !== job.id) { other.applied = null; await save(other) }
      job.applied = Date.now()
      await save(job)
      return { pet: publicManifest(manifest), job: publicJob(job) }
    } catch (error) { return fail(reply, error) }
  })

  app.delete('/api/pet-studio/jobs/:id', async (req, reply) => {
    try {
      const job = await find(req.params.id)
      if (job.status === 'running') { controllers.get(job.id)?.abort('cancelled'); return { ok: true, stopped: true } }
      jobs.delete(job.id)
      await rm(dir(job.id), { recursive: true, force: true })
      return { ok: true }
    } catch (error) { return fail(reply, error) }
  })

  app.get('/api/pet-studio/jobs/:id/files/:name', async (req, reply) => {
    try {
      const job = await find(req.params.id)
      if (!FILE.test(req.params.name)) throw httpError(404, '文件不存在')
      return sendFile(req, reply, join(dir(job.id), req.params.name), { type: 'image/png', downloadName: req.params.name, headers: { 'Cache-Control': 'private, max-age=31536000, immutable' } })
    } catch (error) { return fail(reply, error) }
  })

  return { ready }
}
