// 桌宠素材：每个动作（待机、走路、睡觉……）一张图，存在 <数据目录>/pet/ 下。
// 图可以是 GIF / APNG / WebP 动图，也可以是横向排开的序列帧（frames > 1 时按帧数切开、按 fps 播放）。
// 清单 manifest.json 记每个动作的文件名、帧数、帧率和版本号；版本号变了桌宠窗口就重新加载图片。
// 素材是用 AI 生成的话，还可以记下生成用的提示词（prompt）和一句来源说明（promptNote），在设置页里展示。
import { mkdir, readFile, rm, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import multipart from '@fastify/multipart'
import { sendFile, sniffResult } from './send-file.js'
import { dataDirectory } from './app-paths.js'

export const PET_SLOTS = ['idle', 'walk', 'sleep', 'happy', 'dance', 'drag']
export const PET_MAX_BYTES = 10 * 1024 ** 2
const FORMATS = new Set(['image/png', 'image/gif', 'image/webp', 'image/jpeg'])

export const PET_PROMPT_MAX = 4000
export const PET_NOTE_MAX = 200
/** 提示词和来源说明：去掉控制字符（保留换行），限长；不是字符串就当没有 */
const cleanText = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim().slice(0, max) : ''

const clampInt = (value, min, max, fallback) => {
  const n = Math.round(Number(value))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

/** 只保留认识的动作和字段，数值夹在合理范围内 */
export function normalizeManifest(raw) {
  const slots = {}
  for (const slot of PET_SLOTS) {
    const item = raw?.slots?.[slot]
    if (!item || typeof item.file !== 'string' || !/^[a-z]+\.(png|gif|webp|jpg)$/.test(item.file)) continue
    slots[slot] = {
      file: item.file,
      mime: FORMATS.has(item.mime) ? item.mime : 'image/png',
      frames: clampInt(item.frames, 1, 60, 1),
      fps: clampInt(item.fps, 1, 30, 8),
      version: clampInt(item.version, 0, Number.MAX_SAFE_INTEGER, 0),
    }
    const prompt = cleanText(item.prompt, PET_PROMPT_MAX), promptNote = cleanText(item.promptNote, PET_NOTE_MAX)
    if (prompt) slots[slot].prompt = prompt
    if (prompt && promptNote) slots[slot].promptNote = promptNote
  }
  return { slots }
}

export function createPetStore(directory) {
  const manifestPath = join(directory, 'manifest.json')
  async function load() {
    try { return normalizeManifest(JSON.parse(await readFile(manifestPath, 'utf8'))) } catch { return { slots: {} } }
  }
  async function save(manifest) {
    await mkdir(directory, { recursive: true })
    const temp = manifestPath + '.' + randomUUID()
    await writeFile(temp, JSON.stringify(manifest, null, 2))
    await rename(temp, manifestPath)
    return manifest
  }
  return {
    directory,
    load,
    // 换了图就换了内容：旧的提示词不再对应，除非这次一起传了新的
    async put(slot, buffer, { frames, fps, prompt, promptNote } = {}) {
      const kind = sniffResult(buffer)
      if (!kind || !FORMATS.has(kind.mime)) throw Object.assign(Error('只支持 PNG、GIF、WebP、JPEG 图片'), { statusCode: 400 })
      const manifest = await load()
      const previous = manifest.slots[slot]
      const file = `${slot}.${kind.ext}`
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, file), buffer)
      if (previous && previous.file !== file) await rm(join(directory, previous.file), { force: true })
      manifest.slots[slot] = {
        file, mime: kind.mime,
        frames: clampInt(frames ?? previous?.frames, 1, 60, 1),
        fps: clampInt(fps ?? previous?.fps, 1, 30, 8),
        version: Date.now(),
      }
      return save(normalizeManifest({ slots: { ...manifest.slots, [slot]: { ...manifest.slots[slot], prompt, promptNote } } }))
    },
    async update(slot, { frames, fps, prompt, promptNote }) {
      const manifest = await load()
      const item = manifest.slots[slot]
      if (!item) throw Object.assign(Error('这个动作还没有素材'), { statusCode: 404 })
      const next = { ...item, frames: clampInt(frames ?? item.frames, 1, 60, 1), fps: clampInt(fps ?? item.fps, 1, 30, 8) }
      // 只改提示词时不换版本号，桌宠窗口不用重新加载图片
      if (next.frames !== item.frames || next.fps !== item.fps) next.version = Date.now()
      if (prompt !== undefined) { next.prompt = prompt; next.promptNote = promptNote ?? item.promptNote }
      else if (promptNote !== undefined) next.promptNote = promptNote
      return save(normalizeManifest({ slots: { ...manifest.slots, [slot]: next } }))
    },
    async remove(slot) {
      const manifest = await load()
      const item = manifest.slots[slot]
      if (!item) return manifest
      await rm(join(directory, item.file), { force: true })
      delete manifest.slots[slot]
      return save(manifest)
    },
  }
}

/** 给前端的清单：带上图片地址（地址里有版本号，换图后浏览器不会用旧缓存） */
export function publicManifest(manifest) {
  return {
    slots: Object.fromEntries(Object.entries(manifest.slots).map(([slot, item]) => [slot, {
      url: `/api/pet/files/${slot}?v=${item.version}`, frames: item.frames, fps: item.fps, version: item.version,
      ...(item.prompt ? { prompt: item.prompt, promptNote: item.promptNote || '' } : {}),
    }])),
  }
}

export function registerPet(app, { directory = join(dataDirectory, 'pet') } = {}) {
  const store = createPetStore(directory)
  const slotOf = (req, reply) => {
    const slot = req.params.slot
    if (PET_SLOTS.includes(slot)) return slot
    reply.code(404).send({ error: '没有这个动作' })
    return null
  }
  const fail = (reply, error) => reply.code(error.statusCode || 500).send({ error: error.message })
  app.register(async routes => {
    await routes.register(multipart, { limits: { fileSize: PET_MAX_BYTES, files: 1, fields: 6, parts: 7 } })
    routes.get('/api/pet', async () => publicManifest(await store.load()))
    routes.get('/api/pet/files/:slot', async (req, reply) => {
      const slot = slotOf(req, reply)
      if (!slot) return
      const item = (await store.load()).slots[slot]
      if (!item) return reply.code(404).send({ error: '这个动作还没有素材' })
      return sendFile(req, reply, join(directory, item.file), { type: item.mime, downloadName: item.file, headers: { 'Cache-Control': 'private, max-age=31536000, immutable' } })
    })
    routes.put('/api/pet/slots/:slot', async (req, reply) => {
      const slot = slotOf(req, reply)
      if (!slot) return
      const part = await req.file().catch(() => null)
      if (!part) return reply.code(400).send({ error: '请选择一张图片' })
      try {
        const buffer = await part.toBuffer()
        if (part.file.truncated) return reply.code(413).send({ error: '图片不能超过 10MB' })
        const fields = Object.fromEntries(Object.entries(part.fields).filter(([, field]) => field?.type === 'field').map(([name, field]) => [name, field.value]))
        return publicManifest(await store.put(slot, buffer, { frames: fields.frames, fps: fields.fps, prompt: fields.prompt, promptNote: fields.promptNote }))
      } catch (error) {
        if (error.code === 'FST_REQ_FILE_TOO_LARGE') return reply.code(413).send({ error: '图片不能超过 10MB' })
        return fail(reply, error)
      }
    })
    routes.patch('/api/pet/slots/:slot', async (req, reply) => {
      const slot = slotOf(req, reply)
      if (!slot) return
      try { return publicManifest(await store.update(slot, req.body || {})) } catch (error) { return fail(reply, error) }
    })
    routes.delete('/api/pet/slots/:slot', async (req, reply) => {
      const slot = slotOf(req, reply)
      if (!slot) return
      try { return publicManifest(await store.remove(slot)) } catch (error) { return fail(reply, error) }
    })
  })
  return store
}
