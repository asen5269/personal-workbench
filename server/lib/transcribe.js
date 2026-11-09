// 语音转文字：FFmpeg 抽出 16k 单声道音频 → server/python/asr_transcribe.py（SeACo-Paraformer ONNX）。
// 任务在后台运行，前端轮询进度；同一时间只跑一个转写（模型占内存约 1–2GB）。
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { asrPaths, findEngine } from './conversion-catalog.js'
import { libraryPath } from './library-storage.js'
import { dataDirectory } from './app-paths.js'

const script = join(import.meta.dirname, '../python/asr_transcribe.py')
const MAX_SECONDS = 3 * 3600
const failure = (statusCode, message) => Object.assign(new Error(message), { statusCode })

// 字幕与文本导出，前后端共用同一套格式
const stamp = (ms, sep) => { const t = Math.max(0, Math.round(ms)), h = Math.floor(t / 3600000), m = Math.floor(t / 60000) % 60, s = Math.floor(t / 1000) % 60; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${sep}${String(t % 1000).padStart(3, '0')}` }
export function toSrt(lines) { return lines.map((line, i) => `${i + 1}\n${stamp(line.start, ',')} --> ${stamp(line.end, ',')}\n${line.text}\n`).join('\n') }
export function toText(lines) { return lines.map(line => line.text).join('').replace(/([。？！])/g, '$1\n').trim() + '\n' }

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

function runModel(python, models, wav, hotwords, job) {
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-I', script, models, wav, hotwords], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || '4' } })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => {
      err += chunk
      for (const m of String(chunk).matchAll(/PROGRESS (\d+) (\d+)/g)) Object.assign(job, { done: Number(m[1]), total: Number(m[2]) })
      if (err.length > 64 * 1024) err = err.slice(-32 * 1024)
    })
    job.cancel = () => child.kill()
    child.on('error', error => reject(failure(500, '无法启动转写引擎：' + error.message)))
    child.on('close', code => {
      if (job.status === 'cancelled') return reject(failure(499, '已取消'))
      if (code !== 0) return reject(failure(500, '转写失败：' + (err.trim().split('\n').filter(line => !line.startsWith('PROGRESS')).pop() || `退出码 ${code}`)))
      try { resolve(JSON.parse(out)) } catch { reject(failure(500, '转写结果无法解析')) }
    })
  })
}

export function registerTranscribe(app, db, { libraryDirectory = join(dataDirectory, 'library') } = {}) {
  const jobs = new Map()
  let running = 0
  const libraryGet = id => db.prepare('SELECT * FROM library_items WHERE id=?').get(id)

  // 把请求里的来源解析成 FFmpeg 能读的输入
  function source(body) {
    if (body?.mediaId) {
      const asset = db.prepare('SELECT * FROM parse_media WHERE id=?').get(String(body.mediaId))
      if (!asset) throw failure(404, '素材已失效，请重新解析')
      if (asset.path && existsSync(asset.path)) return { input: asset.path }
      return { input: asset.url, headers: `User-Agent: Mozilla/5.0\r\nReferer: ${asset.referer}\r\n` }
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

  app.get('/api/transcribe/status', () => ({ available: !!findEngine('asr') && !!findEngine('ffmpeg'), asr: !!findEngine('asr'), ffmpeg: !!findEngine('ffmpeg'), running }))

  app.post('/api/transcribe', (req, reply) => {
    const python = findEngine('asr'), ffmpeg = findEngine('ffmpeg')
    if (!python) return reply.code(503).send({ error: '语音转文字引擎未安装，请在“设置 → 转换引擎”中导入 asr 引擎包', engine: 'asr' })
    if (!ffmpeg) return reply.code(503).send({ error: '需要音视频处理引擎（FFmpeg）来提取音频', engine: 'media' })
    if (running) return reply.code(429).send({ error: '正在转写另一个文件，请稍后再试' })
    let from
    try { from = source(req.body) } catch (error) { return reply.code(error.statusCode || 400).send({ error: error.message }) }
    const hotwords = String(req.body?.hotwords || '').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 20).join(' ')
    const id = randomUUID(), job = { id, status: 'running', stage: from.headers ? '下载并提取音频' : '提取音频', extract: 0, done: 0, total: 0, started: Date.now(), hotwords }
    jobs.set(id, job)
    running++
    ;(async () => {
      const dir = await mkdtemp(join(tmpdir(), 'workbench-asr-'))
      try {
        const wav = join(dir, 'audio.wav')
        await extractAudio(ffmpeg, from.input, wav, from.headers, job)
        job.extract = 1
        if (job.status === 'cancelled') throw failure(499, '已取消')
        job.stage = '识别语音'
        const result = await runModel(python, asrPaths().models, wav, hotwords, job)
        Object.assign(job, { status: 'done', stage: '完成', result, seconds: (Date.now() - job.started) / 1000 })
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

  app.get('/api/transcribe/:id/export', (req, reply) => {
    const job = jobs.get(req.params.id)
    if (!job?.result) return reply.code(404).send({ error: '转写结果不存在' })
    const format = req.query.format === 'txt' ? 'txt' : 'srt'
    const name = String(req.query.name || 'transcript').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 80) || 'transcript'
    reply.header('Content-Type', format === 'srt' ? 'application/x-subrip; charset=utf-8' : 'text/plain; charset=utf-8')
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name + '.' + format)}`)
    return (format === 'srt' ? toSrt : toText)(job.result.lines)
  })
}
