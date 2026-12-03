import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { combatGuide, loadCombatReference } from '../server/lib/drama-combat.js'
import { normalizeLocks } from '../server/lib/drama-presets.js'

test('drama combat: tier lock normalizes and defaults to auto', () => {
  assert.equal(normalizeLocks({}).combatTier, 'auto')
  assert.equal(normalizeLocks({ combatTier: 'R3' }).combatTier, 'R3')
  assert.equal(normalizeLocks({ combatTier: 'R9' }).combatTier, 'auto')
})

test('drama combat: guide per tier, none is empty, auto lists all tiers', () => {
  const empty = mkdtempSync(join(tmpdir(), 'combat-none-'))
  try {
    assert.equal(combatGuide('none'), '')
    const auto = combatGuide('auto', { skillsDir: empty })
    assert.match(auto, /R1 写实克制/)
    assert.match(auto, /R3 玄幻大招/)
    const r1 = combatGuide('R1', { skillsDir: empty })
    assert.match(r1, /项目锁定 R1 写实克制/)
    assert.match(r1, /动力链/)
    assert.doesNotMatch(r1, /规则库节选/) // 没装套装时只用内置要点
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})

test('drama combat: loads and truncates skill references when installed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'combat-skills-'))
  try {
    mkdirSync(join(dir, 'sd-xuanhuan-engine', 'references'), { recursive: true })
    writeFileSync(join(dir, 'sd-xuanhuan-engine', 'references', 'core-combat-laws.md'), `---\nname: x\n---\n# 玄幻铁律\n${'剑'.repeat(9000)}`)
    const ref = loadCombatReference('R3', { skillsDir: dir, budget: 1000 })
    assert.match(ref, /《core-combat-laws\.md》节选/)
    assert.doesNotMatch(ref, /name: x/)
    assert.ok(ref.length < 1200)
    assert.match(combatGuide('R3', { skillsDir: dir }), /规则库节选/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
