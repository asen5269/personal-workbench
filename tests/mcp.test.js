import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { cleanMcpServer, detectAdapter, parseToolResult, registerMcp } from '../server/lib/mcp.js'
import {
  buildFlowImageScene,
  buildFlowVideoScene,
  mapImageAspect,
  mapVideoAspect,
  mapVideoDuration,
  parseMcpServerId,
  registerMcpFlow,
} from '../server/lib/mcp-flow.js'
import { registerImageStudio } from '../server/lib/image-studio.js'
import { registerVideoStudio } from '../server/lib/video-studio.js'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body')])
const MP4 = Buffer.from('0123456789abcdefghij')
const dataUrl = buffer => `data:image/png;base64,${buffer.toString('base64')}`

function createMockFlowMcpServerScript(dir, outPng, outMp4) {
  const scriptPath = join(dir, 'mock-flow-mcp.mjs')
  const sdkServer = new URL('../node_modules/@modelcontextprotocol/sdk/dist/esm/server/index.js', import.meta.url).href
  const sdkStdio = new URL('../node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js', import.meta.url).href
  const sdkTypes = new URL('../node_modules/@modelcontextprotocol/sdk/dist/esm/types.js', import.meta.url).href
  writeFileSync(scriptPath, `
import { Server } from ${JSON.stringify(sdkServer)}
import { StdioServerTransport } from ${JSON.stringify(sdkStdio)}
import { ListToolsRequestSchema, CallToolRequestSchema } from ${JSON.stringify(sdkTypes)}

const jobs = new Map()
let seq = 0

const server = new Server({ name: 'mock-flow-mcp', version: '1.0.0' }, { capabilities: { tools: {} } })

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: 'flow_status', description: 'Status', inputSchema: { type: 'object', properties: { detailed: { type: 'boolean' } } } },
    { name: 'flow_generate', description: 'Generate', inputSchema: { type: 'object', properties: { project: { type: 'string' }, scenes: { type: 'array' } } } },
    { name: 'flow_wait', description: 'Wait', inputSchema: { type: 'object', properties: { job_ids: { type: 'array' }, timeout_seconds: { type: 'number' } } } },
    { name: 'flow_stop', description: 'Stop', inputSchema: { type: 'object', properties: {} } },
  ],
}))

server.setRequestHandler(CallToolRequestSchema, async req => {
  const { name, arguments: args = {} } = req.params
  if (name === 'flow_status') {
    return { content: [{ type: 'text', text: JSON.stringify({ flow: { ready: true, logged_in: true, credits: 1200 }, jobs: [...jobs.values()] }) }] }
  }
  if (name === 'flow_generate') {
    const scenes = Array.isArray(args.scenes) ? args.scenes : []
    const created = scenes.map(scene => {
      const id = 'job-' + (++seq)
      const isVideo = scene.type === 'video'
      const record = {
        id,
        type: scene.type,
        status: 'queued',
        polls: 0,
        scene,
        files: isVideo ? [${JSON.stringify(outMp4)}] : Array.from({ length: scene.quantity || 1 }, () => ${JSON.stringify(outPng)}),
      }
      jobs.set(id, record)
      return { id, status: 'queued', scene, files: [] }
    })
    return { content: [{ type: 'text', text: JSON.stringify({ jobs: created }) }] }
  }
  if (name === 'flow_wait') {
    const ids = Array.isArray(args.job_ids) ? args.job_ids : []
    const views = ids.map(id => {
      const rec = jobs.get(id)
      if (!rec) return null
      rec.polls += 1
      if (rec.type === 'video' && rec.polls === 1) {
        rec.status = 'running'
        return { id, status: 'running', progress: '45%', files: [] }
      }
      rec.status = 'done'
      return { id, status: 'done', progress: '100%', files: rec.files }
    }).filter(Boolean)
    const finished = views.length > 0 && views.every(v => v.status === 'done')
    return { content: [{ type: 'text', text: JSON.stringify({ finished, jobs: views }) }] }
  }
  if (name === 'flow_stop') {
    return { content: [{ type: 'text', text: JSON.stringify({ stopped: true }) }] }
  }
  return { isError: true, content: [{ type: 'text', text: 'Unknown tool: ' + name }] }
})

const transport = new StdioServerTransport()
await server.connect(transport)
`, 'utf8')
  return scriptPath
}

test('MCP 配置校验与适配器识别', () => {
  assert.throws(() => cleanMcpServer({ id: 'bad id!', command: 'node' }), /服务 ID/)
  assert.throws(() => cleanMcpServer({ id: 'a', transport: 'stdio' }), /启动命令/)
  assert.throws(() => cleanMcpServer({ id: 'b', transport: 'http', url: 'ftp://example.com' }), /http/)
  assert.throws(() => cleanMcpServer({ id: 'c', transport: 'ws', url: 'https://example.com' }), /传输方式/)

  const stdio = cleanMcpServer({ id: 'flow', name: 'Google Flow', command: '/usr/local/bin/node', args: 'a.js --flag' })
  assert.deepEqual([stdio.id, stdio.transport, stdio.args], ['flow', 'stdio', ['a.js', '--flag']])
  assert.equal(detectAdapter(stdio), 'flow')

  const http = cleanMcpServer({ id: 'remote', url: 'https://mcp.example.com/v1', headers: { Authorization: 'Bearer x' } })
  assert.equal(http.transport, 'http')
  assert.equal(detectAdapter(http, [{ name: 'flow_generate' }, { name: 'flow_wait' }]), 'flow')
  assert.equal(detectAdapter(http, [{ name: 'search_docs' }]), '')

  const parsed = parseToolResult({ content: [{ type: 'text', text: '{"ok":true}' }] })
  assert.deepEqual(parsed.parsed, { ok: true })
  assert.equal(parsed.isError, false)
})

test('Flow 参数映射：比例、时长、场景构建', () => {
  assert.equal(parseMcpServerId('mcp://flow'), 'flow')
  assert.equal(parseMcpServerId('mcp://my_flow/v1'), 'my_flow')
  assert.equal(parseMcpServerId('https://example.com'), '')

  assert.equal(mapImageAspect('1024x1024'), '1:1')
  assert.equal(mapImageAspect('1792x1024'), '16:9')
  assert.equal(mapImageAspect('1024x1792'), '9:16')
  assert.equal(mapImageAspect('1200x1600'), '3:4')

  assert.equal(mapVideoAspect('1280x720'), '16:9')
  assert.equal(mapVideoAspect('720x1280'), '9:16')

  assert.equal(mapVideoDuration(12, 'Veo 3.1 - Lite'), 8)
  assert.equal(mapVideoDuration(7, 'Omni 1.1'), 8)
  assert.equal(mapVideoDuration(5, 'Omni 1.1'), 4)
  assert.equal(mapVideoDuration(5.6, 'Omni 1.1'), 6)
  assert.equal(mapVideoDuration(20, 'Omni 1.2 Flash'), 15)
  assert.equal(mapVideoDuration(1, 'Omni 1.2 Flash'), 3)

  const imgScene = buildFlowImageScene({ model: 'Nano Banana 3' }, { prompt: '一只猫', size: '1792x1024', n: 2 }, ['/tmp/a.png'])
  assert.equal(imgScene.model, 'Nano Banana 3')
  assert.equal(imgScene.aspect_ratio, '16:9')
  assert.equal(imgScene.quantity, 2)
  assert.equal(imgScene.resolution, '2K')
  assert.deepEqual(imgScene.reference_images, ['/tmp/a.png'])

  const v21 = buildFlowImageScene({ model: 'Nano Banana 2.1' }, { prompt: '雪山', size: '1024x1024', n: 1 })
  assert.equal(v21.download_quality, 'upscaled')
  assert.equal(v21.resolution, undefined)

  const vidScene = buildFlowVideoScene({ model: 'Omni 1.2 Flash' }, { prompt: '起飞', size: '1920x1080', seconds: '10' }, '/tmp/first.png')
  assert.equal(vidScene.aspect_ratio, '16:9')
  assert.equal(vidScene.duration, 10)
  assert.equal(vidScene.resolution, '720p')
  assert.equal(vidScene.first_frame, '/tmp/first.png')
})

test('端到端：本地 stdio MCP 连接、工具调试、discover/import、Flow 生图与生视频落盘', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-mcp-'))
  const imgDir = join(dir, 'images')
  const vidDir = join(dir, 'videos')
  const tmpDir = join(dir, 'tmp-refs')
  const outPng = join(dir, 'flow-out.png')
  const outMp4 = join(dir, 'flow-out.mp4')
  writeFileSync(outPng, PNG)
  writeFileSync(outMp4, MP4)

  const scriptPath = createMockFlowMcpServerScript(dir, outPng, outMp4)
  const fakeConfigPath = join(dir, 'mcp_config.json')
  writeFileSync(fakeConfigPath, JSON.stringify({
    mcpServers: {
      flow: { command: process.execPath, args: [scriptPath] },
    },
  }), 'utf8')

  const app = Fastify()
  const db = new Database(':memory:')
  const mcp = registerMcp(app, db, {
    discoverPaths: () => [{ source: '测试配置', path: fakeConfigPath }],
  })
  const mcpFlow = registerMcpFlow(app, mcp, { tempDir: tmpDir })
  registerImageStudio(app, db, { directory: imgDir, mcpFlow })
  registerVideoStudio(app, db, { directory: vidDir, mcpFlow })
  await app.ready()
  t.after(async () => {
    await mcp.dispose()
    await app.close()
  })

  // 1. 本机配置自动发现
  const discovered = (await app.inject('/api/mcp/discover')).json()
  assert.equal(discovered.items.length, 1)
  assert.equal(discovered.items[0].id, 'flow')
  assert.equal(discovered.items[0].adapter, 'flow')
  assert.equal(discovered.items[0].installed, false)

  // 2. 通过 JSON 导入并连接
  const imported = await app.inject({
    method: 'POST',
    url: '/api/mcp/servers/import-json',
    payload: { json: readFileSync(fakeConfigPath, 'utf8') },
  })
  assert.equal(imported.statusCode, 200)
  assert.equal(imported.json().items[0].id, 'flow')

  const connected = await app.inject({ method: 'POST', url: '/api/mcp/servers/flow/connect' })
  assert.equal(connected.statusCode, 200)
  const connBody = connected.json()
  assert.equal(connBody.server.status, 'connected')
  assert.equal(connBody.server.adapter, 'flow')
  assert.equal(connBody.tools.length, 4)

  // 3. 通用工具调用 & Flow 状态快捷接口
  const statusRes = await app.inject('/api/mcp/flow/flow/status')
  assert.equal(statusRes.statusCode, 200)
  assert.equal(statusRes.json().flow.logged_in, true)
  assert.equal(statusRes.json().flow.credits, 1200)

  // 4. 图片工作室通过 mcp://flow 生成 2 张图片（无需 API Key）
  const imgRes = await app.inject({
    method: 'POST',
    url: '/api/images/generate',
    payload: {
      config: { baseUrl: 'mcp://flow', apiKey: '', model: 'Nano Banana 3' },
      prompt: '阳光下的橘猫',
      size: '1792x1024',
      n: 2,
      references: [dataUrl(PNG)],
    },
  })
  assert.equal(imgRes.statusCode, 202)
  const imgJobId = imgRes.json().id
  let imgJob
  for (let i = 0; i < 40; i++) {
    imgJob = (await app.inject(`/api/images/jobs/${imgJobId}`)).json()
    if (imgJob.status !== 'running') break
    await new Promise(r => setTimeout(r, 25))
  }
  assert.equal(imgJob.status, 'done', imgJob.error || 'image job did not finish')
  const imgItems = imgJob.items
  assert.equal(imgItems.length, 2)
  assert.equal(existsSync(join(imgDir, `${imgItems[0].id}.png`)), true)
  assert.equal(readdirSync(tmpDir).length, 0) // 临时参考图已清理

  // 5. 视频工作室通过 mcp://flow 创建视频 → 首次 sync(running 45%) → 二次 sync(completed + 落盘)
  const vidCreate = await app.inject({
    method: 'POST',
    url: '/api/videos/generate',
    payload: {
      config: { baseUrl: 'mcp://flow', apiKey: '', model: 'Omni 1.2 Flash' },
      prompt: '海浪拍岸',
      size: '1280x720',
      seconds: '8',
      reference: dataUrl(PNG),
    },
  })
  assert.equal(vidCreate.statusCode, 201)
  const vidItem = vidCreate.json()
  assert.equal(vidItem.status, 'queued')

  const sync1 = (await app.inject({ method: 'POST', url: `/api/videos/${vidItem.id}/sync`, payload: {} })).json()
  assert.equal(sync1.status, 'in_progress')
  assert.equal(sync1.progress, 45)

  const sync2 = (await app.inject({ method: 'POST', url: `/api/videos/${vidItem.id}/sync`, payload: {} })).json()
  assert.equal(sync2.status, 'completed')
  assert.equal(sync2.hasFile, true)
  assert.deepEqual(readFileSync(join(vidDir, `${vidItem.id}.mp4`)), MP4)
  assert.equal(readdirSync(tmpDir).length, 0) // 视频临时首帧也已清理

  // 6. 断开并删除服务
  const disc = await app.inject({ method: 'POST', url: '/api/mcp/servers/flow/disconnect' })
  assert.equal(disc.json().server.status, 'disconnected')
  const del = await app.inject({ method: 'DELETE', url: '/api/mcp/servers/flow' })
  assert.equal(del.json().deleted, 1)
})

test('Flow 容错：未打开项目自动新建项目；出图后下载丢卡片自动 0 积分 flow_download 补拉', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-mcp-recover-'))
  const outPng = join(dir, 'recovered.png')
  writeFileSync(outPng, PNG)

  const calls = []
  const fakeMcp = {
    async callTool(serverId, name, args) {
      calls.push({ serverId, name, args })
      if (name === 'flow_status') {
        return { isError: false, parsed: { flow: { signedIn: true, inProject: false } } }
      }
      if (name === 'flow_new_project') {
        return { isError: false, parsed: { ok: true } }
      }
      if (name === 'flow_generate') {
        return { isError: false, parsed: { jobs: [{ id: 'j-recover', status: 'queued' }] } }
      }
      if (name === 'flow_wait') {
        return {
          isError: false,
          parsed: {
            finished: true,
            jobs: [{
              id: 'j-recover',
              status: 'failed',
              prompt: '动漫小猫.',
              files: [],
              error: 'The finished tile is no longer in the grid ("动漫小猫."). The media is still in Flow: flow_download fetches it without spending credits again.',
            }],
          },
        }
      }
      if (name === 'flow_download') {
        return { isError: false, parsed: { dir, files: [outPng] } }
      }
      return { isError: true, text: 'unexpected ' + name }
    },
  }

  const app = Fastify()
  const mcpFlow = registerMcpFlow(app, fakeMcp, { tempDir: join(dir, 'tmp') })
  await app.ready()
  t.after(() => app.close())

  const buffers = await mcpFlow.generateImages('flow', { model: 'Nano Banana 3' }, { prompt: '动漫小猫', size: '1024x1024', n: 1, references: [] })
  assert.equal(buffers.length, 1)
  assert.deepEqual(buffers[0].buffer, PNG)
  assert.equal(calls.some(c => c.name === 'flow_new_project'), true)
  const dl = calls.find(c => c.name === 'flow_download')
  assert.ok(dl)
  assert.deepEqual(dl.args.assets, ['动漫小猫.'])
})
