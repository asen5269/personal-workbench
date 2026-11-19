import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { registerParseHistory } from '../server/lib/parse-history.js'
import { registerTranscribe, saveTranscriptToHistory } from '../server/lib/transcribe.js'
import { findEngine } from '../server/lib/conversion-catalog.js'

const ffmpeg = findEngine('ffmpeg')
const LIBRARY_TABLE = 'CREATE TABLE IF NOT EXISTS library_items (id TEXT PRIMARY KEY, parent TEXT, name TEXT, kind TEXT, size INTEGER, created INTEGER)'
const fakeJob = { result: { duration: 8.5, lines: [{ start: 0, end: 3000, text: '第一句。' }, { start: 3000, end: 8500, text: '第二句，还有一点。' }] }, hotwords: '影视解说', seconds: 4.2 }

function setup() {
  const app = Fastify(), db = new Database(':memory:')
  db.exec(LIBRARY_TABLE)
  const history = registerParseHistory(app, db)
  registerTranscribe(app, db)
  const record = (url, videos) => {
    const raw = { url, title: '测试作品', platform: 'douyin', videos, images: ['https://img.example/c.jpg'] }
    return history.data(history.record(raw, raw, 'standard'))
  }
  return { app, db, history, record }
}

test('提取字幕的结果存进解析历史：按第几个视频保存，历史详情标出已提取，重新解析、删除时的表现', async () => {
  const { app, db, history, record } = setup()
  try {
    const first = record('https://v.example/a', ['https://cdn.example/1.mp4', 'https://cdn.example/2.mp4'])
    assert.deepEqual(first.transcribed, [])
    const second = db.prepare('SELECT * FROM parse_media WHERE history_id=? AND url=?').get(first.history_id, 'https://cdn.example/2.mp4')
    // 提取的是第 2 个视频 → 存为 index 1
    assert.deepEqual(saveTranscriptToHistory(db, second, fakeJob), { historyId: first.history_id, index: 1 })
    assert.deepEqual(history.data(first.history_id).transcribed, [1])
    const detail = (await app.inject('/api/parse-history/' + first.history_id)).json().data
    assert.deepEqual(detail.transcribed, [1])

    // 读回来的形状和转写任务一样
    const saved = (await app.inject(`/api/transcribe/saved/${first.history_id}/1`)).json()
    assert.equal(saved.status, 'done')
    assert.equal(saved.result.lines.length, 2)
    assert.equal(saved.result.duration, 8.5)
    assert.equal(saved.hotwords, '影视解说')
    assert.deepEqual(saved.savedTo, { historyId: first.history_id, index: 1 })
    assert.equal((await app.inject(`/api/transcribe/saved/${first.history_id}/0`)).statusCode, 404)

    // 过了一小时、任务已经不在内存里，导出也能用
    const srt = await app.inject(`/api/transcribe/saved/${first.history_id}/1/export?format=srt&name=${encodeURIComponent('我的/视频')}`)
    assert.match(srt.body, /^1\n00:00:00,000 --> 00:00:03,000\n第一句。/)
    assert.match(srt.headers['content-disposition'], /filename\*=UTF-8''%E6%88%91%E7%9A%84_%E8%A7%86%E9%A2%91\.srt/)
    const txt = await app.inject(`/api/transcribe/saved/${first.history_id}/1/export?format=txt`)
    assert.equal(txt.body, '第一句。\n第二句，还有一点。\n')

    // 再提取一次会覆盖，不会多出一条
    saveTranscriptToHistory(db, second, { ...fakeJob, result: { duration: 1, lines: [{ start: 0, end: 900, text: '重新提取的。' }] } })
    assert.equal(db.prepare('SELECT count(*) AS n FROM parse_transcripts').get().n, 1)
    assert.equal((await app.inject(`/api/transcribe/saved/${first.history_id}/1`)).json().result.lines[0].text, '重新提取的。')

    // 重新解析同一个链接：记录编号不变，字幕还在，素材编号变了也不影响
    const again = record('https://v.example/a', ['https://cdn.example/1.mp4', 'https://cdn.example/2.mp4'])
    assert.equal(again.history_id, first.history_id)
    assert.deepEqual(again.transcribed, [1])
    assert.notEqual(again.videos[1], first.videos[1])

    // 删除这条历史，字幕一起删
    await app.inject({ method: 'DELETE', url: '/api/parse-history/' + first.history_id })
    assert.equal(db.prepare('SELECT count(*) AS n FROM parse_transcripts').get().n, 0)
    assert.equal((await app.inject(`/api/transcribe/saved/${first.history_id}/1`)).statusCode, 404)
  } finally { await app.close(); db.close() }
})

test('提取字幕：历史记录已被删除时不报错；清空历史、挤出 200 条上限时字幕一起清理', async () => {
  const { app, db, record } = setup()
  try {
    const gone = record('https://v.example/gone', ['https://cdn.example/g.mp4'])
    const asset = db.prepare('SELECT * FROM parse_media WHERE history_id=?').get(gone.history_id)
    await app.inject({ method: 'DELETE', url: '/api/parse-history/' + gone.history_id })
    assert.equal(saveTranscriptToHistory(db, asset, fakeJob), null)

    const kept = record('https://v.example/k', ['https://cdn.example/k.mp4'])
    saveTranscriptToHistory(db, db.prepare('SELECT * FROM parse_media WHERE history_id=?').get(kept.history_id), fakeJob)
    // 让它成为最早的一条（同一毫秒里记录的顺序不确定）
    db.prepare('UPDATE parse_history SET updated_at=1 WHERE id=?').run(kept.history_id)
    for (let i = 0; i < 200; i++) record('https://v.example/n' + i, [])
    // 最早的那条（带字幕）被挤出 200 条上限，字幕也不再留着
    assert.equal(db.prepare('SELECT count(*) AS n FROM parse_history').get().n, 200)
    assert.equal(db.prepare('SELECT count(*) AS n FROM parse_transcripts').get().n, 0)

    const last = record('https://v.example/last', ['https://cdn.example/l.mp4'])
    saveTranscriptToHistory(db, db.prepare('SELECT * FROM parse_media WHERE history_id=?').get(last.history_id), fakeJob)
    await app.inject({ method: 'DELETE', url: '/api/parse-history' })
    assert.equal(db.prepare('SELECT count(*) AS n FROM parse_transcripts').get().n, 0)
  } finally { await app.close(); db.close() }
})

test('提取音频：缺引擎、缺来源、素材失效时明确报错', async () => {
  const { app, db } = setup()
  try {
    const missing = await app.inject({ method: 'POST', url: '/api/extract-audio', payload: { mediaId: 'nope' } })
    if (!ffmpeg) { assert.equal(missing.statusCode, 503); assert.equal(missing.json().engine, 'media'); return }
    assert.equal(missing.statusCode, 404)
    assert.equal(missing.json().error, '素材已失效，请重新解析')
    assert.equal((await app.inject({ method: 'POST', url: '/api/extract-audio', payload: {} })).statusCode, 400)
  } finally { await app.close(); db.close() }
})

test('提取音频：从视频里抽出 m4a；没有音轨时说明原因；非 AAC 音轨退回重新编码；临时文件会清掉', { skip: !ffmpeg && '未安装 FFmpeg', timeout: 60000 }, async () => {
  const { app, db, record } = setup()
  const dir = mkdtempSync(join(tmpdir(), 'wb-audio-'))
  const run = args => execFileSync(ffmpeg, ['-v', 'error', '-y', ...args], { stdio: 'pipe' })
  const withAudio = join(dir, 'with-audio.mp4'), silent = join(dir, 'silent.mp4'), pcm = join(dir, 'pcm.wav')
  run(['-f', 'lavfi', '-i', 'color=c=blue:s=160x120:d=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', withAudio])
  run(['-f', 'lavfi', '-i', 'color=c=red:s=160x120:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', silent])
  run(['-f', 'lavfi', '-i', 'sine=frequency=330:duration=2', '-c:a', 'pcm_s16le', pcm])
  const before = readdirSync(tmpdir()).filter(n => n.startsWith('workbench-audio-')).length
  const media = (path, index) => {
    const item = record('https://v.example/' + index, ['https://cdn.example/' + index + '.mp4'])
    db.prepare('UPDATE parse_media SET path=? WHERE id=?').run(path, item.videos[0])
    return item.videos[0]
  }
  try {
    const ok = await app.inject({ method: 'POST', url: '/api/extract-audio', payload: { mediaId: media(withAudio, 'a'), name: '我的视频' } })
    assert.equal(ok.statusCode, 200, ok.body.slice(0, 200))
    assert.equal(ok.headers['content-type'], 'audio/mp4')
    assert.match(ok.headers['content-disposition'], /filename\*=UTF-8''%E6%88%91%E7%9A%84%E8%A7%86%E9%A2%91\.m4a/)
    assert.equal(ok.rawPayload.subarray(4, 8).toString('latin1'), 'ftyp')
    // 抽出来的文件里只有 AAC 音频，没有视频流
    const probe = join(dir, 'probe.m4a')
    writeFileSync(probe, ok.rawPayload)
    const info = spawnSync(ffmpeg, ['-hide_banner', '-i', probe, '-f', 'null', '-'], { encoding: 'utf8' }).stderr
    assert.match(info, /Audio: aac/)
    assert.doesNotMatch(info, /Video:/)
  } catch (error) { await app.close(); db.close(); throw error }
  try {
    const none = await app.inject({ method: 'POST', url: '/api/extract-audio', payload: { mediaId: media(silent, 'b') } })
    assert.equal(none.statusCode, 422)
    assert.equal(none.json().error, '这个文件没有音轨')
    const fallback = await app.inject({ method: 'POST', url: '/api/extract-audio', payload: { mediaId: media(pcm, 'c') } })
    assert.equal(fallback.statusCode, 200, fallback.body.slice(0, 200))
    assert.equal(fallback.rawPayload.subarray(4, 8).toString('latin1'), 'ftyp')
    await new Promise(r => setTimeout(r, 300))
    assert.equal(readdirSync(tmpdir()).filter(n => n.startsWith('workbench-audio-')).length, before)
  } finally { await app.close(); db.close() }
})

test('提取字幕完整跑通：转写完成后自动存进解析历史，之后可以直接读取和导出（需要 asr 与 FFmpeg 引擎）', { skip: !(findEngine('asr') && ffmpeg) && '未安装语音转文字引擎', timeout: 120000 }, async () => {
  // 用 macOS say 生成一段普通话；其他系统没有可用的离线 TTS 时跳过
  if (process.platform !== 'darwin') return
  const dir = mkdtempSync(join(tmpdir(), 'wb-asr-hist-')), audio = join(dir, 'speech.aiff')
  try { execFileSync('say', ['-v', 'Tingting', '-o', audio, '今天天气很好，我们去西湖吃醋鱼。']) } catch { return }
  const { app, db, record } = setup()
  try {
    const item = record('https://v.example/real', ['https://cdn.example/real.mp4'])
    db.prepare('UPDATE parse_media SET path=? WHERE id=?').run(audio, item.videos[0])
    const created = await app.inject({ method: 'POST', url: '/api/transcribe', payload: { mediaId: item.videos[0], hotwords: '西湖 醋鱼' } })
    assert.equal(created.statusCode, 202)
    let job
    for (let i = 0; i < 600; i++) { job = (await app.inject('/api/transcribe/' + created.json().id)).json(); if (job.status !== 'running') break; await new Promise(r => setTimeout(r, 100)) }
    assert.equal(job.status, 'done', job.error)
    // 转写一结束就已经存进历史，不需要再点任何按钮
    assert.deepEqual(job.savedTo, { historyId: item.history_id, index: 0 })
    assert.deepEqual((await app.inject('/api/parse-history/' + item.history_id)).json().data.transcribed, [0])
    const saved = (await app.inject(`/api/transcribe/saved/${item.history_id}/0`)).json()
    assert.match(saved.result.text, /西湖/)
    assert.deepEqual(saved.result.lines, job.result.lines)
    assert.match((await app.inject(`/api/transcribe/saved/${item.history_id}/0/export?format=txt`)).body, /西湖/)
  } finally { await app.close(); db.close() }
})
