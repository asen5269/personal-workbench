import test from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { runQualityCheck, normalizePunctuation, analyzeStats, runBookAudit } from '../server/lib/novel-quality.js'
import { registerNovel, buildChapterContext } from '../server/lib/novel.js'

test('novel-quality: detects degeneration, AI patterns, and normalizes punctuation', () => {
  const bad = `
他深吸一口气，眼中闪过一丝冷意，缓缓抬头，嘴角勾起一抹微微的弧度，仿佛一切都唾手可得。
这不是巧合，而是一种宿命的安排。这不是逃避，而是蓄谋已久的反击。这不是妥协，而是新的开始。
他声音不大，却带着不容置疑的压迫感。
细纲里写着这一段要留章尾钩子。
没人知道，真正的较量才刚刚开始
`.trim()

  const report = runQualityCheck(bad)
  assert.ok(report.score < 70, `expected low score, got ${report.score}`)
  assert.ok(report.summary.blocking >= 2, 'should flag meta-leak and truncation')
  assert.ok(report.findings.some(f => f.type === 'meta-leak'))
  assert.ok(report.findings.some(f => f.type === 'truncation'))
  assert.ok(report.findings.some(f => f.type === 'voice-contrast'))
  assert.ok(report.findings.some(f => f.type === 'trailer-ending'))
  assert.ok(report.findings.some(f => f.type === 'not-is-comparison'))

  const norm = normalizePunctuation('他停住脚步...\n---\n“等等—别走！”')
  assert.equal(norm.changed, true)
  assert.equal(norm.output, '他停住脚步……\n“等等——别走！”')

  const stats = analyzeStats('“你来了？”\n\n他把茶杯放下，推到桌沿。')
  assert.ok(stats.wordCount > 10)
  assert.equal(stats.paragraphCount, 2)
  assert.ok(stats.dialogueRatio > 0)
})

test('novel API: full CRUD, checkpoints rollback, minimal context & chapter commit', async () => {
  const db = new Database(':memory:')
  const app = Fastify()

  const mockFetch = async () => ({
    ok: true,
    json: async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            summary: '林渊在雨夜茶馆接下旧案委托，发现死者留下的铜钥匙。',
            hook: '铜钥匙内侧刻着林渊失踪三年的师父的名字。',
            characterUpdates: [{ name: '林渊', current_state: '持有铜钥匙，正前往城北旧档案室' }],
            newForeshadowing: [{ title: '铜钥匙刻字之谜', detail: '为何师父的名字出现在死者遗物上', importance: 'high' }],
            foreshadowingUpdates: [],
            readerKnownEvents: [{ story_time: '秋分雨夜', title: '茶馆接案', detail: '拿到铜钥匙' }],
            authorTruthCandidates: [{ title: '师父假死真相', detail: '师父三年前卧底进入幕后组织' }],
          }),
        },
      }],
    }),
  })

  registerNovel(app, db, { fetchImpl: mockFetch })
  await app.ready()

  const call = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload })
    let body
    try { body = r.json() } catch { body = r.body }
    return { status: r.statusCode, body }
  }

  try {
    // 1. 开书（带初始角色与章节）
    const created = await call('POST', '/api/novels', {
      title: '长夜案卷',
      genre: '悬疑推理',
      platform: '起点',
      characters: [{ name: '林渊', role: 'protagonist', personality: '冷静克制', current_state: '在茶馆避雨' }],
      chapters: [{ idx: 1, title: '雨夜来客', outline: '雨夜接下旧案', cast: ['林渊'] }],
    })
    assert.equal(created.status, 200)
    const novelId = created.body.id

    // 2. 获取单书数据
    const detail = await call('GET', `/api/novels/${novelId}`)
    assert.equal(detail.status, 200)
    assert.equal(detail.body.characters.length, 1)
    assert.equal(detail.body.chapters.length, 1)
    const chId = detail.body.chapters[0].id

    // 3. 保存正文 + 创建检查点 + 修改 + 回滚
    const v1Text = '秋雨顺着檐角滴落，林渊推开茶馆木门，把那把冰凉的铜钥匙压在账本下面。桌对面的男人抬起眼，递来一张泛黄的旧照片，照片背面写着城北档案室的门牌号。'
    await call('PUT', `/api/novels/${novelId}/chapters/${chId}`, { content: v1Text })
    const cp = await call('POST', `/api/novels/${novelId}/chapters/${chId}/checkpoints`, { label: '初稿' })
    assert.equal(cp.status, 200)

    await call('PUT', `/api/novels/${novelId}/chapters/${chId}`, { content: '被改坏的版本。' })
    const restored = await call('POST', `/api/novels/${novelId}/chapters/${chId}/checkpoints/${cp.body.id}/restore`)
    assert.equal(restored.status, 200)
    assert.equal(restored.body.content, v1Text)

    // 4. 章节一键入账（Chapter Commit）
    const committed = await call('POST', `/api/novels/${novelId}/chapters/${chId}/commit`, {
      config: { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'gpt-4o-mini' },
    })
    assert.equal(committed.status, 200)
    assert.equal(committed.body.applied.characterUpdates, 1)
    assert.equal(committed.body.applied.newForeshadowing, 1)
    assert.equal(committed.body.applied.timelineEvents, 2)

    // 5. 验证第二章最小上下文自动隔离作者真相并继承新状态
    const ch2 = await call('POST', `/api/novels/${novelId}/chapters`, { idx: 2, title: '旧档案室' })
    const ctx = buildChapterContext(db, novelId, ch2.body.id)
    assert.equal(ctx.recentChapters.length, 1)
    assert.match(ctx.recentChapters[0].summary, /铜钥匙/)
    assert.match(ctx.activeCharacters[0].current_state, /城北旧档案室/)
    assert.equal(ctx.activeForeshadowing.length, 1)
    assert.equal(ctx.hiddenTruths.length, 1)
    assert.equal(ctx.hiddenTruths[0].title, '师父假死真相')

    // 6. 验证导出 TXT / Markdown
    const expTxt = await call('GET', `/api/novels/${novelId}/export?format=txt`)
    assert.equal(expTxt.status, 200)
    assert.match(expTxt.body, /长夜案卷/)
    const expMd = await call('GET', `/api/novels/${novelId}/export?format=md`)
    assert.equal(expMd.status, 200)
    assert.match(expMd.body, /铜钥匙刻字之谜/)

    // 7. 验证全书审读报告接口
    const report = await call('GET', `/api/novels/${novelId}/report`)
    assert.equal(report.status, 200)
    assert.equal(report.body.summary.totalChapters, 2)
    assert.equal(report.body.characterPresence[0].name, '林渊')
  } finally {
    await app.close()
    db.close()
  }
})

test('runBookAudit: detects presence gaps, unlanded catchphrases, quote imbalance, and repeated phrases', () => {
  const mk = (idx, content) => ({ id: `c${idx}`, idx, title: `第${idx}章`, content, word_count: content.length, status: 'draft' })
  const filler = '秋雨顺着青瓦缓缓淌落，街角灯笼在风里摇晃不定。'.repeat(60)
  const report = runBookAudit({
    novel: { chapter_words: 1500 },
    characters: [
      { id: '1', name: '林渊', role: 'protagonist', catchphrase: '别急' },
      { id: '2', name: '顾沉', role: 'supporting', catchphrase: '有意思' },
    ],
    chapters: [
      mk(1, `顾沉笑了笑，顾沉递来茶杯，顾沉说：“别急。”${filler}`),
      mk(2, `林渊独自走在巷口。${filler}`),
      mk(3, `林渊推开旧档案室木门。${filler}`),
      mk(4, `林渊翻开卷宗，“不对劲。${filler}`),
      mk(5, `林渊收起铜钥匙。${filler}`),
      mk(6, `顾沉再次现身茶馆。${filler}`),
    ],
    foreshadowing: [],
  })
  assert.equal(report.presenceGaps.length, 1, 'should detect 顾沉 absent for 4 chapters')
  assert.equal(report.presenceGaps[0].name, '顾沉')
  assert.equal(report.summary.quoteIssues, 1, 'chapter 4 has unbalanced quote')
  assert.equal(report.summary.unlandedCatchphrases, 1, '顾沉 catchphrase never appeared')
  assert.ok(report.repeatedPhrases.length > 0, 'should detect repeated phrases')
})
