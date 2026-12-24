import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import {
  registerAgentStudio,
  createAgentActionStreamParser,
  sanitizeAgentTasks,
} from '../server/lib/agent-studio.js'
import { parseSseEventBlock } from '../src/state/canvas-agent.js'

const VALID_CONFIG = {
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-test',
  model: 'gpt-4o',
}

function makeSseStream(chunks) {
  const enc = new TextEncoder()
  return new ReadableStream({
    start(ctrl) {
      for (const c of chunks) ctrl.enqueue(enc.encode(c))
      ctrl.close()
    },
  })
}
const sseDelta = content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`
const parseEvents = body => String(body || '').split('\n\n').map(parseSseEventBlock).filter(Boolean)

async function setupStudio(t, { fetchImpl } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'workbench-agent-studio-'))
  const db = new Database(':memory:')
  const app = Fastify()
  registerAgentStudio(app, db, {
    fetchImpl,
    canvasDir: join(root, 'canvas'),
    imagesDir: join(root, 'images'),
    aiAssetsDir: join(root, 'assets'),
    keepaliveInterval: 0,
  })
  t.after(async () => { await app.close(); db.close() })
  return { app, db }
}

test('1. createAgentActionStreamParser 跨分片零泄露 & sanitizeAgentTasks 双模式硬锁与视频模型匹配', () => {
  const deltas = []
  const parser = createAgentActionStreamParser({ onDelta: c => deltas.push(c) })
  for (const piece of ['已为你准备好视频参数。\n`', '``age', 'nt-action\n', '{"intent":"generate","tasks":[{"kind":"video","prompt":"测试"}]}\n```']) {
    parser.push(piece)
  }
  const fin = parser.finish()
  assert.equal(deltas.join(''), '已为你准备好视频参数。\n')
  assert.ok(!deltas.join('').includes('agent-action'))
  assert.equal(fin.rawAction?.tasks?.[0]?.kind, 'video')

  const availableModels = {
    image: [{ id: 'im-1', label: 'Nano Banana', model: 'gemini-image', isDefault: true }],
    video: [
      { id: 'vm-veo', label: 'Veo 3.1', model: 'veo-3.1', isDefault: true },
      { id: 'vm-sd25', label: 'Seedance 2.5', model: 'seedance-2.5', isDefault: false },
    ],
  }
  const rawAction = {
    intent: 'generate',
    autoRun: true,
    thinking: '按用户要求使用 seedance2.5 720p 生成 30 秒游戏风格视频',
    tasks: [
      { kind: 'video', title: '乡村开放世界', prompt: '阿桂骑三轮车抢摊位证', model: 'seedance-2.5', size: '1280x720', seconds: '30' },
    ],
  }
  // 确认模式硬锁 autoRun=false
  const confirmBundle = sanitizeAgentTasks(rawAction, { availableModels, mode: 'confirm' })
  assert.equal(confirmBundle.autoRun, false)
  assert.equal(confirmBundle.tasks[0].modelId, 'vm-sd25')
  assert.equal(confirmBundle.tasks[0].seconds, '30')

  // 自动模式允许 autoRun=true（≤3 任务）
  const autoBundle = sanitizeAgentTasks(rawAction, { availableModels, mode: 'auto' })
  assert.equal(autoBundle.autoRun, true)

  // Veo 模型时长自动夹紧为 8s
  const veoBundle = sanitizeAgentTasks(
    { tasks: [{ kind: 'video', prompt: '镜头缓推', model: 'veo-3.1', seconds: '30' }] },
    { availableModels, mode: 'confirm' },
  )
  assert.equal(veoBundle.tasks[0].seconds, '8')
})

test('2. 独立 Agent 创作端到端：澄清选择框 -> 自动提交视频任务 -> 任务持久化与封面 -> 会话压缩与 CRUD', async t => {
  let callIdx = 0
  const { app } = await setupStudio(t, {
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body)
      const sys = body.messages?.[0]?.content || ''
      if (sys.includes('上下文压缩引擎')) {
        return new Response(JSON.stringify({ choices: [{ message: { content: '## 创作目标与已定方向\n- 乡村开放世界 30s 喜剧视频，seedance2.5 720p' } }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      callIdx++
      if (callIdx === 1) {
        return new Response(
          makeSseStream([
            sseDelta('我们先定一下视频模型与画面规格：\n'),
            sseDelta('```agent-action\n{"intent":"clarify","thinking":"先和用户对齐规格","choices":[{"id":"spec","question":"偏好哪种视频规格？","multiple":false,"options":[{"label":"Seedance 2.5 · 720p","desc":"支持 30 秒长镜头","recommended":true},{"label":"Veo 3.1 · 8s","desc":"电影级光影质感"}]}]}\n```'),
            'data: [DONE]\n\n',
          ]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        )
      }
      return new Response(
        makeSseStream([
          sseDelta('已提交生成！seedance2.5、720p、16:9、30 秒，正在生成中。\n'),
          sseDelta('```agent-action\n{"intent":"generate","thinking":"锁定两位主角特征与第三人称游戏镜头","autoRun":true,"tasks":[{"kind":"video","title":"乡村开放世界抢证","prompt":"写实 AAA 游戏画质，阿桂与老周晒谷场对决","size":"1280x720","seconds":"30","model":"seedance-2.5"}],"suggestions":["缩短到 15 秒聚焦打斗","先出两张主角设定图"]}\n```'),
          'data: [DONE]\n\n',
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )
    },
  })

  // 第 1 轮：澄清选择框
  const r1 = await app.inject({
    method: 'POST',
    url: '/api/agent-studio/chat',
    payload: { config: VALID_CONFIG, mode: 'confirm', prompt: '生成一段乡村开放世界游戏视频' },
  })
  assert.equal(r1.statusCode, 200)
  const ev1 = parseEvents(r1.body)
  const sid = ev1.find(e => e.event === 'meta').data.sessionId
  const chEvt = ev1.find(e => e.event === 'choices')
  assert.ok(chEvt?.data?.messageId)
  assert.equal(chEvt.data.choices.questions[0].options.length, 2)

  const patchChoice = await app.inject({
    method: 'PATCH',
    url: `/api/agent-studio/messages/${chEvt.data.messageId}/choice-state`,
    payload: { answers: { spec: ['Seedance 2.5 · 720p'] } },
  })
  assert.equal(patchChoice.statusCode, 200)
  assert.equal(patchChoice.json().choices.answered, true)

  // 第 2 轮：自动模式下发具体参数 -> 产出 autoRun=true 视频任务
  const r2 = await app.inject({
    method: 'POST',
    url: '/api/agent-studio/chat',
    payload: {
      config: VALID_CONFIG,
      sessionId: sid,
      mode: 'auto',
      prompt: 'seedance2.5 720p',
      availableModels: { video: [{ id: 'vm-sd25', label: 'Seedance 2.5', model: 'seedance-2.5' }] },
    },
  })
  assert.equal(r2.statusCode, 200)
  const ev2 = parseEvents(r2.body)
  const taskEvt = ev2.find(e => e.event === 'tasks')
  assert.equal(taskEvt.data.autoRun, true)
  assert.equal(taskEvt.data.tasks[0].kind, 'video')
  assert.equal(taskEvt.data.tasks[0].seconds, '30')

  // 持久化视频生成结果并验证会话列表封面自动提取
  const doneTask = { ...taskEvt.data.tasks[0], status: 'done', progress: 100, videoIds: ['vid_demo_01'] }
  const patchTasks = await app.inject({
    method: 'PATCH',
    url: `/api/agent-studio/messages/${taskEvt.data.messageId}/tasks`,
    payload: { tasks: [doneTask] },
  })
  assert.equal(patchTasks.statusCode, 200)

  const sessionsRes = (await app.inject('/api/agent-studio/sessions')).json()
  assert.equal(sessionsRes.items.length, 1)
  assert.equal(sessionsRes.items[0].cover, '/api/videos/vid_demo_01/thumbnail')

  // 手动压缩会话
  const compRes = await app.inject({
    method: 'POST',
    url: `/api/agent-studio/sessions/${sid}/compact`,
    payload: { config: VALID_CONFIG, keepRecent: 2 },
  })
  assert.equal(compRes.statusCode, 200)
  assert.equal(compRes.json().compacted, true)
  assert.match(compRes.json().contextStats.summary, /乡村开放世界/)

  // 删除会话
  const del = (await app.inject({ method: 'DELETE', url: `/api/agent-studio/sessions/${sid}` })).json()
  assert.equal(del.deleted, 1)
})

test('3. 直出模式（图片生成 / 视频生成）direct-turn 落库与 Muse 6 比例校验', async t => {
  const { app } = await setupStudio(t)
  const { resolveVideoSizeFromRatioAndQuality } = await import('../src/state/agent-studio.js')
  const { videoSizesForModel, videoRatioLabelOf } = await import('../src/state/canvas.js')
  assert.equal(resolveVideoSizeFromRatioAndQuality('21:9', '720p', 'muse-video'), '1680x720')
  assert.equal(resolveVideoSizeFromRatioAndQuality('21:9', '1080p', 'muse-video'), '2520x1080')
  assert.equal(resolveVideoSizeFromRatioAndQuality('16:9', '720p', 'muse-video'), '1280x720')
  assert.equal(resolveVideoSizeFromRatioAndQuality('16:9', '1080p', 'muse-video'), '1920x1080')
  assert.equal(resolveVideoSizeFromRatioAndQuality('4:3', '720p', 'muse-video'), '960x720')
  assert.equal(resolveVideoSizeFromRatioAndQuality('4:3', '1080p', 'muse-video'), '1440x1080')
  assert.equal(resolveVideoSizeFromRatioAndQuality('1:1', '720p', 'muse-video'), '720x720')
  assert.equal(resolveVideoSizeFromRatioAndQuality('1:1', '1080p', 'muse-video'), '1024x1024')
  assert.equal(resolveVideoSizeFromRatioAndQuality('3:4', '720p', 'muse-video'), '720x960')
  assert.equal(resolveVideoSizeFromRatioAndQuality('3:4', '1080p', 'muse-video'), '1080x1440')
  assert.equal(resolveVideoSizeFromRatioAndQuality('9:16', '720p', 'muse-video'), '720x1280')
  assert.equal(resolveVideoSizeFromRatioAndQuality('9:16', '1080p', 'muse-video'), '1080x1920')
  assert.equal(resolveVideoSizeFromRatioAndQuality('16:9', '1080p', 'sora-2-pro'), '1792x1024')
  assert.equal(resolveVideoSizeFromRatioAndQuality('9:16', '1080p', 'sora-2-pro'), '1024x1792')
  assert.equal(videoSizesForModel('muse-video').length, 12)
  assert.equal(videoRatioLabelOf('1680x720'), '21:9')
  assert.equal(videoRatioLabelOf('720x960'), '3:4')
  assert.equal(videoRatioLabelOf('1024x1024'), '1:1')

  // 新建图片直出对话
  const imgRes = await app.inject({
    method: 'POST',
    url: '/api/agent-studio/sessions/new/direct-turn',
    payload: {
      prompt: '中式古寺雪景海报',
      task: { kind: 'image', title: '古寺雪景', prompt: '中式古寺雪景海报', ratio: '4:5', tier: '2k', n: 2 },
    },
  })
  assert.equal(imgRes.statusCode, 200)
  const imgBody = imgRes.json()
  assert.ok(imgBody.session?.id)
  assert.equal(imgBody.assistantMessage.tasks[0].ratio, '4:5')
  assert.equal(imgBody.assistantMessage.tasks[0].n, 2)

  // 同会话追加视频直出（验证 Muse 21:9 超宽比例 1680x720 透传落库）
  const vidRes = await app.inject({
    method: 'POST',
    url: `/api/agent-studio/sessions/${imgBody.session.id}/direct-turn`,
    payload: {
      prompt: '镜头缓慢推近大殿飞檐',
      task: { kind: 'video', title: '大殿推镜', prompt: '镜头缓慢推近大殿飞檐', size: '1680x720', seconds: '10', n: 1 },
    },
  })
  assert.equal(vidRes.statusCode, 200)
  assert.equal(vidRes.json().assistantMessage.tasks[0].kind, 'video')
  assert.equal(vidRes.json().assistantMessage.tasks[0].size, '1680x720')
  assert.equal(vidRes.json().assistantMessage.tasks[0].seconds, '10')

  const msgs = (await app.inject(`/api/agent-studio/sessions/${imgBody.session.id}/messages`)).json()
  assert.equal(msgs.items.length, 4)
})

test('4. executeStudioVideoTask 收到 failed 状态时立即抛出错误停止轮询，不陷入死循环', async t => {
  const prevFetch = globalThis.fetch
  const prevStorage = globalThis.localStorage
  const store = new Map([
    ['workbench-video-api', JSON.stringify({
      version: 2,
      defaultId: 'vm-1',
      items: [{ id: 'vm-1', label: 'Muse Video', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'muse-video', enabled: true }],
    })],
  ])
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  }
  let syncCalls = 0
  globalThis.fetch = async url => {
    if (String(url).includes('/api/videos/generate')) {
      return new Response(JSON.stringify({ id: 'vid-fail-1', status: 'queued' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (String(url).includes('/api/videos/vid-fail-1/sync')) {
      syncCalls++
      return new Response(JSON.stringify({ id: 'vid-fail-1', status: 'failed', progress: 40, error: '模型未生成媒体，仅返回文本' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response('{}', { status: 404 })
  }
  t.after(() => {
    globalThis.fetch = prevFetch
    globalThis.localStorage = prevStorage
  })

  const { executeStudioVideoTask } = await import('../src/state/agent-studio.js')
  await assert.rejects(
    executeStudioVideoTask({ kind: 'video', prompt: '测试视频', size: '1280x720', seconds: '8', n: 1, modelId: 'vm-1' }, { pollMs: 1 }),
    /模型未生成媒体，仅返回文本/,
  )
  assert.equal(syncCalls, 1)
})

test('5. 全视频模型规格表（比例 / 清晰度 / 时长 / 像素反解析 / 跨模型夹紧 / Flow 映射）', async () => {
  const {
    videoModelSpec, composeVideoSize, parseVideoSize, clampVideoSeconds, isValidVideoSize,
  } = await import('../src/state/canvas.js')
  const { buildFlowVideoScene } = await import('../server/lib/mcp-flow.js')

  // Seedance 2.6：6 比例 + 720p/1080p/4k + 4~30s
  const sd26 = videoModelSpec('seedance-2.6')
  assert.deepEqual(sd26.ratios, ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'])
  assert.deepEqual(sd26.resolutions, ['720p', '1080p', '4k'])
  assert.equal(composeVideoSize('16:9', '4k', 'seedance-2.6'), '3840x2160')
  assert.equal(composeVideoSize('21:9', '4k', 'seedance-2.6'), '3840x1648')
  assert.equal(clampVideoSeconds('45', 'seedance-2.6'), '30')

  // Seedance 2.5：6 比例 + 480p/720p/1080p + 4~30s（4k 自动回落 1080p）
  const sd25 = videoModelSpec('seedance-2.5')
  assert.deepEqual(sd25.resolutions, ['480p', '720p', '1080p'])
  assert.equal(composeVideoSize('16:9', '480p', 'seedance-2.5'), '854x480')
  assert.equal(composeVideoSize('16:9', '4k', 'seedance-2.5'), '1920x1080')

  // Seedance 2.0：4~15s
  assert.equal(clampVideoSeconds('25', 'seedance-2.0'), '15')

  // Muse Video：6 比例 + 720p/1080p + 4~10s
  const muse = videoModelSpec('muse-video')
  assert.equal(muse.ratios.length, 6)
  assert.deepEqual(muse.resolutions, ['720p', '1080p'])
  assert.equal(clampVideoSeconds('15', 'muse-video'), '10')
  assert.equal(clampVideoSeconds('2', 'muse-video'), '4')

  // Sora 2 / Sora 2 Pro：仅 16:9 & 9:16（3:4 自动映射为 9:16，21:9 映射为 16:9）
  assert.deepEqual(videoModelSpec('sora-2').resolutions, ['720p'])
  assert.equal(composeVideoSize('3:4', '1080p', 'sora-2'), '720x1280')
  assert.equal(composeVideoSize('21:9', '1080p', 'sora-2-pro'), '1792x1024')
  assert.equal(composeVideoSize('3:4', '1080p', 'sora-2-pro'), '1024x1792')
  assert.equal(clampVideoSeconds('20', 'sora-2'), '12')
  assert.equal(clampVideoSeconds('20', 'sora-2-pro'), '20')

  // Omni 1.2 / 1.1 & Veo 3.1
  assert.deepEqual(videoModelSpec('Omni 1.2 Flash').resolutions, ['360p', '720p', '1080p'])
  assert.equal(composeVideoSize('16:9', '360p', 'Omni 1.2 Flash'), '640x360')
  assert.equal(clampVideoSeconds('7', 'Omni 1.1'), '8')
  assert.equal(clampVideoSeconds('5', 'Omni 1.1'), '4')
  assert.equal(clampVideoSeconds('15', 'Veo 3.1'), '8')
  assert.equal(composeVideoSize('9:16', '4k', 'Veo 3.1'), '2160x3840')

  // 反解析与合法性校验
  assert.deepEqual(parseVideoSize('2520x1080'), { ratio: '21:9', resolution: '1080p' })
  assert.deepEqual(parseVideoSize('640x360'), { ratio: '16:9', resolution: '360p' })
  assert.deepEqual(parseVideoSize('3840x2160', 'muse-video'), { ratio: '16:9', resolution: '1080p' })
  assert.equal(isValidVideoSize('640x360'), true)
  assert.equal(isValidVideoSize('854x480'), true)
  assert.equal(isValidVideoSize('3840x2160'), true)
  assert.equal(isValidVideoSize('bad_size'), false)

  // Flow MCP 清晰度映射
  const omni360 = buildFlowVideoScene({ model: 'Omni 1.2 Flash' }, { prompt: '测试', size: '640x360', seconds: '6' })
  assert.equal(omni360.resolution, '360p')
  assert.equal(omni360.download_quality, '720p')
  const omni1080 = buildFlowVideoScene({ model: 'Omni 1.2 Flash' }, { prompt: '测试', size: '1920x1080', seconds: '6' })
  assert.equal(omni1080.resolution, '720p')
  assert.equal(omni1080.download_quality, '1080p')
  const veo4k = buildFlowVideoScene({ model: 'Veo 3.1' }, { prompt: '测试', size: '3840x2160', seconds: '12' })
  assert.equal(veo4k.duration, 8)
  assert.equal(veo4k.download_quality, '4k')

  // Agent Studio 图片任务保留 4:5 / 5:4 / 9:21 扩展比例，不误回退为 16:9
  const extTasks = sanitizeAgentTasks({
    tasks: [
      { kind: 'image', prompt: '海报', ratio: '4:5', tier: '2k' },
      { kind: 'image', prompt: '宽画', ratio: '5:4', tier: '1k' },
      { kind: 'image', prompt: '超长竖屏', ratio: '9:21', tier: '1k' },
    ],
  }, { settings: { ratio: '4:5', tier: '2k' } })
  assert.deepEqual(extTasks.tasks.map(t => t.ratio), ['4:5', '5:4', '9:21'])
})
