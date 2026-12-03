import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { toSrt, toText, hotwordsFromTitle, registerTranscribe } from '../server/lib/transcribe.js'
import { findEngine } from '../server/lib/conversion-catalog.js'

test('转写导出：SRT 时间格式、纯文本按句换行', () => {
  const lines = [{ start: 220, end: 3118, text: '第一句。' }, { start: 3118, end: 3725001, text: '第二句，' }, { start: 3725001, end: 3726000, text: '还没完？' }]
  assert.equal(toSrt(lines), '1\n00:00:00,220 --> 00:00:03,118\n第一句。\n\n2\n00:00:03,118 --> 01:02:05,001\n第二句，\n\n3\n01:02:05,001 --> 01:02:06,000\n还没完？\n')
  assert.equal(toText(lines), '第一句。\n第二句，还没完？\n')
})

test('转写导出：带说话人标签的 SRT 与按轮次分段纯文本', () => {
  const speakers = [{ id: 'S1', name: '主持人' }, { id: 'S2', name: '嘉宾' }]
  const lines = [
    { start: 0, end: 1000, text: '欢迎来到节目，', speaker: 'S1' },
    { start: 1000, end: 2000, text: '今天聊播客。', speaker: 'S1' },
    { start: 2500, end: 4000, text: '谢谢邀请。', speaker: 'S2' },
  ]
  assert.equal(toSrt(lines, speakers), '1\n00:00:00,000 --> 00:00:01,000\n[主持人] 欢迎来到节目，\n\n2\n00:00:01,000 --> 00:00:02,000\n[主持人] 今天聊播客。\n\n3\n00:00:02,500 --> 00:00:04,000\n[嘉宾] 谢谢邀请。\n')
  assert.equal(toText(lines, speakers), '主持人：欢迎来到节目，今天聊播客。\n\n嘉宾：谢谢邀请。\n')
})

test('热词：取话题标签和书名号，去重、限量', () => {
  assert.equal(hotwordsFromTitle('脑大 #森森酱798#头大#森森酱798 《西湖醋鱼》'), '森森酱798 头大 西湖醋鱼')
  assert.equal(hotwordsFromTitle(''), '')
})

test('转写接口：缺少来源、素材不存在时明确报错', async () => {
  const app = Fastify(), db = new Database(':memory:')
  db.exec('CREATE TABLE parse_media (id TEXT PRIMARY KEY, history_id INTEGER, url TEXT, referer TEXT, path TEXT); CREATE TABLE library_items (id TEXT PRIMARY KEY, parent TEXT, name TEXT, kind TEXT, size INTEGER, created INTEGER)')
  registerTranscribe(app, db)
  const status = (await app.inject('/api/transcribe/status')).json()
  assert.equal(typeof status.available, 'boolean')
  if (!status.available) return
  assert.equal((await app.inject({ method: 'POST', url: '/api/transcribe', payload: {} })).statusCode, 400)
  assert.equal((await app.inject({ method: 'POST', url: '/api/transcribe', payload: { mediaId: 'missing' } })).json().error, '素材已失效，请重新解析')
})

test('转写接口：本地音频完整跑通（需要 asr 与 FFmpeg 引擎）', { skip: !(findEngine('asr') && findEngine('ffmpeg')) && '未安装语音转文字引擎', timeout: 120000 }, async () => {
  // 用 macOS say 生成一段普通话；其他系统没有可用的离线 TTS 时跳过
  if (process.platform !== 'darwin') return
  const dir = mkdtempSync(join(tmpdir(), 'wb-asr-')), audio = join(dir, 'speech.aiff')
  try { execFileSync('say', ['-v', 'Tingting', '-o', audio, '今天天气很好，我们去西湖吃醋鱼。']) } catch { return }
  const app = Fastify(), db = new Database(':memory:')
  db.exec('CREATE TABLE parse_media (id TEXT PRIMARY KEY, history_id INTEGER, url TEXT, referer TEXT, path TEXT); CREATE TABLE library_items (id TEXT PRIMARY KEY, parent TEXT, name TEXT, kind TEXT, size INTEGER, created INTEGER)')
  db.prepare('INSERT INTO parse_media VALUES (?,?,?,?,?)').run('m1', 1, '', '', audio)
  registerTranscribe(app, db)
  const created = await app.inject({ method: 'POST', url: '/api/transcribe', payload: { mediaId: 'm1', hotwords: '西湖 醋鱼' } })
  assert.equal(created.statusCode, 202)
  const { id } = created.json()
  let job
  for (let i = 0; i < 600; i++) { job = (await app.inject('/api/transcribe/' + id)).json(); if (job.status !== 'running') break; await new Promise(r => setTimeout(r, 100)) }
  assert.equal(job.status, 'done', job.error)
  assert.match(job.result.text, /西湖/)
  assert.ok(job.result.lines.length >= 1 && job.result.lines.every(l => l.end > l.start))
  const srt = await app.inject(`/api/transcribe/${id}/export?format=srt&name=测试`)
  assert.match(srt.headers['content-disposition'], /filename\*=UTF-8''%E6%B5%8B%E8%AF%95\.srt/)
  assert.match(srt.body, /^1\n00:00:0/)
})
