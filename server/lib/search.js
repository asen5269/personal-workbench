// 全局搜索：一次查待办、笔记、信息管理、书签、资料库、倒数日。不搜密码字段。
//   GET /api/search?q=关键词&limit=6

const strip = html => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
function snippet(text, q, size = 60) {
  const plain = strip(text), at = plain.toLowerCase().indexOf(q.toLowerCase())
  if (at < 0) return plain.slice(0, size)
  const start = Math.max(0, at - 18)
  return (start ? '…' : '') + plain.slice(start, start + size)
}
const tables = db => new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name))

export function registerSearch(app, db) {
  app.get('/api/search', (req, reply) => {
    const q = String(req.query.q || '').trim()
    if (!q) return { groups: [] }
    if (q.length > 100) return reply.code(400).send({ error: '关键词太长' })
    const limit = Math.max(1, Math.min(20, Number(req.query.limit) || 6))
    const has = tables(db), groups = []
    const match = expr => `instr(lower(${expr}), lower(@q)) > 0`

    if (has.has('tasks')) {
      const rows = db.prepare(`SELECT data FROM tasks WHERE ${match("coalesce(json_extract(data,'$.title'),'') || ' ' || coalesce(json_extract(data,'$.note'),'') || ' ' || coalesce(json_extract(data,'$.list'),'')")} ORDER BY (done_at IS NOT NULL), json_extract(data,'$.createdAt') DESC LIMIT @limit`).all({ q, limit })
      groups.push({ kind: 'task', items: rows.map(r => JSON.parse(r.data)).map(t => ({ id: t.id, title: t.title, detail: [t.doneAt ? '已完成' : '', t.list ? '#' + t.list : '', t.deadline ? t.deadline + ' 截止' : t.plannedOn || ''].filter(Boolean).join(' · ') || (t.note ? snippet(t.note, q) : ''), done: !!t.doneAt })) })
    }
    if (has.has('notes')) {
      const rows = db.prepare(`SELECT id, title, category, content, created FROM notes WHERE ${match("title || ' ' || content")} ORDER BY instr(lower(title), lower(@q)) = 0, created DESC LIMIT @limit`).all({ q, limit })
      groups.push({ kind: 'note', items: rows.map(n => ({ id: n.id, title: n.title, detail: snippet(n.content, q) || n.category, created: n.created })) })
    }
    if (has.has('entries')) {
      // 字段是自由的，数量不多，直接在内存里匹配；密码字段不参与搜索
      const needle = q.toLowerCase(), items = []
      for (const r of db.prepare('SELECT id, data FROM entries ORDER BY id DESC').all()) {
        const e = JSON.parse(r.data)
        const fields = (Array.isArray(e.fields) ? e.fields : []).filter(f => f.kind !== 'secret')
        const texts = [e.name, ...fields.map(f => f.value), ...(e.tags || []), strip(e.notes)].filter(Boolean).map(String)
        if (!texts.some(t => t.toLowerCase().includes(needle))) continue
        const first = fields.find(f => f.value)
        items.push({ id: r.id, title: e.name, tags: e.tags || [], detail: [e.tags?.[0], first?.value].filter(Boolean).join(' · ') })
        if (items.length >= limit) break
      }
      groups.push({ kind: 'entry', items })
    }
    if (has.has('bookmarks')) {
      const rows = db.prepare(`SELECT id, name, url, icon FROM bookmarks WHERE ${match("name || ' ' || url")} ORDER BY position LIMIT @limit`).all({ q, limit })
      groups.push({ kind: 'bookmark', items: rows.map(b => ({ id: b.id, title: b.name, detail: b.url.replace(/^https?:\/\//, '').replace(/\/$/, ''), url: b.url, icon: b.icon })) })
    }
    if (has.has('library_items')) {
      const rows = db.prepare(`SELECT id, parent, name, kind FROM library_items WHERE ${match('name')} ORDER BY kind DESC, created DESC LIMIT @limit`).all({ q, limit })
      groups.push({ kind: 'file', items: rows.map(f => ({ id: f.id, parent: f.parent, title: f.name, folder: f.kind === 'folder', detail: f.kind === 'folder' ? '文件夹' : '' })) })
    }
    if (has.has('countdowns')) {
      const rows = db.prepare(`SELECT id, data FROM countdowns WHERE ${match("json_extract(data,'$.title')")} LIMIT @limit`).all({ q, limit })
      groups.push({ kind: 'countdown', items: rows.map(r => { const c = JSON.parse(r.data); return { id: r.id, title: c.title, detail: c.date } }) })
    }
    if (has.has('snippets')) {
      const rows = db.prepare(`SELECT id, title, content FROM snippets WHERE ${match("title || ' ' || content")} ORDER BY uses DESC LIMIT @limit`).all({ q, limit })
      groups.push({ kind: 'snippet', items: rows.map(r => ({ id: r.id, title: r.title, detail: r.content.replace(/\s+/g, ' ').slice(0, 60), content: r.content })) })
    }
    return { groups: groups.filter(g => g.items.length) }
  })
}
