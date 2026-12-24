import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  validateEpisodeScript,
  checkAssetBlocks,
  checkFeedGate,
  diffScriptFeed,
  checkPrevis,
  autofixFeedText,
} from '../server/lib/drama-qc.js'
import { buildBoardHtml } from '../server/lib/drama-board.js'
import { DIRECTOR_CARDS, findDirectorCard, findVideoModel, normalizeLocks, recommendDirectorCards } from '../server/lib/drama-presets.js'
import { sanitizeDramaImagePrompt } from '../src/utils/drama-prompt.js'
import { buildAssetBlocksMd, buildSynthesizedFeedMd } from '../server/lib/drama.js'
import { videoDurationBounds } from '../src/state/canvas.js'

test('drama-prompt: sanitizeDramaImagePrompt strips scheme meta annotations and engineering tags', () => {
  const dirty = [
    '16:9 横屏单幅 45° 正交等轴测实景空间站位图（二合一方案 C++：同时承担场景母版与初始站位参考），纯白无缝背景，完整保留四面通顶高墙。',
    '①【四面墙/边界空间坐标锚点】北墙居中设神龛。',
    '②【彩棋站位替换坐标】蓝色人偶站在供桌北侧。',
    '③【材质与有源光影】煤油灯柔和暖光。',
    '【负向约束】禁止现代灯具、水印。',
  ].join('\n')
  const cleaned = sanitizeDramaImagePrompt(dirty)
  assert.equal(cleaned.includes('二合一方案'), false)
  assert.equal(cleaned.includes('场景母版'), false)
  assert.equal(cleaned.includes('初始站位参考'), false)
  assert.equal(cleaned.includes('坐标锚点'), false)
  assert.equal(cleaned.includes('替换坐标'), false)
  assert.match(cleaned, /16:9 横屏单幅 45° 正交等轴测实景空间图，纯白无缝背景/)
  assert.match(cleaned, /空间布局：北墙居中设神龛/)
  assert.match(cleaned, /人物初始站位：蓝色人偶站在供桌北侧/)
  assert.match(cleaned, /禁止：现代灯具、水印/)

  const mdCpp = buildAssetBlocksMd({
    project: { title: '测试', locks: { sceneScheme: '二合一方案C++' } },
    assets: [
      { kind: 'scene', name: '正殿', extra: { assetNo: '图1' }, image_prompt: cleaned },
      { kind: 'prop', name: '铜印', extra: { assetNo: '图2' }, image_prompt: '16:9 横屏纯净单体静物图，居中展示，禁止手持。' },
    ],
  })
  assert.equal(checkAssetBlocks(mdCpp, { minBlocks: 2 }).ok, true)

  const mdGrid = buildAssetBlocksMd({
    project: { title: '测试', locks: { sceneScheme: '双图方案C+' } },
    assets: [
      { kind: 'scene', name: '正殿', extra: { assetNo: '图1' }, image_prompt: '16:9 横屏，全图共 5 格，左 2/3 无剖面高角全景 + 右 1/3 四向无人空镜。' },
    ],
  })
  assert.equal(checkAssetBlocks(mdGrid, { minBlocks: 1 }).ok, true)
})

test('drama-qc: checkAssetBlocks classifies props before characters and catches cross-refs', () => {
  const md = [
    '#### 图1 · 怀表（道具设定图）',
    '16:9 横屏，道具设定图，正面视图、45° 侧视图、顶部俯视图、关键细节特写，禁止手持。',
    '',
    '#### 图2 · 林风（角色）',
    '16:9 横屏，全图共 4 格，五官 10 项锁定，图底声纹波形与英文 Voice Description，negative prompt: fifth panel, different face。',
  ].join('\n')
  const okRes = checkAssetBlocks(md, { minBlocks: 2 })
  assert.equal(okRes.ok, true, okRes.output)

  const badRes = checkAssetBlocks('#### 图1 · 林风（角色）\n16:9 横屏，同图2，全图共 4 格。', { minBlocks: 1 })
  assert.equal(badRes.ok, false)
  assert.match(badRes.output, /A1 图1 出现跨条引用/)
})

test('drama-qc: autofixFeedText cleans early negatives and reorders STYLE/PERF', () => {
  const sample = [
    '【画幅风格】：16:9 横屏，电影写实，无文字水印。',
    '【场景资产】：@SCN-破庙',
    '【核心人物】：@主角（30岁男）',
    '【时间轴分镜】：00:00-00:03 [镜头1] 特写，纸面无乱码。',
    '【强制禁止项】：禁止穿模。',
    '【STYLE｜视觉风格】',
    '针对性禁项：禁2D卡通描边 / 禁现代元素',
    '【PERFORMANCE｜表演与动作】',
    '真实发力重量感，严禁轻飘悬浮',
  ].join('\n')
  const { fixed, changed, removedCount } = autofixFeedText(sample)
  assert.equal(changed, true)
  assert.ok(removedCount >= 4)
  assert.ok(fixed.indexOf('【STYLE｜') < fixed.indexOf('【场景资产】'))
  assert.ok(fixed.indexOf('【PERFORMANCE｜') < fixed.indexOf('【时间轴分镜】'))
  assert.match(fixed.split('【强制禁止项】')[1], /禁2D卡通描边/)
  assert.match(fixed.split('【强制禁止项】')[1], /严禁轻飘悬浮/)
})

test('drama-qc: checkFeedGate catches missing sections and Seedance 2.0 violations', () => {
  const bad20 = [
    '素材形态：M1',
    '## 素材接线单',
    '| 图号 | 名称 | 不控制什么 |',
    '| @图1 | 主场景 | 动作 |',
    '',
    '### 段1（段1/1 · 时长 10s）',
    '```text',
    '【画幅风格】16:9 横屏',
    '【场景资产】@图1',
    '【核心人物】@主角',
    '【站位声明】@主角站在门口，机位侧=左，固定可见锚=木门',
    '【时间轴分镜】',
    '00:00-00:10 [镜头1] 中景 · 平视 · 固定。主角推门。声音：[SFX: 门响]。首帧：@图1。台词：【主角（沉声）："走。"】',
    '【音效】环境音',
    '【强制禁止项】无字幕水印',
    '```',
  ].join('\n')
  const res = checkFeedGate(bad20, { model: '2.0', assetCount: 1, aspect: '16:9' })
  assert.equal(res.ok, false)
  assert.match(res.output, /C5/)
  assert.match(res.output, /C8/)
})

test('drama-qc: diffScriptFeed, checkPrevis, validateEpisodeScript work cleanly', () => {
  const script = [
    '# EP001 债台高筑',
    '## EP001-SC001 内 · 破旧教室 · 夜',
    '人物：林风',
    '【情绪流变】：隐忍 ➔ 对峙 ➔ 爆发',
    '△ 窗外暴雨拍打着玻璃，日光灯忽明忽暗，老旧课桌上散落着被水浸湿的借条。林风站在讲台阴影里，指节捏得发白，呼吸逐渐沉重，盯紧门外缓慢走来的催债人。',
    '△ 催债人一脚踢开木门，雨水顺着黑色雨衣滴在水泥地上。林风深吸一口气，抓起桌上的铁尺，猛地一巴掌拍在讲台边缘，木屑震落，声音在空荡的教室里回荡。',
    '林风（冷声）："把欠条交出来！当年这笔账到底是谁签的字，今天必须当面算清楚，少一分我都不会让你们走出这扇门！"',
    '△ 门外闪电亮起，照亮林风眼底决绝的寒光，他抬手按下墙边的总闸开关，整间教室瞬间陷入黑暗，只剩下窗外雷鸣声不断炸响。',
    '【本集断章卡点】：黑屏，下滑解锁第2集',
  ].join('\n')
  const epRes = validateEpisodeScript(script, { format: 'manju' })
  assert.equal(epRes.ok, true, epRes.output)
  assert.equal(validateEpisodeScript('林风（冷声）："啊"', { format: 'manju' }).ok, false)

  const feed = '00:00-00:05 [镜头1] 中景。林风拍桌。台词：【林风（冷声）："把欠条交出来！当年这笔账到底是谁签的字，今天必须当面算清楚，少一分我都不会让你们走出这扇门！"】'
  const diffRes = diffScriptFeed(script, feed, ['林风'])
  assert.equal(diffRes.ok, true, diffRes.output)

  const previs = [
    '## 段 1 · 教室交锋',
    '**本段要验什么**：人物站位',
    '**风险提示**：防越轴',
    '### 故事板提示词（1 格）',
    '第 1 格：〔镜1 中景〕林风站在桌前，面朝对手，目光盯着桌上的欠条，抬手重重拍下，镜头在侧面平视中景，窗外冷光照亮桌面。',
    '### 看图时先看这三点',
    '1. 手部动作清楚',
    '预演故事板：段1 ✅',
  ].join('\n')
  const prevRes = checkPrevis(previs, { expectedSegments: 1 })
  assert.equal(prevRes.ok, true, prevRes.output)
})

test('drama-board: buildBoardHtml generates standalone offline HTML', () => {
  const html = buildBoardHtml({
    project: { title: '测试短剧', aspect_ratio: '16:9', locks: { videoModel: '2.5' }, style_bible: { era: '2000年代' } },
    episode: { ep_no: 1, script_md: '# EP001', feed_md: '### 段1（段1/1 · 时长 5s）\n```text\n【画幅风格】16:9\n【时间轴分镜】\n00:00-00:05 [镜头1] 中景。主角进门。台词：【主角（沉声）："你好。"】\n```' },
    assets: [{ id: 'a1', kind: 'character', name: '主角', extra: { assetNo: '图1' }, image_prompt: 'prompt' }],
    shots: [],
    bundle: {},
  })
  assert.match(html, /测试短剧-EP001/)
  assert.match(html, /exportSRT\(\)/)
  assert.match(html, /主角进门/)
})

test('drama-presets: 77 built-in style cards, no director names in prompt fields, and recommendation routing works', () => {
  assert.ok(DIRECTOR_CARDS.length >= 75)
  assert.equal(findDirectorCard('shinkai').id, '63')
  assert.equal(findDirectorCard('doc-2000s').base, '真人实拍质感')

  const forbiddenNames = ['王家卫', '路阳', '大卫·芬奇', '新海诚', '张艺谋', '吉卜力', '库布里克']
  for (const card of DIRECTOR_CARDS) {
    assert.ok(card.defaultPreviewPrompt.includes('16:9电影画幅'), `Card ${card.id} missing preview prompt`)
    const promptBody = `${card.phrase} ${card.artDirection} ${card.lighting} ${card.cameraRules} ${card.fixedRules} ${card.defaultPreviewPrompt}`
    for (const bad of forbiddenNames) {
      assert.equal(promptBody.includes(bad), false, `Card ${card.id} leaked name ${bad}`)
    }
  }
  assert.notEqual(
    findDirectorCard('65').defaultPreviewPrompt.slice(0, 60),
    findDirectorCard('doc-2000s').defaultPreviewPrompt.slice(0, 60),
  )

  // 验证全部内置风格卡对应的内置 WebP 静态样张文件都存在于 public/drama-style-previews/
  for (const card of DIRECTOR_CARDS) {
    assert.equal(card.previewImageUrl, `/drama-style-previews/${card.id}.webp`)
    assert.equal(existsSync(join(process.cwd(), 'public', 'drama-style-previews', `${card.id}.webp`)), true, `Missing webp for ${card.id}`)
  }

  const recDoc = recommendDirectorCards('2000年代真实写实盗墓纪录片')
  assert.equal(recDoc.candidates[0].id, 'doc-2000s')

  const recRomance = recommendDirectorCards('都市情感夜戏，没有任何打斗')
  assert.equal(recRomance.combat, false)
  assert.equal(recRomance.excluded.length, 0)

  const recCombat = recommendDirectorCards('仙侠修真打斗对决，法术特效')
  assert.equal(recCombat.combat, true)
  assert.equal(recCombat.vfxHigh, true)
  assert.ok(recCombat.excluded.some(e => e.id === '10'))
  assert.equal(recCombat.candidates[0].id, '65')
})

test('drama videoModel: Muse 10s model spec, QC gate, synthesized feed, board, and canvas duration bounds', () => {
  // 1. 锁归一化：兼容 Seedance 2.5 / 2.0 与 Muse，未知值回落 2.5
  assert.equal(normalizeLocks({ videoModel: '2.5' }).videoModel, '2.5')
  assert.equal(normalizeLocks({ videoModel: '2.0' }).videoModel, '2.0')
  assert.equal(normalizeLocks({ videoModel: 'muse' }).videoModel, 'muse')
  assert.equal(normalizeLocks({ videoModel: 'unknown' }).videoModel, '2.5')
  assert.equal(findVideoModel('muse').maxSec, 10)
  assert.equal(findVideoModel('muse').name, 'Muse 视频')

  // 2. 投喂闸门：Muse 超过 10s 或出现 [SFX:]/首尾帧 会拦截
  const badMuse = [
    '素材形态：M1',
    '## 素材接线单',
    '| 图号 | 名称 | 不控制什么 |',
    '| @图1 | 主场景 | 动作 |',
    '',
    '### 段1（段1/1 · 时长 12s）',
    '```text',
    '【画幅风格】16:9 横屏 model=muse-video',
    '【场景资产】@图1',
    '【核心人物】@主角',
    '【站位声明】@主角站在门口，机位侧=左，固定可见锚=木门',
    '【时间轴分镜】',
    '00:00-00:06 [镜头1] 中景 · 平视 · 固定。主角推门。声音：[SFX: 门响]。首帧：@图1。台词：【主角（沉声）："走。"】',
    '00:06-00:12 [镜头2] 近景 · 侧45度 · 缓推。主角回头看向走廊。台词：无。',
    '【音效】环境音',
    '【强制禁止项】无字幕水印',
    '```',
  ].join('\n')
  const badRes = checkFeedGate(badMuse, { model: 'muse', assetCount: 1, aspect: '16:9' })
  assert.equal(badRes.ok, false)
  assert.match(badRes.output, /C1.*Muse 视频 上限 10s/)
  assert.match(badRes.output, /C5.*Muse 视频/)
  assert.match(badRes.output, /C8.*Muse 视频/)

  // 3. 合法 10s 2 镜 Muse 投喂段：通过且不误报「节奏偏慢」
  const goodMuse = [
    '素材形态：M1',
    '## 素材接线单',
    '| 图号 | 名称 | 不控制什么 |',
    '| @图1 | 主场景 | 动作 |',
    '',
    '### 段1（段1/1 · 时长 10s）',
    '```text',
    '【画幅风格】16:9 横屏 model=muse-video',
    '【场景资产】@图1',
    '【核心人物】@主角',
    '【站位声明】@主角站在门口，机位侧=左，固定可见锚=木门',
    '【时间轴分镜】',
    '00:00-00:05 [镜头1] 中景 · 侧45度 · 固定。主角推开木门迈入大厅。声音：木门吱呀声。台词：【主角（沉声）："走吧。"】',
    '00:05-00:10 [镜头2] 近景 · 侧45度 · 缓推。主角停步环视四周并收紧手指。声音：脚步回响。台词：无。',
    '【音效】自然环境音',
    '【强制禁止项】禁字幕、禁水印',
    '```',
  ].join('\n')
  const goodRes = checkFeedGate(goodMuse, { model: 'muse', assetCount: 1, aspect: '16:9' })
  assert.equal(goodRes.ok, true, goodRes.output)
  assert.doesNotMatch(goodRes.output, /节奏偏慢/)

  // 4. 合成投喂稿按 Muse 10s 上限自动切段（7s + 6s 拆成 2 段，不超 10s）
  const synth = buildSynthesizedFeedMd({
    project: { title: '荒岛测试', aspect_ratio: '16:9', locks: { videoModel: 'muse', directorCardId: '26' }, style_bible: {} },
    episode: { ep_no: 1, feed_md: '' },
    assets: [{ id: 's1', kind: 'scene', name: '沙滩', extra: { assetNo: '图1' } }],
    shots: [
      { id: 'sh1', duration_sec: 7, shot_size: '中景', camera_move: '固定', start_state: '站在沙滩', action_desc: '望向海面', asset_ids: ['s1'] },
      { id: 'sh2', duration_sec: 6, shot_size: '近景', camera_move: '缓推', start_state: '蹲下检查', action_desc: '打开急救包', asset_ids: ['s1'] },
    ],
  })
  assert.match(synth, /### 段1（段1\/2 · 时长 7s）/)
  assert.match(synth, /### 段2（段2\/2 · 时长 6s）/)
  assert.match(synth, /model=muse-video/)

  // 5. 离线 HTML 看板正确显示「Muse 视频」，不出现「Seedance muse」
  const html = buildBoardHtml({
    project: { title: '荒岛测试', aspect_ratio: '16:9', locks: { videoModel: 'muse' }, style_bible: {} },
    episode: { ep_no: 1, script_md: '# EP001', feed_md: goodMuse },
    assets: [{ id: 's1', kind: 'scene', name: '沙滩', extra: { assetNo: '图1' }, image_prompt: 'prompt' }],
    shots: [],
    bundle: {},
  })
  assert.match(html, /Muse 视频/)
  assert.doesNotMatch(html, /Seedance muse/i)

  // 6. 无限画布时长范围：Muse 限制 4-10s，Seedance 2.5 / 2.0 保持原样
  assert.deepEqual(videoDurationBounds('muse-video'), { min: 4, max: 10 })
  assert.deepEqual(videoDurationBounds('seedance-2.5'), { min: 4, max: 30 })
  assert.deepEqual(videoDurationBounds('seedance-2.0'), { min: 4, max: 15 })
})
