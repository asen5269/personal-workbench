import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createWorkbenchMcpServer } from '../server/lib/mcp-server-core.js'
import { MCP_EXPOSE_KEY, MCP_MODELS_KEY } from '../server/lib/mcp-expose.js'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body')])
const parseText = res => JSON.parse(res.content[0].text)

test('真实 stdio 进程：连接 server/mcp-server.js 验证 30 个工具、业务读写、权限动态拦截与隐私隔离', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'workbench-mcp-server-'))
  const scriptPath = resolve(join(import.meta.dirname, '../server/mcp-server.js'))

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [scriptPath],
    env: { ...process.env, WORKBENCH_DATA_DIR: dataDir },
    stderr: 'pipe',
  })
  const client = new Client({ name: 'test-agent', version: '1.0.0' }, { capabilities: {} })
  await client.connect(transport)
  t.after(async () => {
    await client.close().catch(() => {})
    await transport.close().catch(() => {})
  })

  // 1. 列出工具并验证不包含任何密码库 / 财务 / 备份工具
  const listed = await client.listTools()
  const names = listed.tools.map(x => x.name)
  assert.equal(names.length, 30)
  assert.equal(names.some(n => /vault|finance|backup|customer|password/i.test(n)), false)

  // 2. 笔记读写
  const savedNote = parseText(await client.callTool({
    name: 'workbench_notes_save',
    arguments: { title: 'MCP 测试笔记', content: '这是外部 Agent 写入的内容', category: '研发' },
  }))
  assert.equal(savedNote.saved, true)
  const noteDetail = parseText(await client.callTool({ name: 'workbench_notes_get', arguments: { id: savedNote.id } }))
  assert.equal(noteDetail.title, 'MCP 测试笔记')

  // 3. 待办任务管理
  const createdTask = parseText(await client.callTool({
    name: 'workbench_tasks_manage',
    arguments: { action: 'create', title: '接入 Codex MCP', list: '工作', important: true },
  }))
  assert.equal(createdTask.title, '接入 Codex MCP')
  const completedTask = parseText(await client.callTool({
    name: 'workbench_tasks_manage',
    arguments: { action: 'complete', id: createdTask.id },
  }))
  assert.ok(completedTask.doneAt || completedTask.task?.doneAt)
  const taskList = parseText(await client.callTool({ name: 'workbench_tasks_list', arguments: { list: '工作' } }))
  assert.equal(taskList.count, 1)

  // 4. 无限画布自动排布追加卡片与连线
  const added = parseText(await client.callTool({
    name: 'workbench_canvas_add_nodes',
    arguments: {
      title: 'Agent 分镜板',
      nodes: [
        { id: 't1', type: 'text', data: { text: '赛博朋克雨夜' } },
        { id: 'i1', type: 'image', data: { prompt: '霓虹街道上的橘猫', ratio: '16:9' } },
      ],
      edges: [{ source: 't1', target: 'i1' }],
    },
  }))
  assert.equal(added.totalNodes, 2)
  assert.equal(added.totalEdges, 1)
  const canvasDetail = parseText(await client.callTool({ name: 'workbench_canvas_get', arguments: { id: added.canvasId } }))
  assert.equal(canvasDetail.title, 'Agent 分镜板')
  assert.equal(canvasDetail.edges.length, 1)

  // 5. 短剧与小说
  const dramaProj = parseText(await client.callTool({
    name: 'workbench_drama_upsert',
    arguments: { action: 'create_project', data: { title: 'MCP 漫剧测试' } },
  }))
  const dramaId = dramaProj.project?.id || dramaProj.id
  assert.ok(dramaId)
  const ep = parseText(await client.callTool({
    name: 'workbench_drama_upsert',
    arguments: { action: 'upsert_episode', projectId: dramaId, data: { title: '第一集：雨夜登场', script_md: '# 第一集' } },
  }))
  assert.ok(ep.id)

  const novel = parseText(await client.callTool({
    name: 'workbench_novel_upsert',
    arguments: { action: 'create_novel', data: { title: 'AI 架构师' } },
  }))
  const novelId = novel.novel?.id || novel.id
  assert.ok(novelId)
  const chap = parseText(await client.callTool({
    name: 'workbench_novel_upsert',
    arguments: { action: 'upsert_chapter', novelId, data: { title: '第一章 启程', content: '夜色渐深。' } },
  }))
  assert.ok(chap.id)

  // 6. 资料库建目录
  const folder = parseText(await client.callTool({
    name: 'workbench_library_list',
    arguments: { action: 'mkdir', name: 'Agent输出' },
  }))
  assert.equal(folder.name, 'Agent输出')

  // 7. 实时权限热更新（无需重启 MCP 进程）
  const db = new Database(join(dataDir, 'workbench.db'))
  t.after(() => db.close())
  // 关闭 canvas 模块
  db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(MCP_EXPOSE_KEY, JSON.stringify({
      enabled: true,
      shareModels: true,
      modules: { canvas: false, media: true, creative: true, productivity: true, tools: true },
    }))
  const afterDisableCanvas = await client.listTools()
  assert.equal(afterDisableCanvas.tools.some(x => x.name.startsWith('workbench_canvas_')), false)
  const blocked = await client.callTool({ name: 'workbench_canvas_list', arguments: {} })
  assert.equal(blocked.isError, true)
  assert.match(blocked.content[0].text, /未开放/)

  // 关闭总开关
  db.prepare('UPDATE app_settings SET value=? WHERE key=?')
    .run(JSON.stringify({ enabled: false, shareModels: false, modules: { canvas: true, media: true, creative: true, productivity: true, tools: true } }), MCP_EXPOSE_KEY)
  assert.equal((await client.listTools()).tools.length, 0)
})

test('模型共享与生图调用：不泄露明文 API Key，生成后自动落盘并返回本机路径', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'workbench-mcp-media-'))
  const fetchImpl = async url => {
    if (String(url).endsWith('/images/generations')) {
      return new Response(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ error: { message: 'unexpected ' + url } }), { status: 500 })
  }

  const inst = await createWorkbenchMcpServer({ dataDir, fetchImpl })
  t.after(() => inst.close())

  // 写入共享模型配置（含敏感 apiKey）
  inst.settings.set(MCP_MODELS_KEY, {
    chat: [],
    image: [{ id: 'img-1', label: '测试画图', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-super-secret-999', model: 'gpt-image-2', isDefault: true }],
    video: [],
    updatedAt: Date.now(),
  })

  // 1. 列出共享模型：确认绝不泄露 apiKey
  const listReq = await inst.server._requestHandlers.get('tools/call')({
    method: 'tools/call',
    params: { name: 'workbench_models_list', arguments: {} },
  })
  const rawText = listReq.content[0].text
  assert.equal(rawText.includes('sk-super-secret-999'), false)
  const models = JSON.parse(rawText)
  assert.equal(models.image.length, 1)
  assert.equal(models.image[0].source, 'api.example.com')

  // 2. 通过 MCP 生图：无需传 apiKey，自动落盘并返回本地路径
  const genRes = await inst.server._requestHandlers.get('tools/call')({
    method: 'tools/call',
    params: { name: 'workbench_image_generate', arguments: { prompt: '清晨湖面', size: '1024x1024' } },
  })
  assert.equal(Boolean(genRes.isError), false, genRes.content[0].text)
  const genData = JSON.parse(genRes.content[0].text)
  assert.equal(genData.items.length, 1)
  assert.equal(existsSync(genData.items[0].filePath), true)
})
