import test from 'node:test'
import assert from 'node:assert/strict'
import { episodeAssetIds } from '../src/utils/drama-episode-assets.js'

test('drama episode assets: origin episode, shot binding, or name in script', () => {
  const assets = [
    { id: 'a', name: '陈砚（高三）' },
    { id: 'b', name: '周凯' },
    { id: 'c', name: '高三七班教室', first_episode_id: 'ep1' },
    { id: 'd', name: '老校长' },
    { id: 'e', name: '旧城区 · 天台' },
  ]
  const ep1 = { id: 'ep1', script_md: '陈砚（平静）：你自己去。' }
  assert.deepEqual([...episodeAssetIds({ assets, episode: ep1, shots: [] })].sort(), ['a', 'c'])

  const ep2 = { id: 'ep2', script_md: '## EP002-SC001 外 · 天台 · 夜\n周凯：站住！' }
  const shots = [{ asset_ids: ['d'] }]
  assert.deepEqual([...episodeAssetIds({ assets, episode: ep2, shots })].sort(), ['b', 'd', 'e'])
  assert.equal(episodeAssetIds({ assets, episode: null }).size, 0)
})
