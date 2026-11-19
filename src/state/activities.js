import { computed, shallowRef } from 'vue'

// 灵动岛活动注册中心：各模块把“怎么描述自己”和“怎么响应操作”注册进来，岛只负责展示。
//
// 活动（Activity）字段：
//   id, kind('timer'|'music'|'download'|'transcribe'…), title, subtitle, detail, short(胶囊里的简短文字)
//   status('running'|'paused'|'done'|'failed'), progress(0..1 或 null), endsAt/left/total(倒计时类)
//   priority(越大越靠前，决定胶囊显示谁), cover, extra(某类活动专用数据)
//   actions: [{ id, label, icon('pause'|'play'|'previous'|'next'|'open'|'cancel'), primary, reveal }]
//
// describe() 在 computed 里执行，读到的响应式数据变化时会自动重新发布；可以返回一项、数组或 null。
// run(actionId, activity) 响应岛上点击的按钮。

const sources = shallowRef(new Map())

export function registerActivitySource(id, { describe, run }) {
  const next = new Map(sources.value)
  next.set(id, { describe, run })
  sources.value = next
  return () => {
    if (!sources.value.has(id)) return
    const remaining = new Map(sources.value)
    remaining.delete(id)
    sources.value = remaining
  }
}

const withSource = computed(() => [...sources.value].flatMap(([source, { describe }]) =>
  [].concat(describe() ?? []).map(activity => ({ ...activity, source }))
).sort((a, b) => (b.priority || 0) - (a.priority || 0)))

/** 发给灵动岛的活动列表（不含内部的 source 字段） */
export const activities = computed(() => withSource.value.map(({ source, ...activity }) => activity))

export async function runActivityAction(activityId, actionId, value) {
  const activity = withSource.value.find(item => item.id === activityId)
  const source = activity && sources.value.get(activity.source)
  if (!source?.run) return
  const { source: _source, ...plain } = activity
  await source.run(actionId, plain, value)
}
