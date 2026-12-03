// 语音转文字：FFmpeg 抽出 16k 单声道音频 → server/python/asr_transcribe.py（SeACo-Paraformer ONNX）。
// 任务在后台运行，前端轮询进度；同一时间只跑一个转写（模型占内存约 1–2GB）。
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync, createReadStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { asrPaths, findEngine } from './conversion-catalog.js'
import { libraryPath } from './library-storage.js'
import { dataDirectory } from './app-paths.js'
import { correctLines } from './transcript-correct.js'

const script = join(import.meta.dirname, '../python/asr_transcribe.py')
const MAX_SECONDS = 3 * 3600
const failure = (statusCode, message) => Object.assign(new Error(message), { statusCode })

// 字幕与文本导出，前后端共用同一套格式
const stamp = (ms, sep) => { const t = Math.max(0, Math.round(ms)), h = Math.floor(t / 3600000), m = Math.floor(t / 60000) % 60, s = Math.floor(t / 1000) % 60; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${sep}${String(t % 1000).padStart(3, '0')}` }
const speakerNameMap = speakers => new Map((speakers || []).map(s => [s.id, s.name || s.id]))
export function toSrt(lines, speakers) {
  const names = speakerNameMap(speakers)
  return lines.map((line, i) => {
    const prefix = line.speaker ? `[${names.get(line.speaker) || line.speaker}] ` : ''
    return `${i + 1}\n${stamp(line.start, ',')} --> ${stamp(line.end, ',')}\n${prefix}${line.text}\n`
  }).join('\n')
}
export function toText(lines, speakers) {
  if (!lines.some(line => line.speaker)) return lines.map(line => line.text).join('').replace(/([。？！])/g, '$1\n').trim() + '\n'
  const names = speakerNameMap(speakers)
  const turns = []
  for (const line of lines) {
    const spk = line.speaker || ''
    if (!turns.length || turns[turns.length - 1].speaker !== spk) turns.push({ speaker: spk, text: line.text })
    else turns[turns.length - 1].text += line.text
  }
  return turns.map(t => `${t.speaker ? (names.get(t.speaker) || t.speaker) + '：' : ''}${t.text}`).join('\n\n').trim() + '\n'
}

// 从标题、话题标签里挑热词：#话题、书名号里的词、较长的中文词组
export function hotwordsFromTitle(title = '') {
  const words = new Set()
  for (const m of String(title).matchAll(/#([^#\s@]{2,12})/g)) words.add(m[1])
  for (const m of String(title).matchAll(/[《【「]([^》】」]{2,12})[》】」]/g)) words.add(m[1])
  return [...words].slice(0, 10).join(' ')
}

// -progress 把已处理时长写到 stdout，配合 stderr 里的 Duration 算出提取进度（远程视频要边下边抽，可能较慢）
function extractAudio(ffmpeg, input, output, headers, job) {
  const args = ['-v', 'info', '-nostats', '-progress', 'pipe:1', '-y']
  if (headers) args.push('-headers', headers)
  args.push('-i', input, '-t', String(MAX_SECONDS), '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', output)
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { windowsHide: true })
    let err = '', duration = 0
    const timer = setTimeout(() => child.kill(), 20 * 60 * 1000)
    job.cancel = () => child.kill()
    child.stderr.on('data', chunk => {
      err = (err + chunk).slice(-16 * 1024)
      const m = !duration && err.match(/Duration: (\d+):(\d+):([\d.]+)/)
      if (m) duration = (+m[1] * 3600 + +m[2] * 60 + +m[3]) * 1000
    })
    child.stdout.on('data', chunk => {
      const m = [...String(chunk).matchAll(/out_time_us=(\d+)/g)].pop()
      if (m && duration) job.extract = Math.min(1, Number(m[1]) / 1000 / duration)
    })
    child.on('error', error => { clearTimeout(timer); reject(failure(500, '无法启动 FFmpeg：' + error.message)) })
    child.on('close', code => {
      clearTimeout(timer)
      if (code === 0) return resolve()
      if (job.status === 'cancelled') return reject(failure(499, '已取消'))
      const lines = err.trim().split('\n').filter(line => /error|invalid|failed|not/i.test(line))
      reject(failure(422, /does not contain any stream|Output file #0 does not contain|matches no streams/i.test(err) ? '这个文件没有音轨' : '读取音频失败：' + (lines.pop() || `退出码 ${code}`)))
    })
  })
}

// 提取音频：优先直接拷贝原视频里的音轨（不重新编码，快、不损音质），封装成 m4a；
// 音轨不是 AAC 等能直接放进 m4a 的格式时，退回重新编码成 AAC。远程素材边下边抽，可能较慢。
function runFfmpeg(ffmpeg, args, { timeout = 10 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-v', 'error', '-nostdin', '-y', ...args], { windowsHide: true })
    let err = ''
    const timer = setTimeout(() => child.kill(), timeout)
    child.stderr.on('data', chunk => { err = (err + chunk).slice(-8 * 1024) })
    child.on('error', error => { clearTimeout(timer); reject(failure(500, '无法启动 FFmpeg：' + error.message)) })
    child.on('close', code => {
      clearTimeout(timer)
      if (code === 0) return resolve()
      reject(Object.assign(failure(422, /does not contain any stream|Output file #0 does not contain|matches no streams|Stream map .* matches no streams/i.test(err) ? '这个文件没有音轨' : '提取音频失败：' + (err.trim().split('\n').pop() || `退出码 ${code}`)), { noAudio: /does not contain any stream|Output file #0 does not contain|matches no streams/i.test(err) }))
    })
  })
}
export async function extractAudioFile(ffmpeg, from, output) {
  const input = [...(from.headers ? ['-headers', from.headers] : []), '-i', from.input, '-t', String(MAX_SECONDS), '-vn']
  try { await runFfmpeg(ffmpeg, [...input, '-c:a', 'copy', '-movflags', '+faststart', output]) }
  catch (error) {
    if (error.noAudio || error.message === '这个文件没有音轨') throw error
    await runFfmpeg(ffmpeg, [...input, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', output])
  }
}

// 提取字幕完成后，把结果存进这个视频所在的解析历史记录（按“记录 + 第几个视频”）；没有历史记录或表不存在时静默跳过
export function saveTranscriptToHistory(db, asset, job) {
  const history = db.prepare('SELECT id, snapshot FROM parse_history WHERE id=?').get(asset.history_id)
  if (!history) return null
  const index = Math.max(0, (JSON.parse(history.snapshot).videos || []).indexOf(asset.url))
  db.prepare(`INSERT INTO parse_transcripts (history_id, video_index, data, hotwords, seconds, created) VALUES (?,?,?,?,?,?)
    ON CONFLICT(history_id, video_index) DO UPDATE SET data=excluded.data, hotwords=excluded.hotwords, seconds=excluded.seconds, created=excluded.created`)
    .run(history.id, index, JSON.stringify(job.result), job.hotwords || '', job.seconds || 0, Date.now())
  return { historyId: history.id, index }
}

function runModel(python, models, wav, hotwords, job, { diarize = false, speakers = 0 } = {}) {
  return new Promise((resolve, reject) => {
    // 注意：python -I 会忽略 PYTHONIOENCODING / PYTHONUTF8 环境变量，必须通过命令行 -X utf8 强制整个进程（含 stdout 与第三方库 open()）使用 UTF-8，避免 Windows 上输出 GBK 导致中文乱码
    const args = ['-I', '-X', 'utf8', script, models, wav, hotwords]
    if (diarize) {
      args.push('--diarize')
      if (speakers > 0) args.push('--speakers', String(speakers))
    }
    const child = spawn(python, args, { windowsHide: true, env: { ...process.env, OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || '4' } })
    const outChunks = []
    let err = ''
    child.stdout.on('data', chunk => { outChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)) })
    child.stderr.on('data', chunk => {
      err += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      for (const m of String(chunk).matchAll(/PROGRESS (\d+) (\d+)/g)) Object.assign(job, { done: Number(m[1]), total: Number(m[2]) })
      if (err.length > 64 * 1024) err = err.slice(-32 * 1024)
    })
    job.cancel = () => child.kill()
    child.on('error', error => reject(failure(500, '无法启动转写引擎：' + error.message)))
    child.on('close', code => {
      if (job.status === 'cancelled') return reject(failure(499, '已取消'))
      if (code !== 0) return reject(failure(500, '转写失败：' + (err.trim().split('\n').filter(line => !line.startsWith('PROGRESS')).pop() || `退出码 ${code}`)))
      try { resolve(JSON.parse(Buffer.concat(outChunks).toString('utf8'))) } catch { reject(failure(500, '转写结果无法解析')) }
    })
  })
}

export function registerTranscribe(app, db, { libraryDirectory = join(dataDirectory, 'library'), fetchImpl = fetch } = {}) {
  const jobs = new Map()
  let running = 0
  const libraryGet = id => db.prepare('SELECT * FROM library_items WHERE id=?').get(id)

  // 把请求里的来源解析成 FFmpeg 能读的输入
  function source(body) {
    if (body?.mediaId) {
      const asset = db.prepare('SELECT * FROM parse_media WHERE id=?').get(String(body.mediaId))
      if (!asset) throw failure(404, '素材已失效，请重新解析')
      if (asset.path && existsSync(asset.path)) return { input: asset.path, asset }
      return { input: asset.url, headers: `User-Agent: Mozilla/5.0\r\nReferer: ${asset.referer}\r\n`, asset }
    }
    if (body?.libraryId) {
      const item = libraryGet(String(body.libraryId))
      if (!item || item.kind !== 'file') throw failure(404, '资料不存在')
      const path = libraryPath(libraryDirectory, item, libraryGet)
      if (!existsSync(path)) throw failure(404, '资料文件丢失')
      return { input: path }
    }
    throw failure(400, '请指定要转写的视频或音频')
  }

  const hasDiarize = () => existsSync(join(asrPaths().models, 'speaker', 'campplus.onnx'))

  app.get('/api/transcribe/status', () => ({ available: !!findEngine('asr') && !!findEngine('ffmpeg'), asr: !!findEngine('asr'), ffmpeg: !!findEngine('ffmpeg'), diarize: !!findEngine('asr') && hasDiarize(), running }))

  app.post('/api/transcribe', (req, reply) => {
    const python = findEngine('asr'), ffmpeg = findEngine('ffmpeg')
    if (!python) return reply.code(503).send({ error: '语音转文字引擎未安装，请在“设置 → 转换引擎”中导入 asr 引擎包', engine: 'asr' })
    if (!ffmpeg) return reply.code(503).send({ error: '需要音视频处理引擎（FFmpeg）来提取音频', engine: 'media' })
    const diarize = Boolean(req.body?.diarize)
    const speakers = Math.max(0, Math.min(12, Math.floor(Number(req.body?.speakers) || 0)))
    if (diarize && !hasDiarize()) return reply.code(503).send({ error: '当前语音引擎包不含说话人分离模型（speaker/campplus.onnx），请更新 asr 引擎包', engine: 'asr' })
    if (running) return reply.code(429).send({ error: '正在转写另一个文件，请稍后再试' })
    let from
    try { from = source(req.body) } catch (error) { return reply.code(error.statusCode || 400).send({ error: error.message }) }
    const hotwords = String(req.body?.hotwords || '').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 20).join(' ')
    const id = randomUUID(), job = { id, status: 'running', stage: from.headers ? '下载并提取音频' : '提取音频', extract: 0, done: 0, total: 0, started: Date.now(), hotwords, diarize, title: String(req.body?.title || '').slice(0, 80) }
    jobs.set(id, job)
    running++
    ;(async () => {
      const dir = await mkdtemp(join(tmpdir(), 'workbench-asr-'))
      try {
        const wav = join(dir, 'audio.wav')
        await extractAudio(ffmpeg, from.input, wav, from.headers, job)
        job.extract = 1
        if (job.status === 'cancelled') throw failure(499, '已取消')
        job.stage = diarize ? '识别语音与说话人' : '识别语音'
        const result = await runModel(python, asrPaths().models, wav, hotwords, job, { diarize, speakers })
        Object.assign(job, { status: 'done', stage: '完成', result, seconds: (Date.now() - job.started) / 1000 })
        // 自动存进解析历史：存不上（比如记录已被删除）不影响这次转写结果
        if (from.asset) { try { job.savedTo = saveTranscriptToHistory(db, from.asset, job) || undefined } catch {} }
      } catch (error) {
        if (job.status !== 'cancelled') Object.assign(job, { status: 'failed', stage: '转写失败', error: error.message })
      } finally {
        running--
        delete job.cancel
        await rm(dir, { recursive: true, force: true }).catch(() => {})
        setTimeout(() => jobs.delete(id), 3600000).unref()
      }
    })()
    return reply.code(202).send({ id })
  })

  app.get('/api/transcribe/:id', (req, reply) => {
    const job = jobs.get(req.params.id)
    if (!job) return reply.code(404).send({ error: '任务不存在或服务已重启，请重新转写' })
    const { cancel, ...data } = job
    return data
  })

  app.delete('/api/transcribe/:id', (req, reply) => {
    const job = jobs.get(req.params.id)
    if (!job) return reply.code(404).send({ error: '任务不存在' })
    if (job.status === 'running') { job.status = 'cancelled'; job.stage = '已取消'; job.cancel?.() }
    return { ok: true }
  })

  function sendExport(reply, result, query) {
    const format = query.format === 'txt' ? 'txt' : 'srt'
    const name = String(query.name || 'transcript').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 80) || 'transcript'
    reply.header('Content-Type', format === 'srt' ? 'application/x-subrip; charset=utf-8' : 'text/plain; charset=utf-8')
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name + '.' + format)}`)
    return (format === 'srt' ? toSrt : toText)(result.lines, result.speakers)
  }
  app.get('/api/transcribe/:id/export', (req, reply) => {
    const job = jobs.get(req.params.id)
    if (!job?.result) return reply.code(404).send({ error: '转写结果不存在' })
    return sendExport(reply, job.result, req.query)
  })

  // 已保存在解析历史里的字幕：格式和转写任务一样，前端可以直接当作“已完成的任务”显示
  function savedTranscript(historyId, index) {
    try { return db.prepare('SELECT data, hotwords, seconds, created FROM parse_transcripts WHERE history_id=? AND video_index=?').get(Number(historyId), Number(index)) } catch { return null }
  }
  app.get('/api/transcribe/saved/:historyId/:index', (req, reply) => {
    const saved = savedTranscript(req.params.historyId, req.params.index)
    if (!saved) return reply.code(404).send({ error: '这个视频还没有保存的字幕' })
    return { id: null, status: 'done', stage: '完成', result: JSON.parse(saved.data), hotwords: saved.hotwords, seconds: saved.seconds, created: saved.created, savedTo: { historyId: Number(req.params.historyId), index: Number(req.params.index) } }
  })
  app.get('/api/transcribe/saved/:historyId/:index/export', (req, reply) => {
    const saved = savedTranscript(req.params.historyId, req.params.index)
    if (!saved) return reply.code(404).send({ error: '转写结果不存在' })
    return sendExport(reply, JSON.parse(saved.data), req.query)
  })

  // AI 纠错：用大模型纠正字幕里的同音字、专有名词等。结果替换 result.lines（时间轴不变），识别的原文留在 result.rawLines，可随时还原。
  // 纠错的对象是转写任务（jobId）和/或已保存在解析历史里的字幕（historyId + index），有哪个就更新哪个，导出和重新打开才都是纠错后的文字。
  let correcting = false
  app.post('/api/transcribe/correct', { bodyLimit: 64 * 1024 }, async (req, reply) => {
    const body = req.body || {}
    const job = body.jobId ? jobs.get(String(body.jobId)) : null
    const saved = body.historyId != null && body.index != null ? savedTranscript(body.historyId, body.index) : null
    const current = job?.status === 'done' && job.result ? job.result : saved ? JSON.parse(saved.data) : null
    if (!current) return reply.code(404).send({ error: '转写结果不存在或已过期，请重新提取字幕' })
    const joined = lines => lines.map(line => line.text).join('')
    const store = result => {
      if (job?.status === 'done' && job.result) job.result = result
      if (saved) db.prepare('UPDATE parse_transcripts SET data=? WHERE history_id=? AND video_index=?').run(JSON.stringify(result), Number(body.historyId), Number(body.index))
      return reply.send({ result })
    }
    if (body.revert) {
      if (!current.rawLines) return store(current)
      const { rawLines, corrected, ...rest } = current
      return store({ ...rest, lines: rawLines, text: joined(rawLines) })
    }
    if (correcting) return reply.code(429).send({ error: '正在纠错另一份字幕，请稍后再试' })
    correcting = true
    const controller = new AbortController()
    reply.raw.on('close', () => { if (!reply.raw.writableEnded) controller.abort() })
    try {
      const original = current.rawLines || current.lines
      const title = typeof body.title === 'string' ? body.title.slice(0, 200) : ''
      const { lines, changed } = await correctLines(body.config, original, { title, hotwords: job?.hotwords || saved?.hotwords || '', fetchImpl, signal: controller.signal })
      return store({ ...current, lines, rawLines: original, text: joined(lines), corrected: { model: String(body.config?.model || '').slice(0, 100), changed, at: Date.now() } })
    } catch (error) {
      return reply.code(error.statusCode || 500).send({ error: error.message })
    } finally { correcting = false }
  })

  // 说话人重命名：把“说话人 1 / 说话人 2”改成“主持人 / 嘉宾”等，同步更新内存任务和已保存的历史记录
  app.post('/api/transcribe/speakers', { bodyLimit: 16 * 1024 }, (req, reply) => {
    const body = req.body || {}
    const job = body.jobId ? jobs.get(String(body.jobId)) : null
    const saved = body.historyId != null && body.index != null ? savedTranscript(body.historyId, body.index) : null
    const current = job?.status === 'done' && job.result ? job.result : saved ? JSON.parse(saved.data) : null
    if (!current?.speakers?.length) return reply.code(404).send({ error: '转写结果不包含说话人信息' })
    const incoming = new Map((Array.isArray(body.speakers) ? body.speakers : []).map(s => [String(s?.id || ''), String(s?.name || '').trim().slice(0, 24)]))
    const speakers = current.speakers.map(s => ({ id: s.id, name: incoming.get(s.id) || s.name }))
    const next = { ...current, speakers }
    if (job?.status === 'done' && job.result) job.result = next
    if (saved) db.prepare('UPDATE parse_transcripts SET data=? WHERE history_id=? AND video_index=?').run(JSON.stringify(next), Number(body.historyId), Number(body.index))
    return reply.send({ result: next })
  })

  // 提取音频：把视频里的音轨抽成 m4a 文件下载（不转文字，不占用转写引擎）
  let extracting = 0
  app.post('/api/extract-audio', async (req, reply) => {
    const ffmpeg = findEngine('ffmpeg')
    if (!ffmpeg) return reply.code(503).send({ error: '需要音视频处理引擎（FFmpeg）来提取音频，请在“设置 → 转换引擎”中导入 media 引擎包', engine: 'media' })
    if (extracting >= 2) return reply.code(429).send({ error: '正在提取其他音频，请稍后再试' })
    let from
    try { from = source(req.body) } catch (error) { return reply.code(error.statusCode || 400).send({ error: error.message }) }
    const name = String(req.body?.name || 'audio').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 80).trim() || 'audio'
    extracting++
    const dir = await mkdtemp(join(tmpdir(), 'workbench-audio-'))
    const cleanup = () => rm(dir, { recursive: true, force: true }).catch(() => {})
    try {
      const output = join(dir, 'audio.m4a')
      await extractAudioFile(ffmpeg, from, output)
      const stream = createReadStream(output)
      stream.on('close', cleanup)
      reply.header('Content-Type', 'audio/mp4')
      reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name + '.m4a')}`)
      reply.header('Cache-Control', 'no-store')
      return reply.send(stream)
    } catch (error) {
      await cleanup()
      return reply.code(error.statusCode || 500).send({ error: error.message })
    } finally { extracting-- }
  })
}
