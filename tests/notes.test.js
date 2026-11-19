import test from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { registerNotes } from '../server/lib/notes.js'

test('笔记迁移、摘要分页、筛选、详情、时间保留及删除', async () => {
  const app = Fastify(), db = new Database(':memory:')
  registerNotes(app, db)
  try {
    const notes = Array.from({ length: 12 }, (_, i) => ({ id: String(i), title: `笔记${i}`, category: i % 2 ? '工作' : '学习', content: '正文'.repeat(200), contentHtml: '<p>完整正文</p>', created: i + 1 }))
    const imported = await app.inject({ method: 'POST', url: '/api/notes/import', payload: notes })
    assert.equal(imported.statusCode, 200)
    await app.inject({ method: 'POST', url: '/api/notes/import', payload: notes })
    let result = (await app.inject('/api/notes?size=10')).json()
    assert.equal(result.count, 12)
    assert.equal(result.items.length, 10)
    assert.equal(result.items[0].id, '11')
    assert.equal(result.items[0].contentHtml, undefined)
    assert.equal(result.items[0].content.length, 240)
    result = (await app.inject('/api/notes?page=2&size=10')).json()
    assert.equal(result.items.length, 2)
    result = (await app.inject('/api/notes?category=' + encodeURIComponent('工作') + '&start=5&end=10&full=1')).json()
    assert.deepEqual(result.items.map(n => n.id), ['7', '5'])
    assert.equal(result.items[0].contentHtml, '<p>完整正文</p>')
    await app.inject({ method: 'PUT', url: '/api/notes/11', payload: { ...notes[11], created: 999, title: '修改标题', updated: 123 } })
    const detail = (await app.inject('/api/notes/11')).json()
    assert.equal(detail.created, 12)
    assert.equal(detail.updated, undefined)
    assert.equal(detail.title, '修改标题')
    await app.inject({ method: 'DELETE', url: '/api/notes/11' })
    await app.inject({ method: 'POST', url: '/api/notes/import', payload: notes })
    assert.equal((await app.inject('/api/notes')).json().count, 11)
    assert.equal((await app.inject('/api/notes/11')).statusCode, 404)
    assert.equal((await app.inject('/api/notes?page=999')).json().page, 2)
    assert.equal((await app.inject({ method: 'POST', url: '/api/notes/import', payload: [...notes, {}] })).statusCode, 400)
  } finally { await app.close(); db.close() }
})

test('转写结果存成笔记：只写了 HTML 的旧数据会被还原，编辑器不再显示标签', async () => {
  const app = Fastify(), db = new Database(':memory:')
  registerNotes(app, db)
  try {
    const html = '<p><em>沈亢 · 语音转写，04:08，热词：影视解说 &amp; 好剧</em></p><p>你根本就不是王浩，我哪儿不是王浩呢？</p><p>比较：1 &lt; 2 &amp;&amp; 3 &gt; 2</p>'
    // 旧版前端：HTML 放在 content 里，没有 contentHtml
    await app.inject({ method: 'PUT', url: '/api/notes/a', payload: { id: 'a', title: '转写 · 视频', category: '工作', content: html } })
    const fixed = (await app.inject('/api/notes/a')).json()
    assert.equal(fixed.contentHtml, html)
    assert.equal(fixed.content, '沈亢 · 语音转写，04:08，热词：影视解说 & 好剧\n你根本就不是王浩，我哪儿不是王浩呢？\n比较：1 < 2 && 3 > 2')
    assert.doesNotMatch(fixed.content, /<\/?p>|<em>|&amp;|&lt;/)
    // 新版前端：content 是纯文字，contentHtml 是富文本，原样保存，不被改动
    await app.inject({ method: 'PUT', url: '/api/notes/b', payload: { id: 'b', title: '正常笔记', category: '工作', content: '第一段\n第二段', contentHtml: '<p>第一段</p><p>第二段</p>' } })
    const normal = (await app.inject('/api/notes/b')).json()
    assert.equal(normal.content, '第一段\n第二段')
    assert.equal(normal.contentHtml, '<p>第一段</p><p>第二段</p>')
    // 普通的纯文字笔记（不是 <p> 开头结尾）不受影响
    await app.inject({ method: 'PUT', url: '/api/notes/c', payload: { id: 'c', title: '随手记', category: '工作', content: '讲讲 <p> 标签怎么用' } })
    const plain = (await app.inject('/api/notes/c')).json()
    assert.equal(plain.content, '讲讲 <p> 标签怎么用')
    assert.equal(plain.contentHtml, undefined)
  } finally { await app.close(); db.close() }
})

test('启动时修复库里已经存在的这类笔记，并且只修一次', async () => {
  const db = new Database(':memory:')
  const first = Fastify()
  registerNotes(first, db)
  await first.close()
  const insert = db.prepare('INSERT INTO notes VALUES (@id,@title,@category,@content,@created,@data)')
  const add = note => insert.run({ ...note, data: JSON.stringify(note) })
  add({ id: 'broken', title: '转写 · 旧', category: '工作', content: '<p>第一句</p><p>第二句 &amp; 第三句</p>', created: 1 })
  add({ id: 'fine', title: '正常', category: '工作', content: '正文', contentHtml: '<p>正文</p>', created: 2 })
  add({ id: 'plain', title: '纯文字', category: '工作', content: '<p> 这只是一段文字', created: 3 })
  const app = Fastify()
  registerNotes(app, db)
  try {
    const broken = (await app.inject('/api/notes/broken')).json()
    assert.equal(broken.contentHtml, '<p>第一句</p><p>第二句 &amp; 第三句</p>')
    assert.equal(broken.content, '第一句\n第二句 & 第三句')
    // 列表和搜索用的 content 列也是纯文字了
    assert.equal(db.prepare("SELECT content FROM notes WHERE id='broken'").get().content, '第一句\n第二句 & 第三句')
    assert.equal((await app.inject('/api/notes/fine')).json().content, '正文')
    assert.equal((await app.inject('/api/notes/plain')).json().content, '<p> 这只是一段文字')
    // 再启动一次不会重复处理
    const again = Fastify()
    registerNotes(again, db)
    assert.equal((await again.inject('/api/notes/broken')).json().content, '第一句\n第二句 & 第三句')
    await again.close()
  } finally { await app.close(); db.close() }
})
