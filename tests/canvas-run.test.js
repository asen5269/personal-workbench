import test from 'node:test'
import assert from 'node:assert/strict'
import { createRunner } from '../src/state/canvas-run.js'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function makeGraph(initialNodes, initialEdges = []) {
  const nodes = initialNodes.map(n => ({ ...n, data: { ...n.data } }))
  const edges = initialEdges.map(e => ({ ...e }))
  const patch = (id, delta) => {
    const target = nodes.find(n => n.id === id)
    if (target) Object.assign(target.data, delta)
  }
  return { nodes, edges, getNodes: () => nodes, getEdges: () => edges, patch }
}

const okConfig = kind => ({ baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: kind === 'video' ? 'sora-2' : 'gpt-image-2' })

test('runMany：多张图片卡并发严格限制在 3 以内，不会触发后端 429', async () => {
  const graph = makeGraph([1, 2, 3, 4, 5].map(i => ({ id: `img-${i}`, type: 'image', data: { prompt: `画面 ${i}`, ratio: '1:1', tier: '1k', n: 2, results: [], active: 0, jobId: '' } })))
  let active = 0, peak = 0, jobSeq = 0
  const jobs = new Map()
  const api = async (url, options) => {
    if (url === '/api/images/generate') {
      active++
      peak = Math.max(peak, active)
      if (active > 3) throw Object.assign(Error('同时最多生成 3 个任务'), { status: 429 })
      const id = `job-${++jobSeq}`
      const payload = JSON.parse(options.body)
      jobs.set(id, { status: 'running', items: [] })
      setTimeout(() => {
        active--
        jobs.set(id, { status: 'done', items: Array.from({ length: payload.n }, (_, k) => ({ id: `${id}-img-${k}` })) })
      }, 25)
      return { id }
    }
    if (url.startsWith('/api/images/jobs/')) {
      return jobs.get(url.split('/').pop())
    }
    throw Error('unexpected ' + url)
  }

  const runner = createRunner({ ...graph, askConfig: () => {}, api, readConfig: okConfig, imagePollMs: 10 })
  const res = await runner.runMany(graph.nodes.map(n => n.id))
  assert.deepEqual(res, { ok: 5, failed: 0 })
  assert.equal(peak, 3)
  for (const n of graph.nodes) assert.equal(n.data.results.length, 2)
})

test('runMany：多张视频卡与单卡多条视频均受视频并发上限（2）控制且保留全部历史版本', async () => {
  const graph = makeGraph([
    { id: 'v1', type: 'video', data: { prompt: '镜头一', size: '1280x720', seconds: '8', n: 3, videoId: 'old-v', results: ['old-v'], active: 0 } },
    { id: 'v2', type: 'video', data: { prompt: '镜头二', size: '1280x720', seconds: '8', n: 1, videoId: '', results: [], active: 0 } },
  ])
  let active = 0, peak = 0, vidSeq = 0
  const state = new Map()
  const api = async (url) => {
    if (url === '/api/videos/generate') {
      active++
      peak = Math.max(peak, active)
      const id = `vid-${++vidSeq}`
      const item = { id, status: 'in_progress', progress: 20, hasFile: false, hasThumb: false }
      state.set(id, item)
      setTimeout(() => {
        active--
        state.set(id, { id, status: 'completed', progress: 100, hasFile: true, hasThumb: true })
      }, 25)
      return item
    }
    if (url.endsWith('/sync')) {
      const id = url.split('/')[3]
      return state.get(id)
    }
    throw Error('unexpected ' + url)
  }

  const runner = createRunner({ ...graph, askConfig: () => {}, api, readConfig: okConfig, videoPollMs: 10 })
  const res = await runner.runMany(['v1', 'v2'])
  assert.deepEqual(res, { ok: 2, failed: 0 })
  assert.equal(peak, 2)
  // v1 原有的 old-v 被保留，新生成 3 条全部写入 results
  assert.equal(graph.nodes[0].data.results.length, 4)
  assert.ok(graph.nodes[0].data.results.includes('old-v'))
  assert.equal(graph.nodes[0].data.videoId, graph.nodes[0].data.results[0])
  assert.equal(graph.nodes[1].data.results.length, 1)
})

test('runMany：未配置模型不会误判为成功且跳过下游；已在运行的上游会等它跑完再跑下游', async () => {
  // 1) 未配置模型
  const g1 = makeGraph(
    [
      { id: 'img1', type: 'image', data: { prompt: '猫', ratio: '1:1', tier: '1k', n: 1, results: [], active: 0 } },
      { id: 'vid1', type: 'video', data: { prompt: '动起来', size: '1280x720', seconds: '8', n: 1, results: [], active: 0 } },
    ],
    [{ id: 'e1', source: 'img1', target: 'vid1' }],
  )
  let askCount = 0
  const r1 = createRunner({ ...g1, askConfig: () => { askCount++ }, readConfig: () => ({ baseUrl: '', apiKey: '', model: '' }) })
  const res1 = await r1.runMany(['img1', 'vid1'])
  assert.deepEqual(res1, { ok: 0, failed: 2 })
  assert.equal(askCount, 1)
  assert.equal(r1.runs.vid1.status, 'failed')
  assert.match(r1.runs.vid1.error, /上游卡片生成失败/)

  // 2) 上游已在运行，runMany 必须等上游产生图片后再执行下游视频卡
  const g2 = makeGraph(
    [
      { id: 'img1', type: 'image', data: { prompt: '猫', ratio: '1:1', tier: '1k', n: 1, results: [], active: 0 } },
      { id: 'vid1', type: 'video', data: { prompt: '动起来', size: '1280x720', seconds: '8', n: 1, results: [], active: 0 } },
    ],
    [{ id: 'e1', source: 'img1', target: 'vid1' }],
  )
  let imgDone = false, videoSawRef = false
  const api = async (url, options) => {
    if (url === '/api/images/generate') return { id: 'j1' }
    if (url === '/api/images/jobs/j1') {
      await delay(30)
      imgDone = true
      return { status: 'done', items: [{ id: 'ai-img-1' }] }
    }
    if (url === '/api/videos/generate') {
      assert.equal(imgDone, true, '下游视频卡不能在上游图片完成前抢跑')
      const body = JSON.parse(options.body)
      videoSawRef = Boolean(body.reference)
      return { id: 'v-final', status: 'completed', progress: 100, hasFile: true, hasThumb: false }
    }
    throw Error('unexpected ' + url)
  }
  const r2 = createRunner({
    ...g2,
    askConfig: () => {},
    api,
    readConfig: okConfig,
    resultToDataUrl: async () => 'data:image/png;base64,iVBORw0KGgo=',
    imagePollMs: 10,
    videoPollMs: 10,
  })
  const firstStart = r2.run('img1')
  const batch = await r2.runMany(['img1', 'vid1'])
  await firstStart
  assert.deepEqual(batch, { ok: 2, failed: 0 })
  assert.equal(videoSawRef, true)
})

test('runImage：开启 editSelf 的独立图片卡会把自身当前图作为第 1 张参考图发给图生图接口', async () => {
  const g = makeGraph([
    {
      id: 'solo', type: 'image',
      data: { prompt: '中间的猫改成老虎', ratio: '1:1', tier: '1k', n: 1, editSelf: true, results: [{ source: 'ai', ref: 'cat-3' }], active: 0 },
    },
  ])
  let sentPayload = null
  const api = async (url, options) => {
    if (url === '/api/images/generate') {
      sentPayload = JSON.parse(options.body)
      return { id: 'job-edit' }
    }
    if (url === '/api/images/jobs/job-edit') return { status: 'done', items: [{ id: 'tiger-1' }] }
    throw Error('unexpected ' + url)
  }
  const runner = createRunner({
    ...g,
    askConfig: () => {},
    api,
    readConfig: okConfig,
    resultToDataUrl: async r => `data:image/png;base64,REF_${r.ref}`,
    imagePollMs: 5,
  })
  const ok = await runner.run('solo')
  assert.equal(ok, true)
  assert.deepEqual(sentPayload.references, ['data:image/png;base64,REF_cat-3'])
  assert.equal(g.nodes[0].data.results[0].ref, 'tiger-1')
})
