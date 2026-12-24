import test from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerNovel } from '../server/lib/novel.js'
import { registerCanvas } from '../server/lib/canvas.js'
import { registerDrama, episodeProfile, countFeedSegments, groupShotsIntoSegments, sheetLayout } from '../server/lib/drama.js'

test('drama studio API: novel import, full AI pipeline, canvas export, and markdown bundle', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'drama-test-'))
  const db = new Database(':memory:')
  const app = Fastify()

  const seenPrompts = { scriptSys: [], storyboardSys: [] }
  const aiConfig = { baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', model: 'gpt-4o-mini' }
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    const sys = body.messages?.[0]?.content || ''
    let payload
    if (sys.includes('故事板图模块')) {
      seenPrompts.sheetSys = sys
      payload = { sheets: [{ seg_no: 1, title: '拒绝跑腿', prompt: '生成一张 16:9 的故事板图，整张图分为 1 个面板。面板 1（起始）：中近景，陈砚抬眼。禁止：任何文字。' }] }
    } else if (sys.includes('分场剧本')) {
      seenPrompts.scriptSys.push(sys)
      payload = {
        title: '我回到了十八岁',
        summary: '陈砚重生回高三，拒绝再当免费跑腿。',
        world_anchor: {
          era: '2010年代末中国高中校园',
          must_elements: '老式绿色黑板、蓝白拉链校服、数学练习册',
          forbidden_elements: '现代全面屏手机、电子白板',
          causality: '周凯习惯性使唤陈砚跑腿被当众顶回，面子受挫成明确溃败方',
        },
        script_md: '# EP001 我回到了十八岁\n\n人物：陈砚、周凯\n\n## EP001-SC001 内 · 教室 · 早读\n\n周凯（理所当然・把卷子往桌上一拍）：帮我把卷子送去。\n\n陈砚（平静掀眼・没接话茬）：你自己去。',
      }
    } else if (sys.includes('Lookdev')) {
      payload = {
        era: '2010年代末中国高中校园',
        artDirection: '3D国漫青春写实风格',
        lighting: '清晨暖阳体积光',
        palette: '蓝白校服配米白教室',
        cameraRules: '16:9浅景深',
        fixedRules: '固定180斤微胖轮廓与蓝白拉链校服',
        variableRules: '早读暖光到午休柔光',
        lookdevPrompt: '16:9横屏，3D国漫风格化三维动画教室清晨定调图，无文字无水印',
      }
    } else if (sys.includes('资产锁定引擎')) {
      assert.match(sys, /纯浅灰无缝背景/)
      assert.match(sys, /端正站立展示（no pose/)
      assert.doesNotMatch(sys, /120~240/)
      payload = {
        characters: [
          {
            name: '陈砚',
            ageAnchor: '17~18岁',
            bodyAnchor: '173cm·180斤微胖，6.5头身',
            identityTriplet: '圆脸厚实+短碎黑发+宽大蓝白校服',
            antiDrift: '禁止瘦脸、禁止脱掉校服外套',
            appearance: '18岁微胖圆脸少年',
            outfit_or_layout: '宽大蓝白拼色校服',
            lock_phrase: '宽松蓝白拼色拉链校服外套',
            voice_desc: 'A calm young male baritone voice with clear diction and steady pacing.',
            voiceLabel: 'Young male baritone, calm, clear',
            wiringControl: '锁定角色年龄体型比例、发型、无表情特征头骨结构及蓝白校服',
            wiringNotControl: '不控制动作姿态、面部表情及镜头景别',
            image_prompt: '16:9横屏，3D国漫角色四宫格纯图板，陈砚，身穿宽松蓝白拼色拉链校服外套，无特征空白脸，四格等大无文字无水印',
          },
        ],
        scenes: [
          {
            name: '高三七班教室',
            appearance: '明亮重点高中教室',
            outfit_or_layout: '后排望向黑板与左侧大窗',
            wiringControl: '锁定教室封闭四面高墙与天花板结构及彩棋站位',
            wiringNotControl: '不控制人物五官与动态运镜',
            image_prompt: '16:9横屏单幅45°正交等轴测实景空间站位图（二合一方案C++），高三教室保留四面高墙与天花板，纯色无五官彩棋占位，无文字无水印',
          },
        ],
        props: [],
      }
    } else if (sys.includes('投喂封装引擎')) {
      payload = {
        feed_md: [
          '### 段1（段1/1 · 时长 15s · 早读拒绝跑腿）',
          '',
          '```text',
          '【画幅风格】16:9横屏｜2010年代末中国高中校园｜国漫3D半写实CG质感。',
          '【场景资产】@图2（高三七班教室），清晨柔和侧逆光透过左侧玻璃窗照亮课桌，灰尘微粒轻浮。',
          '【核心人物】@陈砚（图1，声线锁：A calm young male baritone voice with clear diction）。',
          '【站位声明】陈砚坐于教室后排靠窗课桌，机位位于走道斜侧45度，前方黑板与窗户持续可见。',
          '【时间轴分镜】',
          '00:00-00:06 [镜头1] 中近景・50mm・侧45度平视・固定（建立人物对峙）。画面主体：@陈砚抬眼看向递卷子的男生，双手按在桌上不动。声音：课室早读翻书沙沙声。台词：【陈砚（平静・中速・反击）："你自己去。"】',
          '【音效】走廊远处上课铃余韵、粉笔轻响与翻书声。',
          '【强制禁止项】禁止出现现代全面屏手机，禁止画面文字水印。',
          '```',
        ].join('\n'),
        previs_md: '### 段1 预演故事板\n- 本段要验什么：陈砚拒绝跑腿的气场转折。',
        continuity_md: '| 段落 | SET_STATE | CHAR_STATE | 出口帧与衔接点 |\n|---|---|---|---|\n| 段1 | 高三七班后排 | 陈砚端坐不动 | 低头看数学卷 |',
      }
    } else {
      seenPrompts.storyboardSys.push(sys)
      payload = {
        shots: [
          {
            shot_code: 'SHOT-EP001-001',
            title: '早读拒绝跑腿',
            scene_ref: 'EP001-SC001',
            duration_sec: 5,
            shot_size: '中近景',
            camera_move: '固定',
            start_state: '周凯递来数学卷',
            action_desc: '陈砚抬眼拒绝',
            end_state: '陈砚低头做题',
            audio_desc: '陈砚（平静・中速）：你自己去',
            screen_text: '',
            asset_ids: [],
            first_frame_prompt: '16:9横屏，3D国漫，宽松蓝白拼色拉链校服外套男生坐在课桌前，侧45度中近景，无文字',
            video_prompt: '男生抬眼干脆摇头后低头翻开卷子',
          },
        ],
      }
    }
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
    }
  }

  registerNovel(app, db, { fetchImpl: mockFetch })
  registerCanvas(app, db, { directory: join(dir, 'canvas') })
  registerDrama(app, db, { fetchImpl: mockFetch })
  await app.ready()

  const call = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload })
    let body
    try { body = r.json() } catch { body = r.body }
    return { status: r.statusCode, body }
  }

  try {
    // 0. 检查内置导演预设接口、题材推荐与自定义风格卡
    const presets = await call('GET', '/api/drama/presets')
    assert.equal(presets.status, 200)
    assert.ok(presets.body.directorCards.length >= 75)
    assert.equal(presets.body.defaultLocks.videoModel, '2.5')
    assert.deepEqual(presets.body.videoModels.map(m => m.value), ['2.5', '2.0', 'muse'])

    const recRes = await call('POST', '/api/drama/styles/recommend', { query: '2000年代真实写实盗墓纪录片', top: 4 })
    assert.equal(recRes.status, 200)
    assert.equal(recRes.body.candidates[0].id, 'doc-2000s')

    const customCreated = await call('POST', '/api/drama/styles', {
      name: '自建冷峻写实',
      base: '真人实拍质感',
      phrase: '冷灰自然光·纪实手持',
      fight: 2,
      vfx: 0,
    })
    assert.equal(customCreated.status, 200)
    assert.equal(customCreated.body.isCustom, true)
    assert.match(customCreated.body.defaultPreviewPrompt, /16:9电影画幅/)
    const prevSave = await call('PUT', `/api/drama/styles/${customCreated.body.id}/preview`, {
      image_url: '/api/canvases/assets/style-preview.png',
      prompt: '自定义中文样张对照词',
    })
    assert.equal(prevSave.status, 200)
    assert.equal(prevSave.body.previewImageUrl, '/api/canvases/assets/style-preview.png')
    const presetsAfter = await call('GET', '/api/drama/presets')
    const hitCustom = presetsAfter.body.directorCards.find(c => c.id === customCreated.body.id)
    assert.ok(hitCustom)
    assert.equal(hitCustom.previewImageUrl, '/api/canvases/assets/style-preview.png')
    assert.equal(hitCustom.previewPrompt, '自定义中文样张对照词')
    const customDel = await call('DELETE', `/api/drama/styles/${customCreated.body.id}`)
    assert.equal(customDel.status, 200)

    // 1. 先创建一部测试小说
    const novel = await call('POST', '/api/novels', {
      title: '测试高三',
      genre: '都市校园',
      premise: '重生回到高三',
      characters: [{ name: '陈砚', role: 'protagonist', current_state: '高三学生' }],
      chapters: [{ idx: 1, title: '第一章', outline: '早读铃响，周凯让陈砚送卷子，陈砚拒绝了。' }],
    })
    assert.equal(novel.status, 200)
    const novelDetail = await call('GET', `/api/novels/${novel.body.id}`)
    await call('PUT', `/api/novels/${novel.body.id}/chapters/${novelDetail.body.chapters[0].id}`, {
      content: '早读铃响，周凯把数学卷子拍在陈砚胳膊上让他去送，陈砚没有接茬。',
    })

    // 2. 从小说导入创建剧本项目（带老李前置锁）
    const created = await call('POST', '/api/drama/projects', {
      source_type: 'novel',
      source_novel_id: novel.body.id,
      visual_form: '风格化三维',
      aspect_ratio: '16:9',
      locks: {
        videoModel: '2.5',
        segmentTransition: '换机位硬切',
        charLayout: '16:9四格纯图板',
        sceneScheme: '二合一方案C++',
        visualBase: '3D CG动画',
        directorCardId: 'guoman-3d-real',
      },
    })
    assert.equal(created.status, 200)
    const projectId = created.body.project.id
    const epId = created.body.episodes[0].id
    assert.equal(created.body.project.locks.videoModel, '2.5')
    assert.ok(created.body.project.style_bible.lookdevPrompt.includes('16:9'))
    assert.equal(created.body.episodes[0].target_seconds, null)
    assert.equal(created.body.assets.length, 1)
    assert.equal(created.body.assets[0].name, '陈砚')

    // 3. AI 改编剧本（含世界锚卡 · 未填目标时长时走方案 A 自然展开）
    const scriptRes = await call('POST', `/api/drama/projects/${projectId}/episodes/${epId}/ai/script`, { config: aiConfig })
    assert.equal(scriptRes.status, 200)
    assert.match(scriptRes.body.script_md, /EP001-SC001/)
    assert.equal(scriptRes.body.world_anchor.era, '2010年代末中国高中校园')
    assert.match(seenPrompts.scriptSys[0], /不预设强制总时长/)

    // 4. AI 定整体风格（含 lookdevPrompt）
    const styleRes = await call('POST', `/api/drama/projects/${projectId}/ai/style`, { config: aiConfig })
    assert.equal(styleRes.status, 200)
    assert.equal(styleRes.body.style_bible.era, '2010年代末中国高中校园')
    assert.match(styleRes.body.style_bible.lookdevPrompt, /无文字无水印/)

    // 5. AI 拆角色与场景资产（验证保留已有 image_url 与老李扩展锚点）
    const existingAsset = created.body.assets[0]
    await call('PUT', `/api/drama/projects/${projectId}/assets/${existingAsset.id}`, {
      image_url: '/api/images/11111111-1111-1111-1111-111111111111/file',
    })
    const assetsRes = await call('POST', `/api/drama/projects/${projectId}/episodes/${epId}/ai/assets`, { config: aiConfig })
    assert.equal(assetsRes.status, 200)
    assert.equal(assetsRes.body.assets.length, 2)
    assert.ok(assetsRes.body.assets.every(a => a.first_episode_id === epId))
    const sceneAsset = assetsRes.body.assets.find(a => a.kind === 'scene')
    const charAsset = assetsRes.body.assets.find(a => a.kind === 'character')
    assert.equal(charAsset.image_url, '/api/images/11111111-1111-1111-1111-111111111111/file')
    assert.equal(sceneAsset.extra.assetNo, '图1')
    assert.ok(!sceneAsset.image_prompt.includes('二合一方案'), '场景提示词不应保留方案设定词')
    assert.equal(charAsset.extra.assetNo, '图2')

    // 5b. 增量补齐模式（第2集调用 ai/assets 时保留已有资产不覆盖）
    const incRes = await call('POST', `/api/drama/projects/${projectId}/episodes/${epId}/ai/assets`, { config: aiConfig })
    assert.equal(incRes.status, 200)
    assert.equal(incRes.body.incremental, true)
    assert.equal(incRes.body.added, 0)
    assert.equal(incRes.body.assets.length, 2)

    // 6. AI 拆分镜（未填目标时长时不设固定镜数上限）
    const sbRes = await call('POST', `/api/drama/projects/${projectId}/episodes/${epId}/ai/storyboards`, { config: aiConfig })
    assert.equal(sbRes.status, 200)
    assert.equal(sbRes.body.shots.length, 1)
    assert.equal(sbRes.body.shots[0].shot_code, 'SHOT-EP001-001')
    assert.match(seenPrompts.storyboardSys[0], /不设固定镜数与总时长上限/)

    // 6b. 手动填了目标时长（120秒）走指定时长；清空后还原为方案 A
    const ep2 = await call('POST', `/api/drama/projects/${projectId}/episodes`, {
      title: '第二集 指定时长',
      source_text: '他推门走进旧仓库。',
      target_seconds: 120,
    })
    assert.equal(ep2.status, 200)
    assert.equal(ep2.body.target_seconds, 120)
    await call('POST', `/api/drama/projects/${projectId}/episodes/${ep2.body.id}/ai/script`, { config: aiConfig })
    await call('POST', `/api/drama/projects/${projectId}/episodes/${ep2.body.id}/ai/storyboards`, { config: aiConfig })
    assert.match(seenPrompts.scriptSys.at(-1), /目标时长约 120 秒/)
    assert.match(seenPrompts.storyboardSys.at(-1), /总时长贴近 120 秒/)
    const clearedEp2 = await call('PUT', `/api/drama/projects/${projectId}/episodes/${ep2.body.id}`, { target_seconds: null })
    assert.equal(clearedEp2.status, 200)
    assert.equal(clearedEp2.body.target_seconds, null)

    // 6c. 项目详情里每集带镜头数与已出首帧数，供左栏显示进度
    await call('PUT', `/api/drama/projects/${projectId}/episodes/${epId}/shots/${sbRes.body.shots[0].id}`, { image_url: '/api/canvases/assets/frame.png' })
    const detailRes = await call('GET', `/api/drama/projects/${projectId}`)
    const ep1Stats = detailRes.body.episodes.find(e => e.id === epId)
    const ep2Stats = detailRes.body.episodes.find(e => e.id === ep2.body.id)
    assert.equal(ep1Stats.shot_count, 1)
    assert.equal(ep1Stats.frame_count, 1)
    assert.equal(ep2Stats.shot_count, 1)
    assert.equal(ep2Stats.frame_count, 0)

    // 6d. 故事板图：每段一张，格数 = 镜数；手动改提示词与图片走分集 PUT
    const sheetRes = await call('POST', `/api/drama/projects/${projectId}/episodes/${epId}/ai/storyboard-sheets`, { config: aiConfig })
    assert.equal(sheetRes.status, 200, JSON.stringify(sheetRes.body).slice(0, 300))
    assert.equal(sheetRes.body.sheets.length, 1)
    assert.equal(sheetRes.body.sheets[0].panels, 1)
    assert.equal(sheetRes.body.sheets[0].layout, '单行 1 格')
    assert.deepEqual(sheetRes.body.sheets[0].shot_ids, [sbRes.body.shots[0].id])
    assert.match(seenPrompts.sheetSys, /格数 = 该段镜数/)
    const editedSheets = sheetRes.body.sheets.map(x => ({ ...x, image_url: '/api/canvases/assets/sheet.png' }))
    const sheetPut = await call('PUT', `/api/drama/projects/${projectId}/episodes/${epId}`, { sheets: editedSheets })
    assert.equal(sheetPut.status, 200, JSON.stringify(sheetPut.body).slice(0, 300))
    assert.equal(sheetPut.body.sheets[0].image_url, '/api/canvases/assets/sheet.png')
    // 重新生成时同一组镜头的已出图保留
    const sheetAgain = await call('POST', `/api/drama/projects/${projectId}/episodes/${epId}/ai/storyboard-sheets`, { config: aiConfig })
    assert.equal(sheetAgain.body.sheets[0].image_url, '/api/canvases/assets/sheet.png')

    // 7. AI 封装七段式投喂稿 & P4.5 预演 & P5 台账
    const feedRes = await call('POST', `/api/drama/projects/${projectId}/episodes/${epId}/ai/feed`, { config: aiConfig })
    assert.equal(feedRes.status, 200)
    assert.match(feedRes.body.feed_md, /【画幅风格】/)
    assert.match(feedRes.body.previs_md, /预演故事板/)
    assert.match(feedRes.body.continuity_md, /SET_STATE/)

    // 8. 本地机检与离线 HTML 分镜看板（纯 Node.js 内置，永远可用）
    const checkRes = await call('POST', `/api/drama/projects/${projectId}/episodes/${epId}/check`, {})
    assert.equal(checkRes.status, 200)
    assert.equal(checkRes.body.available, true)
    assert.deepEqual(checkRes.body.checks.map(c => c.key), ['script', 'asset', 'feed', 'dialogue', 'previs'])
    for (const c of checkRes.body.checks) assert.equal(typeof c.output, 'string')
    assert.match(seenPrompts.scriptSys[0], /【本集断章卡点】/)
    assert.match(seenPrompts.scriptSys[0], /【情绪流变】/)

    // 8b. 一键修正投喂稿（纯 Node.js 内置）
    const fixRes = await call('POST', `/api/drama/projects/${projectId}/episodes/${epId}/feed/autofix`, {})
    assert.equal(fixRes.status, 200)
    assert.equal(typeof fixRes.body.changed, 'boolean')
    assert.match(fixRes.body.episode.feed_md, /【画幅风格】/)
    const boardRes = await call('GET', `/api/drama/projects/${projectId}/episodes/${epId}/board`)
    assert.equal(boardRes.status, 200)
    assert.match(String(boardRes.body), /测试高三/)

    // 9. 绑定资产到分镜后发送到无限画布
    await call('PUT', `/api/drama/projects/${projectId}/episodes/${epId}/shots/${sbRes.body.shots[0].id}`, {
      asset_ids: [charAsset.id],
    })
    const canvasRes = await call('POST', `/api/drama/projects/${projectId}/episodes/${epId}/to-canvas`, {})
    assert.equal(canvasRes.status, 200)
    assert.ok(canvasRes.body.canvasId)
    const canvasDetail = await call('GET', `/api/canvases/${canvasRes.body.canvasId}`)
    assert.equal(canvasDetail.status, 200)
    assert.ok(canvasDetail.body.nodes.length >= 5)
    assert.ok(canvasDetail.body.edges.some(e => e.label === '资产参考'))
    const sceneImgNode = canvasDetail.body.nodes.find(n => n.type === 'image' && n.data?.label?.includes('高三七班教室'))
    assert.ok(sceneImgNode && !sceneImgNode.data.prompt.includes('【场景站位图】'), '画布场景图节点不应带工程前缀')

    // 9b. 已有投喂稿 feed_md 时，发送到画布按投喂稿分段生成视频卡并自动连线与重映射 @图N（同时兼容末段漏闭合反引号）
    await call('PUT', `/api/drama/projects/${projectId}/episodes/${epId}`, {
      feed_md: '### 段1（段1/2 · 时长27s · 开场对峙）\n```text\n【画幅风格】16:9\n【核心人物】@角色（图1）在雨夜转身。\n```\n\n### 段2（段2/2 · 时长25s · 尾声）\n```text\n【画幅风格】16:9\n【核心人物】@图1 走出巷口。\n\n《逐段参考图挂载表》\n| 段落 | 人物 |\n|---|---|\n| 段2 | @图1 |',
    })
    const feedCanvasRes = await call('POST', `/api/drama/projects/${projectId}/episodes/${epId}/to-canvas`, {})
    assert.equal(feedCanvasRes.status, 200)
    const feedCanvas = await call('GET', `/api/canvases/${feedCanvasRes.body.canvasId}`)
    const feedVids = feedCanvas.body.nodes.filter(n => n.type === 'video')
    assert.equal(feedVids.length, 2)
    assert.equal(feedVids[0].data.label, '段1 · 开场对峙')
    assert.equal(feedVids[0].data.seconds, '27')
    assert.equal(feedVids[1].data.label, '段2 · 尾声')
    assert.equal(feedVids[1].data.seconds, '25')
    assert.ok(!feedVids[1].data.prompt.includes('逐段参考图挂载表'))
    assert.match(feedVids[0].data.prompt, /@图1/)
    assert.ok(feedCanvas.body.edges.some(e => e.target === feedVids[0].id && e.label === '资产参考'))

    // 10. 导出五份 Markdown
    const exp = await call('GET', `/api/drama/projects/${projectId}/episodes/${epId}/export`)
    assert.equal(exp.status, 200)
    assert.ok(exp.body.files['剧本.md'])
    assert.ok(exp.body.files['资产提示词与接线单.md'])
    assert.ok(exp.body.files['分镜.md'])
    assert.match(exp.body.files['分镜.md'], /故事板图：段1 ✅ 1\(单行 1 格\)/)
    assert.ok(exp.body.files['七段式投喂稿.md'])
    assert.ok(exp.body.files['完整交付主档.md'])

    // 11. 支持导入本地已上传 TXT 章节直接创建剧本项目 & TXT 章节写入 /api/novels
    const importedNovel = await call('POST', '/api/novels', {
      title: '本地导入测试',
      chapters: [{ idx: 1, title: '第一章 初入校园', content: '铃声响起，少年站在校门口。' }],
    })
    assert.equal(importedNovel.status, 200)
    const importedDetail = await call('GET', `/api/novels/${importedNovel.body.id}`)
    assert.ok(importedDetail.body.novel.total_words > 0)

    const localDrama = await call('POST', '/api/drama/projects', {
      source_type: 'novel',
      local_book_id: 'local-txt-001',
      title: '本地TXT小说 · 漫剧',
      source_chapters: [{ id: 'txt-ch-1', title: '第一章 破晓', source_text: '天光微亮，他推开了旧木门。' }],
    })
    assert.equal(localDrama.status, 200)
    assert.equal(localDrama.body.episodes.length, 1)
    assert.match(localDrama.body.episodes[0].source_text, /天光微亮/)
  } finally {
    await app.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('drama storyboard sheet helpers: segment grouping and layout', () => {
  const shots = [8, 8, 8, 8, 8].map((d, i) => ({ id: `s${i}`, duration_sec: d }))
  assert.deepEqual(groupShotsIntoSegments(shots, 30).map(g => g.shots.length), [3, 2])
  assert.deepEqual(groupShotsIntoSegments(shots, 15).map(g => g.shots.length), [1, 1, 1, 1, 1])
  assert.equal(sheetLayout(4), '2×2')
  assert.equal(sheetLayout(6), '2×3')
  assert.equal(sheetLayout(9), '3×3')
})

test('drama check helpers: episode profile by target seconds and feed segment count', () => {
  assert.equal(episodeProfile(null), 'auto')
  assert.equal(episodeProfile(60), 'manju')
  assert.equal(episodeProfile(120), 'standard')
  assert.equal(episodeProfile(180), 'long')
  assert.equal(countFeedSegments('### 段1（段1/2）\n```text\nA\n```\n### 段2（段2/2）\nB'), 2)
  assert.equal(countFeedSegments(''), 0)
})

test('drama series plan: AI plan, apply to episodes, and feed into per-episode script prompt', async () => {
  const db = new Database(':memory:')
  const app = Fastify()
  const aiConfig = { baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', model: 'gpt-4o-mini' }
  const seen = { scriptUser: '' }
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    const sys = body.messages?.[0]?.content || ''
    let payload
    if (sys.includes('分集规划')) {
      payload = {
        logline: '被退婚的少年三天内连翻三局',
        arcs: '第1集 受辱；第2集 反击；第3集 揭底',
        payoff: '真千金身份揭晓',
        episodes: [
          { ep_no: 1, title: '退婚', goal: '当众被退婚', hook: '婚书被撕', cliffhanger: '神秘电话' },
          { ep_no: 2, title: '反击', goal: '拿回铺子', hook: '债主上门', cliffhanger: '账本失踪' },
          { ep_no: 3, title: '揭底', goal: '揪出内鬼', hook: '火起', cliffhanger: '黑衣人现身' },
          { ep_no: 9, title: '超出集数', goal: '应被丢弃' },
        ],
      }
    } else if (sys.includes('分场剧本')) {
      seen.scriptUser = body.messages?.[1]?.content || ''
      payload = { title: '反击', summary: 's', world_anchor: {}, script_md: '# EP002 反击\n\n人物：甲\n\n甲：拿回来。' }
    } else {
      throw new Error(`unexpected prompt: ${sys.slice(0, 40)}`)
    }
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(payload) } }] }) }
  }
  registerDrama(app, db, { fetchImpl: mockFetch })
  await app.ready()
  const call = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload })
    let body
    try { body = r.json() } catch { body = r.body }
    return { status: r.statusCode, body }
  }
  try {
    const created = await call('POST', '/api/drama/projects', { source_type: 'idea', title: '退婚流', idea_text: '少年被退婚后逆袭' })
    assert.equal(created.status, 200)
    const projectId = created.body.project.id
    assert.deepEqual(created.body.project.series_plan.episodes, [])

    const planned = await call('POST', `/api/drama/projects/${projectId}/ai/series-plan`, { config: aiConfig, total_episodes: 3 })
    assert.equal(planned.status, 200)
    assert.equal(planned.body.series_plan.logline, '被退婚的少年三天内连翻三局')
    assert.deepEqual(planned.body.series_plan.episodes.map(e => e.ep_no), [1, 2, 3])

    // 手动改规划走项目 PUT
    const edited = { ...planned.body.series_plan }
    edited.episodes = edited.episodes.map(e => (e.ep_no === 2 ? { ...e, goal: '夺回祖传铺子' } : e))
    const put = await call('PUT', `/api/drama/projects/${projectId}`, { series_plan: edited })
    assert.equal(put.status, 200)
    assert.equal(put.body.series_plan.episodes[1].goal, '夺回祖传铺子')

    const applied = await call('POST', `/api/drama/projects/${projectId}/series-plan/apply`, {})
    assert.equal(applied.status, 200)
    assert.equal(applied.body.created, 2)
    const detail = await call('GET', `/api/drama/projects/${projectId}`)
    assert.deepEqual(detail.body.episodes.map(e => e.ep_no), [1, 2, 3])
    assert.equal(detail.body.episodes[0].title, '退婚')
    assert.equal(detail.body.episodes[1].title, '反击')
    assert.match(detail.body.episodes[1].summary, /夺回祖传铺子/)

    // 再次套用不会重复建集
    const again = await call('POST', `/api/drama/projects/${projectId}/series-plan/apply`, {})
    assert.equal(again.body.created, 0)

    const ep2 = detail.body.episodes[1]
    // 在某集里手动新增的资产记下首次出现的分集
    const manual = await call('POST', `/api/drama/projects/${projectId}/assets`, { kind: 'character', name: '账房先生', episode_id: ep2.id })
    assert.equal(manual.body.first_episode_id, ep2.id)
    const script = await call('POST', `/api/drama/projects/${projectId}/episodes/${ep2.id}/ai/script`, { config: aiConfig, source_text: '债主上门' })
    assert.equal(script.status, 200)
    assert.match(seen.scriptUser, /本集规划：第2集「反击」：夺回祖传铺子/)
    assert.match(seen.scriptUser, /上一集：第1集「退婚」/)
    assert.match(seen.scriptUser, /下一集：第3集「揭底」/)
  } finally {
    await app.close()
    db.close()
  }
})

test('drama: Muse 10s model persists locks, groups storyboard sheets <=10s, and clamps canvas video nodes <=10s', async () => {
  const app = Fastify()
  const db = new Database(':memory:')
  const aiConfig = { baseUrl: 'https://mock.local/v1', apiKey: 'test-key', model: 'mock-model' }
  const seen = {}
  const mockFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body)
    const sys = body.messages?.[0]?.content || ''
    const user = body.messages?.[1]?.content || ''
    if (sys.includes('故事板图')) {
      seen.sheetUser = user
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                sheets: [
                  { seg_no: 1, title: '第一段', prompt: '生成一张 16:9 的故事板图' },
                  { seg_no: 2, title: '第二段', prompt: '生成一张 16:9 的故事板图' },
                ],
              }),
            },
          }],
        }),
      }
    }
    throw new Error(`unexpected prompt: ${sys.slice(0, 40)}`)
  }
  registerCanvas(app, db)
  registerDrama(app, db, { fetchImpl: mockFetch })
  await app.ready()
  const call = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload })
    let body
    try { body = r.json() } catch { body = r.body }
    return { status: r.statusCode, body }
  }
  try {
    const created = await call('POST', '/api/drama/projects', {
      source_type: 'idea',
      title: 'Muse 荒岛测试',
      idea_text: '荒岛求生',
      aspect_ratio: '16:9',
      locks: { videoModel: 'muse', visualBase: '真人实拍质感', directorCardId: '26' },
    })
    assert.equal(created.status, 200)
    assert.equal(created.body.project.locks.videoModel, 'muse')
    const pid = created.body.project.id
    const eid = created.body.episodes[0].id

    // 新增两镜（7s + 6s = 13s > 10s），应自动拆成 2 段故事板图
    await call('POST', `/api/drama/projects/${pid}/episodes/${eid}/shots`, {
      shot_code: 'SHOT-EP001-001', title: '镜1', duration_sec: 7, action_desc: '破水抓门', first_frame_prompt: '海面首帧', video_prompt: '镜头跟拍',
    })
    await call('POST', `/api/drama/projects/${pid}/episodes/${eid}/shots`, {
      shot_code: 'SHOT-EP001-002', title: '镜2', duration_sec: 12, action_desc: '爬上沙滩', first_frame_prompt: '沙滩首帧', video_prompt: '镜头缓推',
    })

    const sheetRes = await call('POST', `/api/drama/projects/${pid}/episodes/${eid}/ai/storyboard-sheets`, { config: aiConfig })
    assert.equal(sheetRes.status, 200)
    assert.equal(sheetRes.body.sheets.length, 2)
    assert.match(seen.sheetUser, /Muse 视频（单段上限 10 秒）/)

    // 发送到无限画布：12s 分镜应被夹紧到 <=10s（Muse 最大 10s）
    const canvasRes = await call('POST', `/api/drama/projects/${pid}/episodes/${eid}/to-canvas`, {})
    assert.equal(canvasRes.status, 200)
    const canvasDetail = await call('GET', `/api/canvases/${canvasRes.body.canvasId}`)
    const videoNodes = canvasDetail.body.nodes.filter(n => n.type === 'video')
    assert.equal(videoNodes.length, 2)
    for (const vn of videoNodes) {
      assert.ok(Number(vn.data.seconds) <= 10, `expected <=10s, got ${vn.data.seconds}`)
    }

    // 机检标签应显示 Muse 视频而非 Seedance muse
    const checkRes = await call('POST', `/api/drama/projects/${pid}/episodes/${eid}/check`, {})
    assert.equal(checkRes.status, 200)
    const feedCheck = checkRes.body.checks.find(c => c.key === 'feed')
    assert.equal(feedCheck.label, '投喂闸门（Muse 视频）')
  } finally {
    await app.close()
    db.close()
  }
})

test('drama: rewrite-scheme updates scene prompts in-place without deleting characters or changing IDs', async () => {
  const app = Fastify()
  const db = new Database(':memory:')
  const aiConfig = { baseUrl: 'https://mock.local/v1', apiKey: 'test-key', model: 'mock-model' }
  const mockFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body)
    const user = body.messages?.[1]?.content || ''
    const idMatch = user.match(/id="([^"]+)"/)
    return {
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              scenes: [{
                id: idMatch?.[1],
                outfit_or_layout: '16:9 五宫格无人空镜',
                wiringControl: '锁定五宫格空间结构与四向视角',
                image_prompt: '16:9 横屏，全图共 5 格，左 2/3 无剖面高角全景 + 右 1/3 纵向正面/背面/左侧/右侧四向无人空镜，纯无人空镜。真实实拍旧炕屋。禁止：人物、彩棋人偶、3D正交等轴测沙盘模型、水印。',
              }],
            }),
          },
        }],
      }),
    }
  }
  registerDrama(app, db, { fetchImpl: mockFetch })
  await app.ready()
  const call = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload })
    let body
    try { body = r.json() } catch { body = r.body }
    return { status: r.statusCode, body }
  }
  try {
    const created = await call('POST', '/api/drama/projects', {
      source_type: 'idea',
      title: '切方案测试',
      idea_text: '炕屋戏',
      locks: { sceneScheme: '双图方案C+', visualBase: '真人实拍质感' },
    })
    const pid = created.body.project.id
    const scene = await call('POST', `/api/drama/projects/${pid}/assets`, {
      kind: 'scene',
      name: '项家炕屋',
      appearance: '东北农舍单间',
      image_prompt: '16:9 横屏单幅45°正交等轴测实景空间图，内部用纯色无五官圆头彩棋人偶标出人物初始位置。',
      extra: { assetNo: '图1' },
    })
    const char = await call('POST', `/api/drama/projects/${pid}/assets`, {
      kind: 'character',
      name: '项云峰',
      appearance: '16岁少年',
      image_prompt: '16:9 四格角色板',
      extra: { assetNo: '图2' },
    })

    const rewritten = await call('POST', `/api/drama/projects/${pid}/assets/rewrite-scheme`, { config: aiConfig })
    assert.equal(rewritten.status, 200)
    assert.equal(rewritten.body.rewritten, 1)
    assert.equal(rewritten.body.assets.length, 2)
    const nextScene = rewritten.body.assets.find(a => a.id === scene.body.id)
    const nextChar = rewritten.body.assets.find(a => a.id === char.body.id)
    assert.ok(nextScene)
    assert.ok(nextChar)
    assert.equal(nextScene.extra.assetNo, '图1')
    assert.match(nextScene.image_prompt, /全图共 5 格/)
    assert.equal(nextChar.image_prompt, '16:9 四格角色板')
  } finally {
    await app.close()
    db.close()
  }
})

test('drama incremental assets: passes existing character memory marks for anti-collision', async () => {
  const db = new Database(':memory:')
  const app = Fastify()
  const aiConfig = { baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', model: 'gpt-4o-mini' }
  let seenUserPrompt = ''
  let seenSysPrompt = ''
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    seenSysPrompt = body.messages?.[0]?.content || ''
    seenUserPrompt = body.messages?.[1]?.content || ''
    return {
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              characters: [{
                name: '王显声',
                ageAnchor: '60~64岁',
                bodyAnchor: '170cm·65kg，7头身',
                identityTriplet: '清癯长方脸+后梳灰白短发+灰褐短夹克',
                antiDrift: '双眉完整无断眉，左颧下方极浅旧斑为唯一面部记忆点',
                appearance: '60岁清癯长方脸老者，双眉完整，左颧下方极浅旧斑',
                outfit_or_layout: '灰褐短夹克与深灰直筒裤',
                lock_phrase: '60岁王显声，清癯长方脸，双眉完整，左颧下淡色旧斑',
                voice_desc: 'An older calm male baritone voice.',
                voiceLabel: 'Older male, low, measured',
                wiringControl: '锁定脸型与服装',
                wiringNotControl: '动作与光影',
                image_prompt: '16:9 横屏整板，全图共 4 格，纯浅灰无缝背景，王显声，双眉完整无缺口，左颧下方极浅旧斑',
              }],
              scenes: [],
              props: [],
            }),
          },
        }],
      }),
    }
  }
  registerDrama(app, db, { fetchImpl: mockFetch })
  await app.ready()
  const call = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload })
    let body
    try { body = r.json() } catch { body = r.body }
    return { status: r.statusCode, body }
  }
  try {
    const created = await call('POST', '/api/drama/projects', {
      source_type: 'idea',
      title: '排重测试',
      idea_text: '师徒对话',
    })
    const pid = created.body.project.id
    const epId = created.body.episodes[0].id
    await call('PUT', `/api/drama/projects/${pid}/episodes/${epId}`, {
      script_md: '# EP004 入伙\n\n人物：项云峰、王显声\n\n## EP004-SC001 外 · 街口 · 日\n\n王显声（平静）：跟我干。',
    })
    await call('POST', `/api/drama/projects/${pid}/assets`, {
      kind: 'character',
      name: '项云峰',
      appearance: '16岁窄长脸少年，右眉尾浅缺口',
      lock_phrase: '项云峰，窄长脸尖圆下巴，右眉尾浅缺口',
      image_prompt: '16:9 四格纯图板，项云峰，右眉尾浅缺口',
      extra: { assetNo: '图2' },
    })
    const res = await call('POST', `/api/drama/projects/${pid}/episodes/${epId}/ai/assets`, { config: aiConfig })
    assert.equal(res.status, 200)
    assert.equal(res.body.incremental, true)
    assert.equal(res.body.added, 1)
    assert.match(seenSysPrompt, /跨角色排异铁律/)
    assert.match(seenUserPrompt, /全剧角色面部排重禁区/)
    assert.match(seenUserPrompt, /右眉尾浅缺口/)
  } finally {
    await app.close()
    db.close()
  }
})
