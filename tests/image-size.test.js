import test from 'node:test'
import assert from 'node:assert/strict'
import { RATIOS, TIERS, imageSize, matchSize, ratioShape, sizeLabel } from '../src/utils/image-size.js'

test('自适应不指定尺寸；1K 下的三个常用比例正好是 OpenAI 固定尺寸', () => {
  assert.equal(imageSize('auto', '4k'), '')
  assert.equal(imageSize('', '1k'), '')
  assert.equal(imageSize('1:1', '1k'), '1024x1024')
  assert.equal(imageSize('3:2', '1k'), '1536x1024')
  assert.equal(imageSize('2:3', '1k'), '1024x1536')
})

test('所有比例和分辨率的结果都满足灵活尺寸的约束，且比例基本准确', () => {
  for (const ratio of RATIOS.filter(r => r !== 'auto')) {
    for (const tier of TIERS) {
      const size = imageSize(ratio, tier)
      const [w, h] = size.split('x').map(Number)
      const label = `${ratio} ${tier} → ${size}`
      assert.ok(w % 16 === 0 && h % 16 === 0, `${label} 不是 16 的倍数`)
      assert.ok(Math.max(w, h) <= 3840, `${label} 最长边超过 3840`)
      assert.ok(w * h >= 655360 && w * h <= 8294400, `${label} 总像素越界`)
      assert.ok(Math.max(w, h) / Math.min(w, h) <= 3.0001, `${label} 长宽比超过 3:1`)
      const [rw, rh] = ratio.split(':').map(Number)
      assert.ok(Math.abs(w / h - rw / rh) / (rw / rh) < 0.04, `${label} 比例偏差太大`)
    }
  }
})

test('分辨率档位：同一比例下 1K < 2K < 4K；4K 的 16:9 是 3840x2160', () => {
  assert.equal(imageSize('16:9', '4k'), '3840x2160')
  for (const ratio of RATIOS.filter(r => r !== 'auto')) {
    const area = tier => imageSize(ratio, tier).split('x').reduce((a, b) => a * b, 1)
    assert.ok(area('1k') < area('2k') && area('2k') < area('4k'), ratio)
  }
  // 极端比例按最长边收缩，不会超过 3840
  assert.equal(imageSize('1:3', '4k'), '1280x3840')
  assert.equal(imageSize('3:1', '4k'), '3840x1280')
})

test('反查：size 能对应上比例和分辨率就返回，否则返回 null', () => {
  assert.deepEqual(matchSize(''), { ratio: 'auto', tier: '1k' })
  assert.deepEqual(matchSize('1536x1024'), { ratio: '3:2', tier: '1k' })
  assert.deepEqual(matchSize('3840x2160'), { ratio: '16:9', tier: '4k' })
  assert.equal(matchSize('1792x1024'), null)
})

test('比例示意图：最长边 22px，按比例缩放，不会细到看不见', () => {
  assert.deepEqual(ratioShape('1:1'), { width: 22, height: 22 })
  assert.deepEqual(ratioShape('16:9'), { width: 22, height: 12 })
  assert.deepEqual(ratioShape('9:16'), { width: 12, height: 22 })
  assert.equal(ratioShape('3:1').height, 7)
  assert.equal(ratioShape('1:3').width, 7)
  assert.equal(sizeLabel('1536x864'), '1536×864')
})
