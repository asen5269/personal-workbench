import test from 'node:test'
import assert from 'node:assert/strict'
import { combatGuide, loadCombatReference } from '../server/lib/drama-combat.js'
import { normalizeLocks } from '../server/lib/drama-presets.js'

test('drama combat: tier lock normalizes and defaults to auto', () => {
  assert.equal(normalizeLocks({}).combatTier, 'auto')
  assert.equal(normalizeLocks({ combatTier: 'R3' }).combatTier, 'R3')
  assert.equal(normalizeLocks({ combatTier: 'R9' }).combatTier, 'auto')
})

test('drama combat: guide per tier, none is empty, auto lists all tiers', () => {
  assert.equal(combatGuide('none'), '')
  const auto = combatGuide('auto')
  assert.match(auto, /R1 写实克制/)
  assert.match(auto, /R3 玄幻大招/)
  const r1 = combatGuide('R1')
  assert.match(r1, /项目锁定 R1 写实克制/)
  assert.match(r1, /动力链/)
  assert.match(r1, /内置打戏规则库细则/)
})

test('drama combat: loads and truncates built-in references with budget', () => {
  const customDocs = {
    'core-combat-laws.md': `---\nname: x\n---\n# 玄幻铁律\n${'剑'.repeat(9000)}`,
    'xuanhuan-elements-vfx.md': '三层复合元素',
  }
  const ref = loadCombatReference('R3', { docs: customDocs, budget: 1000 })
  assert.match(ref, /《core-combat-laws\.md》节选/)
  assert.doesNotMatch(ref, /name: x/)
  assert.ok(ref.length < 1200)
  assert.match(combatGuide('R3', { docs: customDocs, budget: 1000 }), /内置打戏规则库细则/)
})
