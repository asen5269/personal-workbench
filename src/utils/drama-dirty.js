// 剧本工坊的改动追踪：记住每个条目“最后一次和服务器一致”的样子，
// 用来判断哪些分集、镜头、资产、项目设置还没保存。

export const EPISODE_FIELDS = [
  'title', 'source_text', 'script_md', 'summary', 'target_seconds',
  'world_anchor', 'feed_md', 'previs_md', 'continuity_md', 'sheets',
]
export const PROJECT_FIELDS = ['title', 'visual_form', 'aspect_ratio', 'prompt_language', 'style_bible', 'locks', 'series_plan']

/** 把条目序列化成可比较的字符串；fields 为空时比较整个对象。 */
export function snapshotOf(item, fields = null) {
  if (!item) return ''
  if (!fields) return JSON.stringify(item)
  return JSON.stringify(fields.map(f => item[f] ?? null))
}

/**
 * 创建一个追踪器。第一次见到的条目视为“刚从服务器拿到”，直接记为基线，
 * 所以 AI 生成、新增后放进列表的条目不需要手动登记。
 */
export function createDirtyTracker(fields = null) {
  const base = new Map()
  return {
    snapshot: item => snapshotOf(item, fields),
    reset(items = []) {
      base.clear()
      for (const it of items) if (it?.id) base.set(it.id, snapshotOf(it, fields))
    },
    /** 保存成功后登记基线；传入发送时的快照，避免把请求途中的新输入当成已保存。 */
    mark(item, sentSnapshot) {
      if (item?.id) base.set(item.id, sentSnapshot ?? snapshotOf(item, fields))
    },
    forget(id) {
      base.delete(id)
    },
    isDirty(item) {
      if (!item?.id) return false
      const now = snapshotOf(item, fields)
      if (!base.has(item.id)) {
        base.set(item.id, now)
        return false
      }
      return base.get(item.id) !== now
    },
    changed(items = []) {
      return items.filter(it => this.isDirty(it))
    },
  }
}
