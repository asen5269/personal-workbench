import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { registerKnowledge, parseMarkdownMeta, normalizeRelPath } from '../server/lib/knowledge.js'

test('parseMarkdownMeta extracts wikilinks, tags, headings and ignores code fences', () => {
  const md = `# 标题一
引用 [[笔记A]] 和 [[目录/笔记B|别名]]，图片 ![[attachments/a.png]] 不算双链。
正文含 #效率 #Obsidian/技巧

\`\`\`js
const fake = '[[不应该被提取]] #假标签'
\`\`\`

## 二级标题
`
  const meta = parseMarkdownMeta(md)
  assert.deepEqual(meta.links, ['笔记A', '目录/笔记B'])
  assert.deepEqual(meta.tags, ['效率', 'Obsidian/技巧'])
  assert.equal(meta.headings.length, 2)
  assert.equal(meta.headings[0].text, '标题一')
  assert.equal(meta.headings[1].level, 2)
  assert.throws(() => normalizeRelPath('../secret.md'))
})

test('knowledge routes require Obsidian vault connection, discover vaults, and manage notes/backlinks', async t => {
  const obsVault = await mkdtemp(join(tmpdir(), 'workbench-obsidian-vault-'))
  const plainDir = await mkdtemp(join(tmpdir(), 'workbench-plain-dir-'))
  const cfgDir = await mkdtemp(join(tmpdir(), 'workbench-obs-cfg-'))
  await mkdir(join(obsVault, '.obsidian'), { recursive: true })
  const obsCfgPath = join(cfgDir, 'obsidian.json')
  await writeFile(obsCfgPath, JSON.stringify({
    vaults: { v1: { path: obsVault, ts: Date.now(), open: true } },
  }), 'utf8')

  const db = new Database(':memory:')
  const app = Fastify()
  const kv = new Map()
  const settings = { get: k => kv.get(k), set: (k, v) => kv.set(k, v) }
  registerKnowledge(app, db, { settings, obsidianConfigPath: obsCfgPath })
  await app.ready()
  t.after(async () => {
    await app.close()
    db.close()
    await rm(obsVault, { recursive: true, force: true })
    await rm(plainDir, { recursive: true, force: true })
    await rm(cfgDir, { recursive: true, force: true })
  })

  // 未连接时返回 connected=false，并自动发现本机 Obsidian 仓库
  const initial = (await app.inject({ method: 'GET', url: '/api/knowledge/tree' })).json()
  assert.equal(initial.connected, false)
  assert.equal(initial.vaults.length, 1)
  assert.equal(initial.vaults[0].path, obsVault)

  // 普通非 Obsidian 目录（无 .obsidian）应被拒绝
  const bad = await app.inject({ method: 'POST', url: '/api/knowledge/vault', payload: { path: plainDir } })
  assert.equal(bad.statusCode, 400)

  // 连接真正的 Obsidian 仓库
  const ok = await app.inject({ method: 'POST', url: '/api/knowledge/vault', payload: { path: obsVault } })
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.json().connected, true)

  // 新建两篇互相双链的笔记，验证出链、反向链接与全文搜索
  const n1 = await app.inject({ method: 'POST', url: '/api/knowledge/note', payload: { dir: '专题', title: '杨虎城', content: '# 杨虎城\n参见 [[西安事变]] #民国\n' } })
  assert.equal(n1.statusCode, 200)
  const n2 = await app.inject({ method: 'POST', url: '/api/knowledge/note', payload: { dir: '专题', title: '西安事变', content: '# 西安事变\n核心人物：[[杨虎城]]\n' } })
  assert.equal(n2.statusCode, 200)

  const detail = (await app.inject({ method: 'GET', url: '/api/knowledge/note?path=' + encodeURIComponent('专题/西安事变.md') })).json()
  assert.equal(detail.outlinks[0].title, '杨虎城')
  assert.equal(detail.backlinks.length, 1)
  assert.equal(detail.backlinks[0].title, '杨虎城')

  const search = (await app.inject({ method: 'GET', url: '/api/knowledge/search?q=' + encodeURIComponent('核心人物') })).json()
  assert.equal(search.items.length, 1)
  assert.equal(search.items[0].title, '西安事变')

  // 重命名、删除、断开连接
  const renamed = await app.inject({ method: 'POST', url: '/api/knowledge/rename', payload: { from: '专题/西安事变.md', to: '专题/双十二事变' } })
  assert.equal(renamed.statusCode, 200)
  assert.equal(renamed.json().to, '专题/双十二事变.md')
  const del = await app.inject({ method: 'DELETE', url: '/api/knowledge/item?path=' + encodeURIComponent('专题/双十二事变.md') })
  assert.equal(del.json().deleted, 1)

  const disc = await app.inject({ method: 'POST', url: '/api/knowledge/vault', payload: { path: '' } })
  assert.equal(disc.json().connected, false)
})
