// 稿子转写的历史记录：每次转写完成后自动留一份（原稿、设置、结果），在页面上可以随时找回、恢复或删除。
//   GET    /api/rewrite/history        列表（不含原稿全文和结果全文，只有摘要）
//   GET    /api/rewrite/history/:id    一条的完整内容
//   DELETE /api/rewrite/history/:id    删除一条
//   DELETE /api/rewrite/history        清空
// 只保存最近 LIMIT 条。这里不保存 API Key，也不保存自定义的系统提示词，只记下“用过自定义提示词”这件事。
import { httpError } from './http-error.js'

const LIMIT = 100

export function registerRewriteHistory(app, db) {
  db.exec(`CREATE TABLE IF NOT EXISTS rewrite_history (
    id TEXT PRIMARY KEY, created INTEGER NOT NULL, mode TEXT NOT NULL, platform TEXT, style TEXT, length_id TEXT, extra TEXT,
    title TEXT, source TEXT NOT NULL, result TEXT NOT NULL, custom INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS rewrite_history_created ON rewrite_history(created DESC);`)

  const insert = db.prepare('INSERT INTO rewrite_history (id,created,mode,platform,style,length_id,extra,title,source,result,custom) VALUES (@id,@created,@mode,@platform,@style,@length_id,@extra,@title,@source,@result,@custom)')
  const trim = db.prepare('DELETE FROM rewrite_history WHERE id NOT IN (SELECT id FROM rewrite_history ORDER BY created DESC, rowid DESC LIMIT ?)')

  /** 转写完成后记一条。整理文字稿、提炼要点没有平台和风格，对应字段为空。 */
  function record({ mode, platform, style, length, extra, title, text, result, custom }) {
    const byPlatform = mode === 'rewrite' || mode === 'create'
    const id = crypto.randomUUID()
    db.transaction(() => {
      insert.run({
        id, created: Date.now(), mode,
        platform: byPlatform ? platform : null, style: byPlatform ? style || null : null,
        // 篇幅只对改写和想法出稿有意义；整理文字稿、提炼要点不记
        length_id: byPlatform ? length || null : null,
        extra: extra || null,
        // 想法出稿没有“来源标题”
        title: mode === 'create' ? null : title || null,
        source: text, result, custom: custom ? 1 : 0,
      })
      trim.run(LIMIT)
    })()
    return id
  }

  const summary = `id, created, mode, platform, style, length_id AS lengthId, title, custom,
    substr(source,1,60) AS sourceHead, length(source) AS sourceLength, substr(result,1,120) AS preview, length(result) AS resultLength`

  app.get('/api/rewrite/history', () => ({
    items: db.prepare(`SELECT ${summary} FROM rewrite_history ORDER BY created DESC, rowid DESC LIMIT ?`).all(LIMIT).map(item => ({ ...item, custom: !!item.custom })),
    limit: LIMIT,
  }))

  app.get('/api/rewrite/history/:id', req => {
    const item = db.prepare('SELECT id, created, mode, platform, style, length_id AS lengthId, extra, title, source, result, custom FROM rewrite_history WHERE id=?').get(req.params.id)
    if (!item) throw httpError(404, '这条记录已经不存在')
    return { ...item, custom: !!item.custom }
  })

  app.delete('/api/rewrite/history/:id', req => ({ deleted: db.prepare('DELETE FROM rewrite_history WHERE id=?').run(req.params.id).changes }))
  app.delete('/api/rewrite/history', () => ({ deleted: db.prepare('DELETE FROM rewrite_history').run().changes }))

  return { record }
}
