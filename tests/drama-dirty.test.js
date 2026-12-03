import test from 'node:test'
import assert from 'node:assert/strict'
import { createDirtyTracker, EPISODE_FIELDS } from '../src/utils/drama-dirty.js'

test('drama dirty tracker: first sight is baseline, edits become dirty, mark clears', () => {
  const tracker = createDirtyTracker(EPISODE_FIELDS)
  const ep = { id: 'e1', title: '离家', script_md: '# EP001', world_anchor: { era: '' } }
  tracker.reset([ep])
  assert.equal(tracker.isDirty(ep), false)

  ep.script_md += '\n新的一场'
  ep.world_anchor.era = '1998 年'
  assert.deepEqual(tracker.changed([ep]).map(e => e.id), ['e1'])

  tracker.mark(ep)
  assert.equal(tracker.isDirty(ep), false)

  // 不在字段列表里的变化（如服务器时间戳）不算改动
  ep.updated_at = 123
  assert.equal(tracker.isDirty(ep), false)
})

test('drama dirty tracker: typing during a save stays dirty', () => {
  const tracker = createDirtyTracker()
  const shot = { id: 's1', title: '拖箱抢地' }
  tracker.reset([shot])
  shot.title = '拖箱抢地 2'
  const sent = tracker.snapshot(shot)
  shot.title = '拖箱抢地 3' // 请求还没回来，用户又改了
  tracker.mark(shot, sent)
  assert.equal(tracker.isDirty(shot), true)
})

test('drama dirty tracker: unseen items are treated as fresh from the server', () => {
  const tracker = createDirtyTracker()
  tracker.reset([])
  const created = { id: 'new', title: '新镜头' }
  assert.equal(tracker.isDirty(created), false)
  created.title = '改过'
  assert.equal(tracker.isDirty(created), true)
  tracker.forget('new')
  assert.equal(tracker.isDirty(created), false)
})
