// 剧本工坊（深度融合漫剧老李 V8.2.0-SLIM：前置锁 + 导演画风卡 + 四格无脸角色板 / C++场景 / 《素材接线单》 + 七段式投喂稿 + 本地机检与离线HTML分镜看板 + 无限画布联动）
import { randomUUID } from 'node:crypto'
import { badRequest, httpError } from './http-error.js'
import { cleanConfig, upstreamError } from './rewrite.js'
import { cleanCanvas } from './canvas.js'
import {
  DIRECTOR_CARDS, DEFAULT_LOCKS, VISUAL_BASE_TYPES, VIDEO_MODEL_SPECS,
  normalizeLocks, findDirectorCard, findVideoModel, recommendDirectorCards, buildStylePreviewPrompt,
} from './drama-presets.js'
import { combatGuide } from './drama-combat.js'
import { validateEpisodeScript, checkAssetBlocks, checkFeedGate, diffScriptFeed, checkPrevis, autofixFeedText } from './drama-qc.js'
import { buildBoardHtml } from './drama-board.js'
import { sanitizeDramaImagePrompt } from '../../src/utils/drama-prompt.js'

const str = (v, max = 4000) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const int = (v, fallback = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n) : fallback
}
const normalizeTargetSeconds = v => {
  if (v === null || v === undefined || v === '') return 0
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.max(15, Math.min(600, Math.round(n)))
}
const jsonParse = (v, fallback) => {
  if (v && typeof v === 'object') return v
  if (typeof v === 'string') { try { return JSON.parse(v) } catch {} }
  return fallback
}

const VALID_ASPECTS = ['16:9', '9:16', '21:9']
const VALID_FORMS = ['风格化三维', '国漫二次元', '二维动态漫', '实拍写实', '水墨笔触', 'Q版表达']
const VALID_LANGS = ['zh-CN', 'en']
const VALID_KINDS = ['character', 'scene', 'prop']
const pick = (v, list, fallback) => (list.includes(v) ? v : fallback)

const defaultStyleBible = () => ({
  era: '',
  artDirection: '',
  lighting: '',
  palette: '',
  cameraRules: '',
  fixedRules: '',
  variableRules: '',
  lookdevPrompt: '',
  lookdevImageUrl: '',
})

function normalizeStyleBible(raw) {
  const src = jsonParse(raw, {})
  const aliases = {
    artDirection: 'art_direction',
    cameraRules: 'camera_rules',
    fixedRules: 'fixed_rules',
    variableRules: 'variable_rules',
    lookdevPrompt: 'lookdev_prompt',
    lookdevImageUrl: 'lookdev_image_url',
  }
  const base = defaultStyleBible()
  for (const key of Object.keys(base)) {
    const val = typeof src?.[key] === 'string' && src[key].trim()
      ? src[key]
      : typeof src?.[aliases[key]] === 'string' ? src[aliases[key]] : ''
    if (val) base[key] = val.trim().slice(0, 4000)
  }
  return base
}

function buildDefaultLookdevPrompt({ aspectRatio = '16:9', visualBase = '', card = null, styleBible = {}, lang = 'zh-CN' } = {}) {
  const art = styleBible.artDirection || card?.artDirection || visualBase || ''
  const light = styleBible.lighting || card?.lighting || ''
  const pal = styleBible.palette || card?.palette || ''
  const era = styleBible.era || card?.eraHint || ''
  const phrase = card?.phrase || ''
  if (lang === 'en') {
    return `${aspectRatio} widescreen Lookdev frame, empty core environment establishing shot (no characters, no text, no watermark). Style & rendering: ${[visualBase, phrase, art, era, light, pal].filter(Boolean).join('; ')}.`
  }
  return `${aspectRatio}横屏，全剧风格定调测试空镜（无人物、无文字、无水印）。画风与渲染定调：${[visualBase, phrase, era, art, light, pal].filter(Boolean).join('；')}。`
}

const defaultAssetExtra = () => ({
  assetNo: '',
  ageAnchor: '',
  bodyAnchor: '',
  identityTriplet: '',
  antiDrift: '',
  voiceLabel: '',
  wiringControl: '',
  wiringNotControl: '',
})

function normalizeAssetExtra(raw) {
  const src = jsonParse(raw, {})
  const base = defaultAssetExtra()
  for (const key of Object.keys(base)) {
    if (typeof src?.[key] === 'string') base[key] = src[key].trim().slice(0, 1500)
  }
  return base
}

function ensureColumn(db, table, col, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${definition}`)
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS drama_projects (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'idea',
      source_novel_id TEXT NOT NULL DEFAULT '',
      idea_text TEXT NOT NULL DEFAULT '',
      aspect_ratio TEXT NOT NULL DEFAULT '16:9',
      visual_form TEXT NOT NULL DEFAULT '风格化三维',
      prompt_language TEXT NOT NULL DEFAULT 'zh-CN',
      style_bible_json TEXT NOT NULL DEFAULT '{}',
      locks_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS drama_episodes (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      ep_no INTEGER NOT NULL DEFAULT 1,
      title TEXT NOT NULL DEFAULT '',
      source_chapter_id TEXT NOT NULL DEFAULT '',
      source_text TEXT NOT NULL DEFAULT '',
      script_md TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      target_seconds INTEGER NOT NULL DEFAULT 0,
      world_anchor_json TEXT NOT NULL DEFAULT '{}',
      feed_md TEXT NOT NULL DEFAULT '',
      previs_md TEXT NOT NULL DEFAULT '',
      continuity_md TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (project_id) REFERENCES drama_projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS drama_assets (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'character',
      code TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      appearance TEXT NOT NULL DEFAULT '',
      outfit_or_layout TEXT NOT NULL DEFAULT '',
      lock_phrase TEXT NOT NULL DEFAULT '',
      voice_desc TEXT NOT NULL DEFAULT '',
      image_prompt TEXT NOT NULL DEFAULT '',
      image_url TEXT NOT NULL DEFAULT '',
      extra_json TEXT NOT NULL DEFAULT '{}',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (project_id) REFERENCES drama_projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS drama_shots (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      episode_id TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      shot_code TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      scene_ref TEXT NOT NULL DEFAULT '',
      duration_sec INTEGER NOT NULL DEFAULT 5,
      shot_size TEXT NOT NULL DEFAULT '',
      camera_move TEXT NOT NULL DEFAULT '固定',
      start_state TEXT NOT NULL DEFAULT '',
      action_desc TEXT NOT NULL DEFAULT '',
      end_state TEXT NOT NULL DEFAULT '',
      audio_desc TEXT NOT NULL DEFAULT '',
      screen_text TEXT NOT NULL DEFAULT '',
      asset_ids_json TEXT NOT NULL DEFAULT '[]',
      first_frame_prompt TEXT NOT NULL DEFAULT '',
      video_prompt TEXT NOT NULL DEFAULT '',
      image_url TEXT NOT NULL DEFAULT '',
      video_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (project_id) REFERENCES drama_projects(id) ON DELETE CASCADE,
      FOREIGN KEY (episode_id) REFERENCES drama_episodes(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS drama_style_cards (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      base TEXT NOT NULL DEFAULT '真人实拍质感',
      phrase TEXT NOT NULL DEFAULT '',
      era_hint TEXT NOT NULL DEFAULT '',
      art_direction TEXT NOT NULL DEFAULT '',
      lighting TEXT NOT NULL DEFAULT '',
      palette TEXT NOT NULL DEFAULT '',
      camera_rules TEXT NOT NULL DEFAULT '',
      fixed_rules TEXT NOT NULL DEFAULT '',
      pitfall TEXT NOT NULL DEFAULT '',
      fight INTEGER NOT NULL DEFAULT 1,
      vfx INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS drama_style_previews (
      card_id TEXT PRIMARY KEY,
      image_url TEXT NOT NULL DEFAULT '',
      prompt TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_drama_episodes_proj ON drama_episodes(project_id, ep_no);
    CREATE INDEX IF NOT EXISTS idx_drama_assets_proj ON drama_assets(project_id, kind, sort_order);
    CREATE INDEX IF NOT EXISTS idx_drama_shots_ep ON drama_shots(episode_id, sort_order);
  `)

  // 增量迁移旧库字段
  ensureColumn(db, 'drama_projects', 'locks_json', "TEXT NOT NULL DEFAULT '{}'")
  ensureColumn(db, 'drama_episodes', 'world_anchor_json', "TEXT NOT NULL DEFAULT '{}'")
  ensureColumn(db, 'drama_episodes', 'feed_md', "TEXT NOT NULL DEFAULT ''")
  ensureColumn(db, 'drama_episodes', 'previs_md', "TEXT NOT NULL DEFAULT ''")
  ensureColumn(db, 'drama_episodes', 'continuity_md', "TEXT NOT NULL DEFAULT ''")
  ensureColumn(db, 'drama_assets', 'extra_json', "TEXT NOT NULL DEFAULT '{}'")
  ensureColumn(db, 'drama_projects', 'series_plan_json', "TEXT NOT NULL DEFAULT '{}'")
  ensureColumn(db, 'drama_episodes', 'sheet_json', "TEXT NOT NULL DEFAULT '[]'")
  // 资产首次出现在哪一集：AI 从某集剧本里提取、或在某集里手动新增时记下
  ensureColumn(db, 'drama_assets', 'first_episode_id', "TEXT NOT NULL DEFAULT ''")

  // 清洗历史版本写入的工程设定词，避免直接混入生图提示词
  const assetRows = db.prepare("SELECT id, image_prompt FROM drama_assets WHERE image_prompt != ''").all()
  if (assetRows.length) {
    const updPrompt = db.prepare('UPDATE drama_assets SET image_prompt = ? WHERE id = ?')
    const txClean = db.transaction(() => {
      for (const row of assetRows) {
        const cleaned = sanitizeDramaImagePrompt(row.image_prompt)
        if (cleaned && cleaned !== row.image_prompt) updPrompt.run(cleaned, row.id)
      }
    })
    txClean()
  }
}

async function readSseContent(res, resetIdle) {
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let out = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    resetIdle()
    buf += decoder.decode(value, { stream: true })
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      const dataStr = line.slice(5).trim()
      if (!dataStr || dataStr === '[DONE]') continue
      try {
        const evt = JSON.parse(dataStr)
        const delta = evt?.choices?.[0]?.delta?.content
        if (typeof delta === 'string') out += delta
        else if (typeof evt?.choices?.[0]?.message?.content === 'string') out += evt.choices[0].message.content
      } catch {}
    }
  }
  return out
}

async function callJsonLlm(fetchImpl, config, messages, { temperature = 0.65, timeoutMs = 280000 } = {}) {
  const controller = new AbortController()
  let timer = setTimeout(() => controller.abort(), timeoutMs)
  const resetIdle = () => {
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), timeoutMs)
  }
  try {
    const res = await fetchImpl(config.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ model: config.model, messages, temperature, stream: true }),
      signal: controller.signal,
    })
    if (!res.ok) throw await upstreamError(res)
    const ct = res.headers?.get?.('content-type') || ''
    let content = ''
    if (ct.includes('text/event-stream') && res.body?.getReader) {
      content = await readSseContent(res, resetIdle)
    } else {
      const data = await res.json()
      content = data?.choices?.[0]?.message?.content
    }
    if (typeof content !== 'string' || !content.trim()) throw httpError(502, '模型未返回有效内容')
    const trimmed = content.trim()
    let rawJson = trimmed
    if (trimmed.startsWith('```')) {
      const nl = trimmed.indexOf('\n')
      const lastFence = trimmed.lastIndexOf('```')
      if (nl > 0 && lastFence > nl) rawJson = trimmed.slice(nl + 1, lastFence).trim()
    }
    const start = rawJson.indexOf('{')
    const end = rawJson.lastIndexOf('}')
    if (start < 0 || end <= start) throw httpError(502, '模型返回内容不是有效的 JSON 格式')
    const slice = rawJson.slice(start, end + 1)
    try {
      return JSON.parse(slice)
    } catch {
      const cleaned = slice.replace(/,\s*([}\]])/g, '$1')
      return JSON.parse(cleaned)
    }
  } catch (err) {
    if (err.statusCode) throw err
    if (controller.signal.aborted) throw httpError(502, '模型生成耗时过长已超时，请减少单集人物后重试或更换更快模型')
    const detail = err?.cause?.code || err?.cause?.message || err.message || '调用模型失败'
    throw httpError(502, `模型连接中断（${detail}），请重试`)
  } finally {
    clearTimeout(timer)
  }
}

const epTag = n => `EP${String(Math.max(1, int(n, 1))).padStart(3, '0')}`
const shotTag = (epNo, idx) => `SHOT-${epTag(epNo)}-${String(idx + 1).padStart(3, '0')}`

function makeCode(kind, name, idx) {
  const prefix = kind === 'character' ? 'CHR' : kind === 'scene' ? 'SCN' : 'PRP'
  const ascii = String(name || '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 12)
  return `${prefix}-${ascii || String(idx + 1).padStart(2, '0')}`
}

/** 全剧分集规划：一句话梗概、主线与阶段、每集的目标/开场钩子/集尾断章。 */
export function normalizeSeriesPlan(raw) {
  const src = typeof raw === 'string' ? jsonParse(raw, {}) : (raw && typeof raw === 'object' ? raw : {})
  const seen = new Set()
  const episodes = (Array.isArray(src.episodes) ? src.episodes : [])
    .map((e, i) => ({
      ep_no: Math.max(1, Math.min(999, int(e?.ep_no, i + 1))),
      title: str(e?.title, 120),
      goal: str(e?.goal, 600),
      hook: str(e?.hook, 300),
      cliffhanger: str(e?.cliffhanger, 300),
    }))
    .filter(e => (e.title || e.goal || e.hook || e.cliffhanger) && !seen.has(e.ep_no) && seen.add(e.ep_no))
    .sort((a, b) => a.ep_no - b.ep_no)
    .slice(0, 200)
  return {
    logline: str(src.logline, 600),
    arcs: str(src.arcs, 4000),
    payoff: str(src.payoff, 1000),
    episodes,
  }
}

/** 给单集剧本生成用的规划上下文：全剧梗概 + 本集规划 + 前后集衔接。 */
export function seriesPlanContext(plan, epNo) {
  if (!plan) return ''
  const eps = plan.episodes || []
  const cur = eps.find(e => e.ep_no === epNo)
  if (!plan.logline && !cur) return ''
  const line = e => `第${e.ep_no}集「${e.title || '未命名'}」：${e.goal || ''}${e.cliffhanger ? `（断章：${e.cliffhanger}）` : ''}`
  const prev = eps.find(e => e.ep_no === epNo - 1)
  const next = eps.find(e => e.ep_no === epNo + 1)
  return [
    '全剧规划（本集必须服务于这条主线，不得提前透支后续集的爆点）：',
    plan.logline ? `一句话梗概：${plan.logline}` : '',
    plan.arcs ? `主线与阶段：${plan.arcs.slice(0, 1200)}` : '',
    prev ? `上一集：${line(prev)}` : '',
    cur ? `本集规划：${line(cur)}${cur.hook ? `；开场钩子：${cur.hook}` : ''}` : '',
    next ? `下一集：${line(next)}（本集断章要能自然接到这里）` : '',
  ].filter(Boolean).join('\n')
}

function hydrateProjectRow(row) {
  if (!row) return null
  return {
    ...row,
    style_bible: normalizeStyleBible(row.style_bible_json),
    locks: normalizeLocks(row.locks_json),
    series_plan: normalizeSeriesPlan(row.series_plan_json),
  }
}

/** 故事板图的版式：格数 = 该段镜数。 */
export function sheetLayout(n) {
  if (n <= 3) return `单行 ${n} 格`
  if (n === 4) return '2×2'
  if (n === 5) return '单行 5 格'
  if (n === 6) return '2×3'
  if (n <= 8) return '2×4'
  if (n === 9) return '3×3'
  return '3×4'
}

/** 按单段时长上限把镜头切成段（一段一张故事板图），每段最多 12 格。 */
export function groupShotsIntoSegments(shots, capSec) {
  const segs = []
  let cur = null
  for (const s of shots) {
    const d = Math.max(1, Number(s.duration_sec) || 5)
    if (!cur || cur.seconds + d > capSec || cur.shots.length >= 12) {
      cur = { seg_no: segs.length + 1, seconds: 0, shots: [] }
      segs.push(cur)
    }
    cur.shots.push(s)
    cur.seconds += d
  }
  return segs
}

export function normalizeSheets(raw) {
  const list = typeof raw === 'string' ? jsonParse(raw, []) : raw
  if (!Array.isArray(list)) return []
  return list.slice(0, 60).map((x, i) => ({
    seg_no: Math.max(1, int(x?.seg_no, i + 1)),
    title: str(x?.title, 120),
    seconds: Math.max(0, int(x?.seconds, 0)),
    shot_ids: Array.isArray(x?.shot_ids) ? x.shot_ids.map(v => str(v, 64)).filter(Boolean).slice(0, 12) : [],
    shot_codes: Array.isArray(x?.shot_codes) ? x.shot_codes.map(v => str(v, 64)).filter(Boolean).slice(0, 12) : [],
    panels: Math.max(1, Math.min(12, int(x?.panels, 1))),
    layout: str(x?.layout, 40),
    prompt: str(x?.prompt, 8000),
    image_url: str(x?.image_url, 500),
  }))
}

function hydrateEpisodeRow(row) {
  if (!row) return null
  return {
    ...row,
    target_seconds: Number(row.target_seconds) > 0 ? Number(row.target_seconds) : null,
    world_anchor: jsonParse(row.world_anchor_json, {}),
    sheets: normalizeSheets(row.sheet_json),
  }
}

function hydrateAssetRow(row, idx = 0) {
  const extra = normalizeAssetExtra(row.extra_json)
  if (!extra.assetNo) extra.assetNo = `图${idx + 1}`
  return { ...row, extra }
}

function hydrateShotRow(row) {
  return {
    ...row,
    asset_ids: jsonParse(row.asset_ids_json, []),
  }
}

function extractImageRef(url) {
  const s = String(url || '').trim()
  const ai = s.match(/^\/api\/images\/([0-9a-f-]+)\/file$/i)
  if (ai) return { source: 'ai', ref: ai[1] }
  const asset = s.match(/^\/api\/canvases\/assets\/([0-9a-f-]+\.(?:png|jpg|webp))$/i)
  if (asset) return { source: 'asset', ref: asset[1] }
  return null
}

function buildStyleSummaryText(project) {
  const sb = project.style_bible || defaultStyleBible()
  const lk = project.locks || DEFAULT_LOCKS
  const vm = findVideoModel(lk.videoModel)
  return [
    `【全局视觉定调】${project.title}（${lk.visualBase} · ${project.aspect_ratio} · ${vm.name}）`,
    sb.era ? `时代背景：${sb.era}` : '',
    sb.artDirection ? `整体画风：${sb.artDirection}` : '',
    sb.lighting ? `光影基调：${sb.lighting}` : '',
    sb.palette ? `色彩方案：${sb.palette}` : '',
    sb.cameraRules ? `材质与景深：${sb.cameraRules}` : '',
    sb.fixedRules ? `跨镜固定项：${sb.fixedRules}` : '',
  ].filter(Boolean).join('\n')
}

export function buildAssetBlocksMd({ project, assets }) {
  const lk = project.locks || DEFAULT_LOCKS
  const lines = [
    `# ${project.title} · P2 资产提示词与《素材接线单》`,
    '',
    `> 素材形态：M1（编号占位 · 图号 ${assets.length} 个 · 接线单见文末）`,
    '',
    '## P2.5 · 资产出图提示词',
    '',
  ]

  assets.forEach((a, idx) => {
    const no = (a.extra?.assetNo || `图${idx + 1}`).replace(/^图/, '')
    const kindLabel = a.kind === 'character'
      ? `角色${lk.charLayout === '3:2八格拼版' ? '八格拼版' : '四格纯图板'}`
      : a.kind === 'scene'
        ? (lk.sceneScheme === '双图方案C+' ? '场景五宫格' : '实景等轴测站位图 · 二合一方案 C++')
        : '道具设定图'
    lines.push(`#### 图${no} · ${a.name}（${kindLabel}）`)
    lines.push('')
    if (a.kind === 'scene' && lk.sceneScheme === '双图方案C+') {
      lines.push(`**场景定位：** ${a.name}（左 2/3 高角全景 + 右 1/3 四向无人空镜）`)
      lines.push('**五宫格内容分配：** 模式A 单场景鸟瞰+四向')
      lines.push('**参考场景锁定模式：** 仅允许摄影机移动')
      lines.push('')
    }
    if (a.kind === 'character') {
      if (a.extra?.ageAnchor || a.extra?.bodyAnchor) {
        lines.push(`**角色锚点：** ${[a.extra.ageAnchor, a.extra.bodyAnchor].filter(Boolean).join(' · ')}`)
      }
      if (a.extra?.identityTriplet) lines.push(`**身份外观三件套：** ${a.extra.identityTriplet}`)
      if (a.extra?.antiDrift) lines.push(`**反漂移清单：** ${a.extra.antiDrift}`)
      if (a.voice_desc) lines.push(`**Voice Description（不进图）：** ${a.voice_desc}`)
      if (a.extra?.voiceLabel) lines.push(`**图底音色速览标签：** \`${a.extra.voiceLabel}\``)
      lines.push('')
    }
    lines.push('```text')
    lines.push((a.image_prompt || a.appearance || a.name).trim())
    lines.push('```')
    lines.push('')
  })

  lines.push('## 《素材接线单》')
  lines.push('')
  lines.push('| 图号 | 类型 | 用途（只控制什么） | 你该挂哪张 | 不控制什么 |')
  lines.push('|---|---|---|---|---|')
  assets.forEach((a, idx) => {
    const no = a.extra?.assetNo || `图${idx + 1}`
    const t = a.kind === 'character' ? '角色参考' : a.kind === 'scene' ? '场景参考' : '道具参考'
    const ctrl = a.extra?.wiringControl || `锁定 ${a.name} 核心外观${a.lock_phrase ? `（${a.lock_phrase}）` : ''}`
    const notCtrl = a.extra?.wiringNotControl || '具体动作姿态与镜头光影'
    lines.push(`| ${no} | ${t} | ${ctrl} | 你出的「${no} · ${a.name}」设定图 | ${notCtrl} |`)
  })
  return lines.join('\n')
}

export function buildSynthesizedFeedMd({ project, episode, assets, shots, customCards = [] }) {
  if (episode.feed_md && episode.feed_md.trim() && episode.feed_md.includes('【时间轴分镜】')) {
    return episode.feed_md.trim()
  }
  const lk = project.locks || DEFAULT_LOCKS
  const vm = findVideoModel(lk.videoModel)
  const sb = project.style_bible || defaultStyleBible()
  const card = findDirectorCard(lk.directorCardId, customCards)
  const assetById = new Map(assets.map(a => [a.id, a]))
  const segLimit = vm.feedTargetSec
  const segments = []
  let cur = []
  let curSec = 0

  for (const s of shots) {
    const d = Math.max(2, Number(s.duration_sec) || 5)
    if (cur.length && curSec + d > segLimit) {
      segments.push(cur)
      cur = []
      curSec = 0
    }
    cur.push(s)
    curSec += d
  }
  if (cur.length) segments.push(cur)
  if (!segments.length) segments.push([])

  const lines = []
  segments.forEach((group, sIdx) => {
    const total = group.reduce((sum, x) => sum + (Number(x.duration_sec) || 5), 0) || 5
    lines.push(`### 段${sIdx + 1}（段${sIdx + 1}/${segments.length} · 时长 ${total}s）`)
    lines.push('')
    lines.push('```text')
    lines.push(`【画幅风格】${project.aspect_ratio} 横屏, ${sb.era || card.eraHint}, ${card.phrase}${vm.styleTag}`)

    const usedAssets = new Map()
    group.forEach(sh => {
      for (const aid of sh.asset_ids || []) {
        const a = assetById.get(aid)
        if (a) usedAssets.set(a.id, a)
      }
    })
    const scenes = [...usedAssets.values()].filter(a => a.kind === 'scene')
    const props = [...usedAssets.values()].filter(a => a.kind === 'prop')
    const chars = [...usedAssets.values()].filter(a => a.kind === 'character')

    const sceneText = scenes.length
      ? scenes.map((sc, i) => `${i === 0 ? '实景布局与初始站位参考图：' : '切场至：'}@${sc.extra?.assetNo || '图1'}${sc.name}（封闭完整室内空间与屋顶结构）`).join('，')
      : `@图1${assets.find(a => a.kind === 'scene')?.name || '主场景'}`
    const propText = props.length
      ? props.map(p => `@PRP-${p.name}（${p.extra?.assetNo || '图8'}，外观以道具参考图锁定）`).join('；')
      : ''
    lines.push(`【场景资产】${sceneText}${propText ? `；${propText}` : ''}。时段光影：${sb.lighting || '主侧光自然清晰，暗部补清透天光'}`)

    if (chars.length) {
      lines.push('【核心人物】')
      chars.forEach(c => {
        lines.push(`- @${c.name}（${c.extra?.assetNo || '图2'}，声线锁：${c.voice_desc || 'natural clear voice'}）`)
      })
    } else {
      lines.push('【核心人物】按镜头主体入画。')
    }

    const posList = chars.length
      ? chars.map(c => `@${c.name}（位于场景对应区域，面朝目标对象，手头事务：${group[0]?.action_desc?.slice(0, 20) || '推进剧情动作'}）`).join('；')
      : '主体位于画面前景中心区域'
    lines.push(`【站位声明】${posList}。机位侧=主光源侧45度 | 固定可见锚=墙体门窗结构与天花板吊顶`)
    lines.push('【时间轴分镜】')
    let t = 0
    group.forEach((sh, j) => {
      const d = Math.max(2, Number(sh.duration_sec) || 5)
      const startStr = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
      const endStr = `${String(Math.floor((t + d) / 60)).padStart(2, '0')}:${String((t + d) % 60).padStart(2, '0')}`
      t += d
      const dialogue = sh.audio_desc ? `台词：${sh.audio_desc}` : '台词：无。'
      lines.push(`${startStr}-${endStr} [镜头${j + 1}] ${sh.shot_size || '中近景'} ・ 50mm ・ 侧45度平视 ・ ${sh.camera_move || '固定'}（叙事推进）。画面主体：${sh.first_frame_prompt || sh.start_state} ${sh.action_desc || ''}。声音：环境音自然清晰。${dialogue}`)
    })
    lines.push('【音效】贴合动作与环境的真实拟音。')
    lines.push('【强制禁止项】画面：禁字幕、禁水印（含 Logo）、禁素模彩偶质感与露天无顶矮墙剖面泄漏；音频：禁背景音乐、禁旁白。')
    lines.push('```')
    lines.push('')
  })
  return lines.join('\n')
}

export function buildMarkdownBundle({ project, episode, assets, shots, customCards = [] }) {
  const ep = epTag(episode.ep_no)
  const lk = project.locks || DEFAULT_LOCKS
  const vm = findVideoModel(lk.videoModel)
  const sb = project.style_bible || defaultStyleBible()
  const card = findDirectorCard(lk.directorCardId, customCards)
  const assetById = new Map(assets.map(a => [a.id, a]))

  const scriptMd = episode.script_md?.trim()
    ? episode.script_md.trim()
    : `# ${ep} ${episode.title || project.title}\n\n（暂无剧本内容）`

  const assetsDoc = buildAssetBlocksMd({ project, assets })
  const feedDoc = buildSynthesizedFeedMd({ project, episode, assets, shots, customCards })

  const storyboardMd = [
    `# ${ep} 分镜`,
    '',
    ...shots.flatMap((s, idx) => {
      const bound = (s.asset_ids || []).map(id => assetById.get(id)).filter(Boolean)
      const castText = bound.length
        ? bound.map(a => `${a.kind === 'character' ? '人物' : a.kind === 'scene' ? '地点' : '道具'}「${a.name}」`).join('；')
        : '无'
      return [
        `## ${s.shot_code || shotTag(episode.ep_no, idx)} · ${s.title || `镜头 ${idx + 1}`}`,
        `- 来源：${s.scene_ref || `${ep}-SC001`}`,
        `- 时长：${s.duration_sec || 5}s`,
        `- 景别/机位：${s.shot_size || '中景'}`,
        `- 运镜：${s.camera_move || '固定'}`,
        `- 起点：${s.start_state || ''}`,
        `- 动作：${s.action_desc || ''}`,
        `- 终点：${s.end_state || ''}`,
        `- 声音：${s.audio_desc || '环境音'}`,
        s.screen_text ? `- 画面文字：${s.screen_text}` : '',
        `- 出场设定：${castText}`,
        '',
        '### 首帧提示词',
        `> ${(s.first_frame_prompt || '').replace(/\n+/g, ' ')}`,
        '',
      ].filter(x => x !== '')
    }),
    ...(() => {
      const sheets = normalizeSheets(episode.sheets ?? episode.sheet_json).filter(x => x.prompt)
      if (!sheets.length) return []
      return [
        '',
        '# 故事板图（每段一张 · CLEAN_GRID 干净版）',
        '',
        ...sheets.flatMap(x => [
          `## 段${x.seg_no}${x.title ? ` · ${x.title}` : ''}（${x.panels} 格 · ${x.layout} · ${x.shot_codes.join('、')}）`,
          '```text',
          x.prompt,
          '```',
          '',
        ]),
        `故事板图：${sheets.map(x => `段${x.seg_no} ✅ ${x.panels}(${x.layout})`).join(' · ')}`,
      ]
    })(),
  ].join('\n')

  const boardMasterMd = [
    `# ${project.title} · ${ep} 完整交付与七段式投喂稿`,
    '',
    `> 素材形态：M1（编号占位 · 图号 ${assets.length} 个 · 接线单见文末）`,
    `【画幅】：${project.aspect_ratio}`,
    `【模型版本】：${lk.videoModel}`,
    '',
    '## P0A · 创作基准',
    '',
    '| 项 | 内容 |',
    '|---|---|',
    `| 素材来源 | ${project.source_type === 'novel' ? '② 改编' : '① 原创'} |`,
    `| 模型版本 | ${vm.name} |`,
    `| 成片画幅 | ${project.aspect_ratio} |`,
    `| 段缝衔接 | ${lk.segmentTransition} |`,
    `| 角色板式 | ${lk.charLayout} |`,
    `| 场景方案 | ${lk.sceneScheme} |`,
    `| 影像基底与导演卡 | ${lk.visualBase} · ${card.name} |`,
    '',
    '## P1 · 剧本',
    '',
    scriptMd,
    '',
    '## P2 · 资产清单',
    '',
    '| 编码 | 名字 | 视图 | 图号 |',
    '|---|---|---|---|',
    ...assets.map((a, idx) => `| ${a.code || makeCode(a.kind, a.name, idx)} | ${a.name} | ${a.kind === 'character' ? lk.charLayout : a.kind === 'scene' ? lk.sceneScheme : '道具设定图'} | @${a.extra?.assetNo || `图${idx + 1}`} |`),
    '',
    assetsDoc,
    '',
    '## P4 · 投喂提示词',
    '',
    feedDoc,
    ...(episode.previs_md ? ['', '## P4.5 · 预演故事板', '', episode.previs_md] : []),
    ...(episode.continuity_md ? ['', '## P5 · 跨镜连续性台账', '', episode.continuity_md] : []),
  ].join('\n')

  return {
    '剧本.md': scriptMd,
    '资产提示词与接线单.md': assetsDoc,
    '分镜.md': storyboardMd,
    '七段式投喂稿.md': feedDoc,
    '完整交付主档.md': boardMasterMd,
  }
}

export function parseFeedSegments(feedMd) {
  const src = String(feedMd || '')
  if (!src.trim()) return []
  const segments = []
  // 兼容代码块正常闭合（```）以及最后一段漏写闭合反引号（遇到下个标题、《附表》或全文末尾时自动收尾；注意 m 模式下不能用 $）
  const re = /^#{2,4}\s*([^\n]+)\n+\s*```[^\n]*\n([\s\S]*?)(?:\n```[ \t]*(?=\n|$)|(?=\n+#{2,4}\s)|(?=\n+《[^》\n]+》)|(?![\s\S]))/gm
  let m
  while ((m = re.exec(src))) {
    const heading = m[1].trim()
    const prompt = m[2].trim()
    if (!prompt) continue
    if (!/^(?:段|第)\s*\d+|【(?:时间轴分镜|画幅风格|场景资产|核心人物)】/.test(heading + '\n' + prompt)) continue
    let label = heading
    const titleMatch = heading.match(/^(段\d+|第\d+段)[（(]([^）)]+)[）)]/)
    if (titleMatch) {
      const parts = titleMatch[2].split(/[·｜|]/).map(s => s.trim()).filter(Boolean)
      const desc = parts.filter(p => !/^段\d+\/\d+$/.test(p) && !/^时长\d+s?$/i.test(p)).join(' · ')
      label = desc ? `${titleMatch[1]} · ${desc}` : titleMatch[1]
    }
    const durMatch = heading.match(/时长\s*(\d+)\s*s?/i)
    const duration = durMatch ? Number(durMatch[1]) : 12
    segments.push({ label: label.slice(0, 120), prompt, duration })
  }
  return segments
}

function buildCanvasPayload({ project, episode, assets, shots }) {
  const ratio = project.aspect_ratio === '9:16' ? '9:16' : '16:9'
  const videoSize = ratio === '9:16' ? '720x1280' : '1280x720'
  const vm = findVideoModel((project.locks || DEFAULT_LOCKS).videoModel)
  const nodes = []
  const edges = []
  const sb = project.style_bible || defaultStyleBible()

  const styleTextId = randomUUID()
  nodes.push({
    id: styleTextId,
    type: 'text',
    position: { x: 60, y: 80 },
    width: 300,
    height: 240,
    data: { text: buildStyleSummaryText(project), color: 'blue' },
  })

  let lookdevNodeId = ''
  if (sb.lookdevPrompt || sb.lookdevImageUrl) {
    lookdevNodeId = randomUUID()
    const ref = extractImageRef(sb.lookdevImageUrl)
    nodes.push({
      id: lookdevNodeId,
      type: 'image',
      position: { x: 60, y: 370 },
      width: 320,
      data: {
        label: '视觉定调参考',
        prompt: sb.lookdevPrompt || buildStyleSummaryText(project),
        ratio,
        tier: '1k',
        n: 1,
        results: ref ? [ref] : [],
        active: 0,
        jobId: '',
      },
    })
    edges.push({ id: randomUUID(), source: styleTextId, target: lookdevNodeId, label: '整体风格' })
  }

  const assetNodeMap = new Map()
  const assetByNo = new Map()
  assets.forEach((asset, idx) => {
    const nodeId = randomUUID()
    assetNodeMap.set(asset.id, nodeId)
    const ref = extractImageRef(asset.image_url)
    const assetNo = String(asset.extra?.assetNo || '').trim()
    if (assetNo) assetByNo.set(assetNo, { nodeId, assetNo, hasImage: Boolean(ref) })
    nodes.push({
      id: nodeId,
      type: 'image',
      position: { x: 460, y: 80 + idx * 320 },
      width: 320,
      data: {
        label: `${assetNo ? `${assetNo} ` : ''}${asset.name || ''}`.trim(),
        prompt: sanitizeDramaImagePrompt(asset.image_prompt || asset.appearance || ''),
        ratio: asset.kind === 'character' && project.locks?.charLayout === '3:2八格拼版' ? '3:2' : '16:9',
        tier: '1k',
        n: 1,
        results: ref ? [ref] : [],
        active: 0,
        jobId: '',
      },
    })
    if (lookdevNodeId) {
      edges.push({ id: randomUUID(), source: lookdevNodeId, target: nodeId, label: '风格约束' })
    }
  })

  const feedSegments = parseFeedSegments(episode.feed_md)
  if (feedSegments.length) {
    // 已有投喂稿时：按投喂稿分段生成视频卡，自动连线该段引用的资产图片卡，并把正文里的全局图号映射为当前视频卡的局部 @图N（配合画布 @ 标签）
    feedSegments.forEach((seg, idx) => {
      const vidId = randomUUID()
      const seen = new Set()
      const matchedAssets = []
      for (const match of seg.prompt.matchAll(/[@＠]?图(\d+)/g)) {
        const key = `图${match[1]}`
        if (seen.has(key)) continue
        const found = assetByNo.get(key)
        if (found) {
          seen.add(key)
          matchedAssets.push(found)
        }
      }
      // 有图的资产排前面连线，确保画布中 linkedImages 的 1..N 编号与正文 @图1..@图N 严格对齐
      matchedAssets.sort((a, b) => Number(b.hasImage) - Number(a.hasImage))
      const localIndex = new Map()
      matchedAssets.forEach((item, i) => {
        localIndex.set(item.assetNo, i + 1)
        edges.push({ id: randomUUID(), source: item.nodeId, target: vidId, label: '资产参考' })
      })
      if (!matchedAssets.length) {
        // 正文未写图号时，兜底挂载分镜已绑定的资产；仍无资产则挂载视觉风格卡
        const fallbackIds = [...new Set(shots.flatMap(s => s.asset_ids || []).map(id => assetNodeMap.get(id)).filter(Boolean))]
        if (fallbackIds.length) {
          for (const sourceNodeId of fallbackIds) edges.push({ id: randomUUID(), source: sourceNodeId, target: vidId, label: '资产参考' })
        } else if (lookdevNodeId) {
          edges.push({ id: randomUUID(), source: lookdevNodeId, target: vidId, label: '风格' })
        }
      }
      const mappedPrompt = seg.prompt.replace(/[@＠]?图(\d+)/g, (full, num) => {
        const local = localIndex.get(`图${num}`)
        return local ? `@图${local}` : full
      })
      const sec = Math.max(4, Math.min(vm.maxSec, Math.round(seg.duration || Math.min(12, vm.maxSec))))
      nodes.push({
        id: vidId,
        type: 'video',
        position: { x: 920, y: 80 + idx * 360 },
        width: 340,
        data: {
          label: seg.label,
          prompt: mappedPrompt,
          size: videoSize,
          seconds: String(sec),
          videoId: '',
        },
      })
    })
  } else {
    shots.forEach((shot, idx) => {
      const y = 80 + idx * 340
      const imgId = randomUUID()
      const ref = extractImageRef(shot.image_url)
      const shotLabel = `【${shot.shot_code || shotTag(episode.ep_no, idx)} · ${shot.title || `镜头${idx + 1}`}】`
      nodes.push({
        id: imgId,
        type: 'image',
        position: { x: 920, y },
        width: 340,
        data: {
          label: `${shot.shot_code || shotTag(episode.ep_no, idx)} · ${shot.title || `镜头${idx + 1}`}`,
          prompt: `${shotLabel}\n${shot.first_frame_prompt || shot.start_state || ''}`.trim(),
          ratio,
          tier: '1k',
          n: 1,
          results: ref ? [ref] : [],
          active: 0,
          jobId: '',
        },
      })

      for (const assetId of shot.asset_ids || []) {
        const sourceNodeId = assetNodeMap.get(assetId)
        if (sourceNodeId) {
          edges.push({ id: randomUUID(), source: sourceNodeId, target: imgId, label: '资产参考' })
        }
      }
      if (!(shot.asset_ids || []).length && lookdevNodeId) {
        edges.push({ id: randomUUID(), source: lookdevNodeId, target: imgId, label: '风格' })
      }

      const vidId = randomUUID()
      const presets = vm.canvasSecPresets || [4, 8, 12]
      const fallbackSec = presets.includes(8) ? 8 : presets[presets.length - 1]
      const sec = presets.reduce((a, b) => (Math.abs(b - (shot.duration_sec || 5)) < Math.abs(a - (shot.duration_sec || 5)) ? b : a), fallbackSec)
      nodes.push({
        id: vidId,
        type: 'video',
        position: { x: 1360, y },
        width: 340,
        data: {
          label: `${shot.shot_code || shotTag(episode.ep_no, idx)} · 视频`,
          prompt: shot.video_prompt || `${shot.action_desc || ''} ${shot.camera_move || ''}`.trim(),
          size: videoSize,
          seconds: String(sec),
          videoId: str(shot.video_id, 64),
        },
      })
      edges.push({ id: randomUUID(), source: imgId, target: vidId, label: '首帧' })
    })
  }

  const ep = epTag(episode.ep_no)
  return cleanCanvas({
    title: `${project.title} · ${ep} 分镜流水线`,
    nodes,
    edges,
    viewport: { x: 40, y: 40, zoom: 0.65 },
  })
}

/** 按目标时长挑剧本检查的档位：≤90 秒漫剧档，≥150 秒长档，其余标准档。 */
export function episodeProfile(targetSeconds) {
  const t = Number(targetSeconds) || 0
  if (!t) return 'auto'
  if (t <= 90) return 'manju'
  if (t >= 150) return 'long'
  return 'standard'
}

/** 投喂稿里「### 段N」的段数。 */
export function countFeedSegments(feedMd) {
  return (String(feedMd || '').match(/^###\s+段\d+/gm) || []).length
}

export function registerDrama(app, db, { fetchImpl = fetch } = {}) {
  initSchema(db)

  const getProject = id => hydrateProjectRow(db.prepare('SELECT * FROM drama_projects WHERE id = ?').get(id))
  const getEpisode = (projectId, epId) => hydrateEpisodeRow(db.prepare('SELECT * FROM drama_episodes WHERE id = ? AND project_id = ?').get(epId, projectId))
  const listAssets = projectId => db.prepare('SELECT * FROM drama_assets WHERE project_id = ? ORDER BY sort_order ASC, created_at ASC').all(projectId).map((r, i) => hydrateAssetRow(r, i))
  const listShots = episodeId => db.prepare('SELECT * FROM drama_shots WHERE episode_id = ? ORDER BY sort_order ASC, created_at ASC').all(episodeId).map(hydrateShotRow)

  function requireProject(id) {
    const project = getProject(id)
    if (!project) throw httpError(404, '剧本项目不存在')
    return project
  }

  function requireEpisode(projectId, epId) {
    const ep = getEpisode(projectId, epId)
    if (!ep) throw httpError(404, '分集不存在')
    return ep
  }

  const previewMap = () => {
    const map = new Map()
    for (const row of db.prepare('SELECT card_id, image_url, prompt FROM drama_style_previews').all()) {
      map.set(row.card_id, { imageUrl: row.image_url || '', prompt: row.prompt || '' })
    }
    return map
  }
  const attachPreview = (card, previews) => {
    const saved = previews.get(card.id)
    const defaultPreviewPrompt = card.defaultPreviewPrompt || buildStylePreviewPrompt(card)
    return {
      ...card,
      defaultPreviewPrompt,
      previewPrompt: (saved?.prompt || '').trim() || card.previewPrompt || defaultPreviewPrompt,
      previewImageUrl: saved?.imageUrl || card.previewImageUrl || '',
    }
  }

  const listCustomCards = (previews = previewMap()) => db.prepare('SELECT * FROM drama_style_cards ORDER BY updated_at DESC').all().map(r => attachPreview({
    id: r.id,
    name: r.name,
    base: VISUAL_BASE_TYPES.includes(r.base) ? r.base : '真人实拍质感',
    group: '我的自定义',
    readiness: 'A',
    fight: Number(r.fight ?? 1),
    vfx: Number(r.vfx ?? 1),
    nativeGenre: '自定义风格',
    pitfall: r.pitfall || '',
    phrase: r.phrase || '',
    eraHint: r.era_hint || '',
    artDirection: r.art_direction || '',
    lighting: r.lighting || '',
    palette: r.palette || '',
    cameraRules: r.camera_rules || '',
    fixedRules: r.fixed_rules || '',
    isCustom: true,
  }, previews))
  const listAllCards = () => {
    const previews = previewMap()
    return [
      ...listCustomCards(previews),
      ...DIRECTOR_CARDS.map(c => attachPreview(c, previews)),
    ]
  }
  const resolveCard = id => findDirectorCard(id, listCustomCards())

  // ---------- 0. 导演风格与前置锁预设 + 题材推荐 + 自定义风格卡 + 全局样张 ----------
  app.get('/api/drama/presets', () => {
    const previews = previewMap()
    const customCards = listCustomCards(previews)
    return {
      directorCards: [...customCards, ...DIRECTOR_CARDS.map(c => attachPreview(c, previews))],
      customCards,
      defaultLocks: DEFAULT_LOCKS,
      videoModels: VIDEO_MODEL_SPECS,
      laoliEngineReady: true,
    }
  })

  app.post('/api/drama/styles/recommend', req => {
    const body = req.body || {}
    const query = str(body.query, 500)
    const visualBase = VISUAL_BASE_TYPES.includes(body.visual_base) ? body.visual_base : ''
    const top = Math.max(1, Math.min(20, int(body.top, 6)))
    return recommendDirectorCards(query, { visualBase, top, cards: listAllCards() })
  })

  app.post('/api/drama/styles', req => {
    const body = req.body || {}
    const name = str(body.name, 80)
    if (!name) throw badRequest('请填写风格卡名称')
    const base = VISUAL_BASE_TYPES.includes(body.base) ? body.base : '真人实拍质感'
    const phrase = str(body.phrase, 400) || str(body.artDirection, 300) || name
    const id = str(body.id, 64) || `custom-${randomUUID().slice(0, 8)}`
    const now = Date.now()
    const fight = Math.max(0, Math.min(3, int(body.fight, 1)))
    const vfx = Math.max(0, Math.min(3, int(body.vfx, 1)))
    db.prepare(`
      INSERT INTO drama_style_cards (id, name, base, phrase, era_hint, art_direction, lighting, palette, camera_rules, fixed_rules, pitfall, fight, vfx, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name=excluded.name, base=excluded.base, phrase=excluded.phrase,
        era_hint=excluded.era_hint, art_direction=excluded.art_direction,
        lighting=excluded.lighting, palette=excluded.palette,
        camera_rules=excluded.camera_rules, fixed_rules=excluded.fixed_rules,
        pitfall=excluded.pitfall, fight=excluded.fight, vfx=excluded.vfx, updated_at=excluded.updated_at
    `).run(
      id, name, base, phrase,
      str(body.eraHint, 500), str(body.artDirection, 1000),
      str(body.lighting, 800), str(body.palette, 600),
      str(body.cameraRules, 800), str(body.fixedRules, 800),
      str(body.pitfall, 300), fight, vfx, now, now,
    )
    return listCustomCards().find(c => c.id === id)
  })

  app.put('/api/drama/styles/:styleId/preview', req => {
    const styleId = str(req.params.styleId, 64)
    if (!styleId) throw badRequest('缺少风格卡编号')
    const card = listAllCards().find(c => c.id === styleId)
    if (!card) throw httpError(404, '风格卡不存在')
    const body = req.body || {}
    const imageUrl = str(body.image_url, 500)
    const prompt = str(body.prompt, 3000) || card.previewPrompt || card.defaultPreviewPrompt
    const now = Date.now()
    db.prepare(`
      INSERT INTO drama_style_previews (card_id, image_url, prompt, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(card_id) DO UPDATE SET
        image_url=excluded.image_url,
        prompt=excluded.prompt,
        updated_at=excluded.updated_at
    `).run(styleId, imageUrl, prompt, now)
    return {
      cardId: styleId,
      previewImageUrl: imageUrl,
      previewPrompt: prompt,
      defaultPreviewPrompt: card.defaultPreviewPrompt || buildStylePreviewPrompt(card),
      updatedAt: now,
    }
  })

  app.delete('/api/drama/styles/:styleId', req => {
    db.prepare('DELETE FROM drama_style_cards WHERE id = ?').run(req.params.styleId)
    db.prepare('DELETE FROM drama_style_previews WHERE card_id = ?').run(req.params.styleId)
    return { ok: true }
  })

  // ---------- 1. 项目 CRUD ----------
  app.get('/api/drama/projects', () => {
    const rows = db.prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM drama_episodes e WHERE e.project_id = p.id) AS episode_count,
        (SELECT COUNT(*) FROM drama_assets a WHERE a.project_id = p.id) AS asset_count,
        (SELECT COUNT(*) FROM drama_shots s WHERE s.project_id = p.id) AS shot_count
      FROM drama_projects p
      ORDER BY p.updated_at DESC
    `).all()
    return rows.map(hydrateProjectRow)
  })

  app.post('/api/drama/projects', { bodyLimit: 10 * 1024 * 1024 }, req => {
    const body = req.body || {}
    const sourceType = body.source_type === 'novel' ? 'novel' : 'idea'
    const sourceNovelId = str(body.source_novel_id, 64)
    const localBookId = str(body.local_book_id, 64)
    const directChapters = Array.isArray(body.source_chapters)
      ? body.source_chapters
          .map((c, idx) => ({
            id: str(c?.id, 64),
            title: str(c?.title, 120) || `第 ${idx + 1} 章`,
            content: str(c?.source_text || c?.content, 40000),
            summary: str(c?.summary, 1000),
          }))
          .filter(c => c.content)
      : []
    const locks = normalizeLocks(body.locks)
    const card = resolveCard(locks.directorCardId)
    const aspectRatio = pick(body.aspect_ratio, VALID_ASPECTS, '16:9')
    const visualForm = pick(body.visual_form, VALID_FORMS,
      locks.visualBase === '2D手绘动画' ? '二维动态漫' : locks.visualBase === '真人实拍质感' ? '实拍写实' : locks.visualBase === '水墨二维' ? '水墨笔触' : '风格化三维')
    const promptLanguage = pick(body.prompt_language, VALID_LANGS, 'zh-CN')
    const now = Date.now()
    const projectId = randomUUID()

    let title = str(body.title, 120)
    let ideaText = str(body.idea_text, 8000)
    let importedNovel = null
    let importedChars = []
    let importedChapters = []

    if (sourceType === 'novel' && sourceNovelId) {
      importedNovel = db.prepare('SELECT * FROM novels WHERE id = ?').get(sourceNovelId)
      if (!importedNovel) throw httpError(404, '关联的小说不存在')
      if (!title) title = `${importedNovel.title} · 漫剧改编`
      if (!ideaText) ideaText = [importedNovel.premise, importedNovel.world_summary].filter(Boolean).join('\n')
      importedChars = db.prepare('SELECT * FROM novel_characters WHERE novel_id = ? ORDER BY sort_order ASC').all(sourceNovelId)
      const requestedIds = Array.isArray(body.chapter_ids) ? body.chapter_ids.map(x => str(x, 64)).filter(Boolean) : []
      if (requestedIds.length) {
        const allChs = db.prepare('SELECT * FROM novel_chapters WHERE novel_id = ? ORDER BY idx ASC').all(sourceNovelId)
        importedChapters = allChs.filter(c => requestedIds.includes(c.id))
      } else {
        importedChapters = db.prepare('SELECT * FROM novel_chapters WHERE novel_id = ? ORDER BY idx ASC LIMIT 1').all(sourceNovelId)
      }
    } else if (sourceType === 'novel' && directChapters.length) {
      importedChapters = directChapters
      if (!ideaText) ideaText = directChapters[0].content.slice(0, 400)
    }

    if (!title) throw badRequest('请填写剧本项目名称')

    const baseStyle = {
      era: card.eraHint,
      artDirection: card.artDirection,
      lighting: card.lighting,
      palette: card.palette,
      cameraRules: card.cameraRules,
      fixedRules: card.fixedRules,
    }
    baseStyle.lookdevPrompt = buildDefaultLookdevPrompt({
      aspectRatio,
      visualBase: locks.visualBase,
      card,
      styleBible: baseStyle,
      lang: promptLanguage,
    })
    const styleBible = normalizeStyleBible({ ...baseStyle, ...(jsonParse(body.style_bible, {}) || {}) })

    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO drama_projects (id, title, source_type, source_novel_id, idea_text, aspect_ratio, visual_form, prompt_language, style_bible_json, locks_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(projectId, title, sourceType, sourceNovelId || localBookId, ideaText, aspectRatio, visualForm, promptLanguage, JSON.stringify(styleBible), JSON.stringify(locks), now, now)

      const insertAsset = db.prepare(`
        INSERT INTO drama_assets (id, project_id, kind, code, name, appearance, outfit_or_layout, lock_phrase, voice_desc, image_prompt, image_url, extra_json, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      importedChars.forEach((c, idx) => {
        const appearance = [c.appearance, c.current_state, c.personality].filter(Boolean).join('；')
        const extra = normalizeAssetExtra({ assetNo: `图${idx + 1}` })
        insertAsset.run(
          randomUUID(), projectId, 'character', makeCode('character', c.name, idx),
          str(c.name, 80), str(appearance, 2000), '', '', str(c.catchphrase, 500), '', '', JSON.stringify(extra), idx, now, now,
        )
      })

      const insertEp = db.prepare(`
        INSERT INTO drama_episodes (id, project_id, ep_no, title, source_chapter_id, source_text, script_md, summary, target_seconds, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      if (importedChapters.length) {
        const targetSec = normalizeTargetSeconds(body.target_seconds)
        importedChapters.forEach((ch, idx) => {
          insertEp.run(
            randomUUID(), projectId, idx + 1, str(ch.title, 120) || `第${idx + 1}集`,
            ch.id, str(ch.content || ch.outline || ch.summary || ideaText, 30000), '', str(ch.summary || ch.hook, 1000),
            targetSec, now, now,
          )
        })
      } else {
        insertEp.run(
          randomUUID(), projectId, 1, str(body.ep_title, 120) || '第 1 集',
          '', str(body.source_text || ideaText, 30000), '', '',
          normalizeTargetSeconds(body.target_seconds), now, now,
        )
      }
    })
    tx()

    const episodes = db.prepare('SELECT * FROM drama_episodes WHERE project_id = ? ORDER BY ep_no ASC').all(projectId).map(hydrateEpisodeRow)
    return {
      project: getProject(projectId),
      episodes,
      assets: listAssets(projectId),
      shots: episodes[0] ? listShots(episodes[0].id) : [],
    }
  })

  app.get('/api/drama/projects/:id', req => {
    const project = requireProject(req.params.id)
    // 每集附带镜头数与已出首帧数，供左栏展示分集进度
    const shotStats = new Map(db.prepare(`
      SELECT episode_id, COUNT(*) AS shot_count, SUM(CASE WHEN image_url <> '' THEN 1 ELSE 0 END) AS frame_count
      FROM drama_shots WHERE project_id = ? GROUP BY episode_id
    `).all(project.id).map(r => [r.episode_id, r]))
    const episodes = db.prepare('SELECT * FROM drama_episodes WHERE project_id = ? ORDER BY ep_no ASC').all(project.id)
      .map(hydrateEpisodeRow)
      .map(ep => ({ ...ep, shot_count: shotStats.get(ep.id)?.shot_count || 0, frame_count: shotStats.get(ep.id)?.frame_count || 0 }))
    const assets = listAssets(project.id)
    const requestedEpId = str(req.query?.episodeId, 64)
    const activeEp = episodes.find(e => e.id === requestedEpId) || episodes[0] || null
    const shots = activeEp ? listShots(activeEp.id) : []
    return { project, episodes, assets, shots, activeEpisodeId: activeEp?.id || '' }
  })

  app.put('/api/drama/projects/:id', req => {
    const cur = requireProject(req.params.id)
    const b = req.body || {}
    const now = Date.now()
    const styleBible = b.style_bible !== undefined ? normalizeStyleBible(b.style_bible) : cur.style_bible
    const locks = b.locks !== undefined ? normalizeLocks(b.locks) : cur.locks
    const seriesPlan = b.series_plan !== undefined ? normalizeSeriesPlan(b.series_plan) : cur.series_plan
    db.prepare(`
      UPDATE drama_projects SET title=?, idea_text=?, aspect_ratio=?, visual_form=?, prompt_language=?, style_bible_json=?, locks_json=?, series_plan_json=?, updated_at=?
      WHERE id=?
    `).run(
      b.title !== undefined ? str(b.title, 120) || cur.title : cur.title,
      b.idea_text !== undefined ? str(b.idea_text, 8000) : cur.idea_text,
      b.aspect_ratio !== undefined ? pick(b.aspect_ratio, VALID_ASPECTS, cur.aspect_ratio) : cur.aspect_ratio,
      b.visual_form !== undefined ? pick(b.visual_form, VALID_FORMS, cur.visual_form) : cur.visual_form,
      b.prompt_language !== undefined ? pick(b.prompt_language, VALID_LANGS, cur.prompt_language) : cur.prompt_language,
      JSON.stringify(styleBible),
      JSON.stringify(locks),
      JSON.stringify(seriesPlan),
      now,
      cur.id,
    )
    return getProject(cur.id)
  })

  app.delete('/api/drama/projects/:id', req => {
    db.prepare('DELETE FROM drama_projects WHERE id = ?').run(req.params.id)
    return { ok: true }
  })

  // ---------- 2. 分集 CRUD ----------
  app.post('/api/drama/projects/:id/episodes', req => {
    const project = requireProject(req.params.id)
    const b = req.body || {}
    const maxEp = db.prepare('SELECT COALESCE(MAX(ep_no), 0) AS m FROM drama_episodes WHERE project_id = ?').get(project.id).m
    const epNo = int(b.ep_no, maxEp + 1)
    let sourceText = str(b.source_text, 30000)
    let title = str(b.title, 120) || `第 ${epNo} 集`
    const chapterId = str(b.source_chapter_id, 64)
    if (chapterId && !sourceText) {
      const ch = db.prepare('SELECT * FROM novel_chapters WHERE id = ?').get(chapterId)
      if (ch) {
        sourceText = str(ch.content || ch.outline || ch.summary, 30000)
        if (!b.title && ch.title) title = str(ch.title, 120)
      }
    }
    const id = randomUUID(), now = Date.now()
    db.prepare(`
      INSERT INTO drama_episodes (id, project_id, ep_no, title, source_chapter_id, source_text, script_md, summary, target_seconds, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, project.id, epNo, title, chapterId, sourceText, str(b.script_md, 60000), str(b.summary, 2000), normalizeTargetSeconds(b.target_seconds), now, now)
    db.prepare('UPDATE drama_projects SET updated_at = ? WHERE id = ?').run(now, project.id)
    return getEpisode(project.id, id)
  })

  app.put('/api/drama/projects/:id/episodes/:epId', req => {
    const project = requireProject(req.params.id)
    const cur = requireEpisode(project.id, req.params.epId)
    const b = req.body || {}
    const now = Date.now()
    db.prepare(`
      UPDATE drama_episodes SET title=?, source_text=?, script_md=?, summary=?, target_seconds=?, world_anchor_json=?, feed_md=?, previs_md=?, continuity_md=?, sheet_json=?, updated_at=?
      WHERE id=? AND project_id=?
    `).run(
      b.title !== undefined ? str(b.title, 120) || cur.title : cur.title,
      b.source_text !== undefined ? str(b.source_text, 30000) : cur.source_text,
      b.script_md !== undefined ? str(b.script_md, 60000) : cur.script_md,
      b.summary !== undefined ? str(b.summary, 2000) : cur.summary,
      normalizeTargetSeconds(b.target_seconds !== undefined ? b.target_seconds : cur.target_seconds),
      b.world_anchor !== undefined ? JSON.stringify(b.world_anchor || {}) : cur.world_anchor_json,
      b.feed_md !== undefined ? str(b.feed_md, 60000) : cur.feed_md,
      b.previs_md !== undefined ? str(b.previs_md, 40000) : cur.previs_md,
      b.continuity_md !== undefined ? str(b.continuity_md, 20000) : cur.continuity_md,
      b.sheets !== undefined ? JSON.stringify(normalizeSheets(b.sheets)) : cur.sheet_json,
      now, cur.id, project.id,
    )
    db.prepare('UPDATE drama_projects SET updated_at = ? WHERE id = ?').run(now, project.id)
    return getEpisode(project.id, cur.id)
  })

  app.delete('/api/drama/projects/:id/episodes/:epId', req => {
    const project = requireProject(req.params.id)
    const count = db.prepare('SELECT COUNT(*) AS c FROM drama_episodes WHERE project_id = ?').get(project.id).c
    if (count <= 1) throw badRequest('至少保留一集')
    db.prepare('DELETE FROM drama_episodes WHERE id = ? AND project_id = ?').run(req.params.epId, project.id)
    return { ok: true }
  })

  // ---------- 3. 资产 CRUD ----------
  app.post('/api/drama/projects/:id/assets', req => {
    const project = requireProject(req.params.id)
    const b = req.body || {}
    const kind = pick(b.kind, VALID_KINDS, 'character')
    const name = str(b.name, 80)
    if (!name) throw badRequest('请填写资产名称')
    const count = db.prepare('SELECT COUNT(*) AS c FROM drama_assets WHERE project_id = ?').get(project.id).c
    const id = randomUUID(), now = Date.now()
    const code = str(b.code, 48) || makeCode(kind, name, count)
    const extra = normalizeAssetExtra({ ...(b.extra || {}), assetNo: b.extra?.assetNo || `图${count + 1}` })
    db.prepare(`
      INSERT INTO drama_assets (id, project_id, kind, code, name, appearance, outfit_or_layout, lock_phrase, voice_desc, image_prompt, image_url, extra_json, sort_order, first_episode_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, project.id, kind, code, name,
      str(b.appearance, 2000), str(b.outfit_or_layout, 2000), str(b.lock_phrase, 400),
      str(b.voice_desc, 500), str(b.image_prompt, 8000), str(b.image_url, 500),
      JSON.stringify(extra), int(b.sort_order, count), str(b.episode_id, 64), now, now,
    )
    return hydrateAssetRow(db.prepare('SELECT * FROM drama_assets WHERE id = ?').get(id), count)
  })

  app.put('/api/drama/projects/:id/assets/:assetId', req => {
    const project = requireProject(req.params.id)
    const cur = db.prepare('SELECT * FROM drama_assets WHERE id = ? AND project_id = ?').get(req.params.assetId, project.id)
    if (!cur) throw httpError(404, '资产条目不存在')
    const b = req.body || {}
    const now = Date.now()
    const curExtra = normalizeAssetExtra(cur.extra_json)
    const nextExtra = b.extra !== undefined ? normalizeAssetExtra({ ...curExtra, ...b.extra }) : curExtra
    db.prepare(`
      UPDATE drama_assets SET kind=?, code=?, name=?, appearance=?, outfit_or_layout=?, lock_phrase=?, voice_desc=?, image_prompt=?, image_url=?, extra_json=?, sort_order=?, updated_at=?
      WHERE id=? AND project_id=?
    `).run(
      b.kind !== undefined ? pick(b.kind, VALID_KINDS, cur.kind) : cur.kind,
      b.code !== undefined ? str(b.code, 48) || cur.code : cur.code,
      b.name !== undefined ? str(b.name, 80) || cur.name : cur.name,
      b.appearance !== undefined ? str(b.appearance, 2000) : cur.appearance,
      b.outfit_or_layout !== undefined ? str(b.outfit_or_layout, 2000) : cur.outfit_or_layout,
      b.lock_phrase !== undefined ? str(b.lock_phrase, 400) : cur.lock_phrase,
      b.voice_desc !== undefined ? str(b.voice_desc, 500) : cur.voice_desc,
      b.image_prompt !== undefined ? str(b.image_prompt, 8000) : cur.image_prompt,
      b.image_url !== undefined ? str(b.image_url, 500) : cur.image_url,
      JSON.stringify(nextExtra),
      b.sort_order !== undefined ? int(b.sort_order, cur.sort_order) : cur.sort_order,
      now, cur.id, project.id,
    )
    return hydrateAssetRow(db.prepare('SELECT * FROM drama_assets WHERE id = ?').get(cur.id))
  })

  app.delete('/api/drama/projects/:id/assets/:assetId', req => {
    db.prepare('DELETE FROM drama_assets WHERE id = ? AND project_id = ?').run(req.params.assetId, req.params.id)
    return { ok: true }
  })

  // ---------- 4. 分镜 CRUD ----------
  app.post('/api/drama/projects/:id/episodes/:epId/shots', req => {
    const project = requireProject(req.params.id)
    const ep = requireEpisode(project.id, req.params.epId)
    const b = req.body || {}
    const count = db.prepare('SELECT COUNT(*) AS c FROM drama_shots WHERE episode_id = ?').get(ep.id).c
    const id = randomUUID(), now = Date.now()
    const assetIds = Array.isArray(b.asset_ids) ? b.asset_ids.map(x => str(x, 64)).filter(Boolean) : []
    db.prepare(`
      INSERT INTO drama_shots (id, project_id, episode_id, sort_order, shot_code, title, scene_ref, duration_sec, shot_size, camera_move, start_state, action_desc, end_state, audio_desc, screen_text, asset_ids_json, first_frame_prompt, video_prompt, image_url, video_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, project.id, ep.id, int(b.sort_order, count),
      str(b.shot_code, 40) || shotTag(ep.ep_no, count),
      str(b.title, 120) || `镜头 ${count + 1}`,
      str(b.scene_ref, 60), Math.max(1, Math.min(60, int(b.duration_sec, 5))),
      str(b.shot_size, 120), str(b.camera_move, 160) || '固定',
      str(b.start_state, 1000), str(b.action_desc, 1500), str(b.end_state, 1000),
      str(b.audio_desc, 800), str(b.screen_text, 400),
      JSON.stringify(assetIds),
      str(b.first_frame_prompt, 8000), str(b.video_prompt, 8000),
      str(b.image_url, 500), str(b.video_id, 64), now, now,
    )
    return hydrateShotRow(db.prepare('SELECT * FROM drama_shots WHERE id = ?').get(id))
  })

  app.put('/api/drama/projects/:id/episodes/:epId/shots/:shotId', req => {
    const project = requireProject(req.params.id)
    const ep = requireEpisode(project.id, req.params.epId)
    const cur = db.prepare('SELECT * FROM drama_shots WHERE id = ? AND episode_id = ?').get(req.params.shotId, ep.id)
    if (!cur) throw httpError(404, '分镜不存在')
    const b = req.body || {}
    const now = Date.now()
    const assetIds = Array.isArray(b.asset_ids) ? b.asset_ids.map(x => str(x, 64)).filter(Boolean) : jsonParse(cur.asset_ids_json, [])
    db.prepare(`
      UPDATE drama_shots SET sort_order=?, shot_code=?, title=?, scene_ref=?, duration_sec=?, shot_size=?, camera_move=?, start_state=?, action_desc=?, end_state=?, audio_desc=?, screen_text=?, asset_ids_json=?, first_frame_prompt=?, video_prompt=?, image_url=?, video_id=?, updated_at=?
      WHERE id=? AND episode_id=?
    `).run(
      b.sort_order !== undefined ? int(b.sort_order, cur.sort_order) : cur.sort_order,
      b.shot_code !== undefined ? str(b.shot_code, 40) || cur.shot_code : cur.shot_code,
      b.title !== undefined ? str(b.title, 120) || cur.title : cur.title,
      b.scene_ref !== undefined ? str(b.scene_ref, 60) : cur.scene_ref,
      b.duration_sec !== undefined ? Math.max(1, Math.min(60, int(b.duration_sec, cur.duration_sec))) : cur.duration_sec,
      b.shot_size !== undefined ? str(b.shot_size, 120) : cur.shot_size,
      b.camera_move !== undefined ? str(b.camera_move, 160) : cur.camera_move,
      b.start_state !== undefined ? str(b.start_state, 1000) : cur.start_state,
      b.action_desc !== undefined ? str(b.action_desc, 1500) : cur.action_desc,
      b.end_state !== undefined ? str(b.end_state, 1000) : cur.end_state,
      b.audio_desc !== undefined ? str(b.audio_desc, 800) : cur.audio_desc,
      b.screen_text !== undefined ? str(b.screen_text, 400) : cur.screen_text,
      JSON.stringify(assetIds),
      b.first_frame_prompt !== undefined ? str(b.first_frame_prompt, 8000) : cur.first_frame_prompt,
      b.video_prompt !== undefined ? str(b.video_prompt, 8000) : cur.video_prompt,
      b.image_url !== undefined ? str(b.image_url, 500) : cur.image_url,
      b.video_id !== undefined ? str(b.video_id, 64) : cur.video_id,
      now, cur.id, ep.id,
    )
    return hydrateShotRow(db.prepare('SELECT * FROM drama_shots WHERE id = ?').get(cur.id))
  })

  app.delete('/api/drama/projects/:id/episodes/:epId/shots/:shotId', req => {
    db.prepare('DELETE FROM drama_shots WHERE id = ? AND episode_id = ?').run(req.params.shotId, req.params.epId)
    return { ok: true }
  })

  // ---------- 4b. 全剧分集规划 ----------
  app.post('/api/drama/projects/:id/ai/series-plan', async req => {
    const config = cleanConfig(req.body?.config)
    const project = requireProject(req.params.id)
    const instruction = str(req.body?.instruction, 1000)
    const episodes = db.prepare('SELECT ep_no, title, summary, source_text FROM drama_episodes WHERE project_id = ? ORDER BY ep_no ASC').all(project.id)
    const total = Math.max(1, Math.min(200, int(req.body?.total_episodes, Math.max(episodes.length, 1))))
    const lk = project.locks || DEFAULT_LOCKS

    const material = []
    if (project.idea_text) material.push(`故事灵感/梗概：\n${project.idea_text.slice(0, 6000)}`)
    if (project.source_novel_id) {
      const chs = db.prepare('SELECT idx, title, summary, outline, content FROM novel_chapters WHERE novel_id = ? ORDER BY idx ASC LIMIT 200').all(project.source_novel_id)
      if (chs.length) {
        const per = Math.max(60, Math.floor(9000 / chs.length))
        material.push(`原著章节（共 ${chs.length} 章）：\n${chs.map(c => `第${c.idx}章 ${c.title}：${String(c.summary || c.outline || c.content || '').replace(/\s+/g, ' ').slice(0, per)}`).join('\n')}`)
      }
    }
    const written = episodes.filter(e => e.summary || e.source_text)
    if (written.length) {
      material.push(`已有分集：\n${written.slice(0, 60).map(e => `第${e.ep_no}集 ${e.title}：${String(e.summary || e.source_text).replace(/\s+/g, ' ').slice(0, 160)}`).join('\n')}`)
    }
    if (!material.length) throw badRequest('先写下故事灵感，或给分集填入原著素材，再做全剧规划')

    const data = await callJsonLlm(fetchImpl, config, [
      {
        role: 'system',
        content: `你是漫剧老李体系的短剧总编剧（sd-script-engine · 全剧开发圣经与分集规划），负责把素材规划成 ${total} 集的竖屏/横屏短剧。
要求：
1. 先定一句话梗概（谁、想要什么、被什么挡住、最大的反差）与主线阶段（开局困境→第一次反击→升级对抗→至暗时刻→终局爆发，标出大致集数区间）。
2. 每集写：标题、本集目标（这一集主角要拿下/失去什么，谁当场吃瘪）、开场钩子（开场 3 秒内的冲突画面）、集尾断章（停在悬念最高点的一个画面）。
3. 每 8~10 集安排一个大爆点；前 3 集必须快速立住人设与核心冲突；相邻两集的断章与开场要能接上。
4. 素材里已有的分集按其内容规划，不要改掉已有的剧情走向。
5. 只返回 JSON：
{
  "logline": "一句话梗概",
  "arcs": "主线与阶段（分行写，标集数区间）",
  "payoff": "终局爆点与收束",
  "episodes": [{ "ep_no": 1, "title": "", "goal": "", "hook": "", "cliffhanger": "" }]
}`,
      },
      {
        role: 'user',
        content: [
          `项目：${project.title}（${lk.visualBase} / ${project.aspect_ratio}）｜共 ${total} 集`,
          instruction ? `规划要求：${instruction}` : '',
          ...material,
        ].filter(Boolean).join('\n\n'),
      },
    ], { temperature: 0.6 })

    const plan = normalizeSeriesPlan(data)
    plan.episodes = plan.episodes.filter(e => e.ep_no <= total)
    if (!plan.episodes.length) throw httpError(502, '模型没有给出分集规划')
    db.prepare('UPDATE drama_projects SET series_plan_json=?, updated_at=? WHERE id=?').run(JSON.stringify(plan), Date.now(), project.id)
    return getProject(project.id)
  })

  // 按规划补齐分集：缺的集新建；已有分集只在还是默认标题、没写摘要时填入规划
  app.post('/api/drama/projects/:id/series-plan/apply', req => {
    const project = requireProject(req.params.id)
    const plan = project.series_plan
    if (!plan.episodes.length) throw badRequest('还没有分集规划')
    const existing = new Map(db.prepare('SELECT * FROM drama_episodes WHERE project_id = ?').all(project.id).map(e => [e.ep_no, e]))
    const summaryOf = e => [e.goal, e.cliffhanger ? `集尾：${e.cliffhanger}` : ''].filter(Boolean).join(' ').slice(0, 2000)
    let created = 0, updated = 0
    const now = Date.now()
    const tx = db.transaction(() => {
      for (const e of plan.episodes) {
        const cur = existing.get(e.ep_no)
        if (!cur) {
          db.prepare(`
            INSERT INTO drama_episodes (id, project_id, ep_no, title, source_chapter_id, source_text, script_md, summary, target_seconds, created_at, updated_at)
            VALUES (?, ?, ?, ?, '', '', '', ?, 0, ?, ?)
          `).run(randomUUID(), project.id, e.ep_no, e.title || `第 ${e.ep_no} 集`, summaryOf(e), now, now)
          created++
          continue
        }
        const defaultTitle = !cur.title || /^第\s*\d+\s*集$/.test(cur.title)
        const title = defaultTitle && e.title ? e.title : cur.title
        const summary = cur.summary || summaryOf(e)
        if (title !== cur.title || summary !== cur.summary) {
          db.prepare('UPDATE drama_episodes SET title=?, summary=?, updated_at=? WHERE id=?').run(title, summary, now, cur.id)
          updated++
        }
      }
      db.prepare('UPDATE drama_projects SET updated_at=? WHERE id=?').run(now, project.id)
    })
    tx()
    return { created, updated }
  })

  // ---------- 5. AI 流程生成：步骤1 剧本（含世界锚卡与因果溃败方） ----------
  app.post('/api/drama/projects/:id/episodes/:epId/ai/script', async req => {
    const config = cleanConfig(req.body?.config)
    const project = requireProject(req.params.id)
    const ep = requireEpisode(project.id, req.params.epId)
    const sourceText = str(req.body?.source_text, 30000) || ep.source_text || project.idea_text
    const instruction = str(req.body?.instruction, 1000)
    if (!sourceText) throw badRequest('请先输入小说原文章节或故事灵感')

    const epCode = epTag(ep.ep_no)
    const lk = project.locks || DEFAULT_LOCKS
    const vm = findVideoModel(lk.videoModel)
    const chars = listAssets(project.id).filter(a => a.kind === 'character')
    const charHint = chars.length ? `已有角色档案：\n${chars.map(c => `- ${c.name}：${c.appearance || '待补充'}`).join('\n')}` : ''
    const planHint = seriesPlanContext(project.series_plan, ep.ep_no)

    const targetSec = Number(ep.target_seconds) > 0 ? Number(ep.target_seconds) : 0
    const durationRule = targetSec
      ? `目标时长约 ${targetSec} 秒（适配 ${vm.name}，单段上限 ${vm.maxSec} 秒）。`
      : `不预设强制总时长，顺应原著冲突与戏剧节奏自然展开，完整保留关键事件、反转与情感递进，不要为凑时长强行删戏或水字数（适配 ${vm.name}，单段上限 ${vm.maxSec} 秒）。`

    const data = await callJsonLlm(fetchImpl, config, [
      {
        role: 'system',
        content: `你是漫剧老李体系的资深短剧编剧导演，负责将小说原文或灵感改编成可拍摄的标准分场剧本。
硬性要求：
1. 必须输出「世界锚卡」（明确年代、地域、必现器物、禁用元素防穿帮）与「每场明确溃败方」的因果链，防止剧情因果断裂。
2. script_md 使用标准分场剧本格式：
   - 一级标题：# ${epCode} 集名
   - 人物行：人物：角色A、角色B……
   - 场次标题：## ${epCode}-SC001 内|外 · 地点 · 时间
   - 对白写成「角色名（具体神态/语气・动作提示）：台词」，避免大段无法拍摄的心理独白；${durationRule}
   - 动作与画面行以「△ 」开头，只写镜头拍得到的具体动作，不写否定式伪动作（如“没有说话”）
   - 人物行之后写一行「【情绪流变】：情绪A ➔ 情绪B ➔ … ➔ 断章」，开场 3 秒内就要有冲突
   - 剧本最后一行写「【本集断章卡点】：具体悬念画面（黑屏：下滑解锁第${ep.ep_no + 1}集）」
3. 只返回一个 JSON 对象：
{
  "title": "本集标题",
  "summary": "100字以内剧情摘要与集尾钩子",
  "world_anchor": {
    "era": "具体年代与校园/社会环境锚点",
    "must_elements": "必现核心物件",
    "forbidden_elements": "禁用防穿帮元素",
    "causality": "本集核心冲突与明确溃败方"
  },
  "script_md": "完整标准 Markdown 分场剧本"
}`,
      },
      {
        role: 'user',
        content: [
          `项目：${project.title}（${lk.visualBase} / ${project.aspect_ratio} / ${vm.name}）`,
          planHint,
          charHint,
          instruction ? `编剧要求：${instruction}` : '',
          `原始素材（${project.source_type === 'novel' ? '小说改编' : '灵感创作'}）：\n${sourceText.slice(0, 12000)}`,
        ].filter(Boolean).join('\n\n'),
      },
    ], { temperature: 0.7 })

    const title = str(data.title, 120) || ep.title
    const summary = str(data.summary, 2000)
    const scriptMd = str(data.script_md, 60000)
    const worldAnchor = data.world_anchor && typeof data.world_anchor === 'object' ? data.world_anchor : {}
    if (!scriptMd) throw httpError(502, '模型未生成有效剧本文本')
    const now = Date.now()
    db.prepare('UPDATE drama_episodes SET title=?, source_text=?, script_md=?, summary=?, world_anchor_json=?, updated_at=? WHERE id=?')
      .run(title, sourceText, scriptMd, summary, JSON.stringify(worldAnchor), now, ep.id)
    db.prepare('UPDATE drama_projects SET updated_at=? WHERE id=?').run(now, project.id)
    return getEpisode(project.id, ep.id)
  })

  // ---------- 6. AI 流程生成：步骤2 定整体风格（Lookdev + 导演画风卡） ----------
  app.post('/api/drama/projects/:id/ai/style', async req => {
    const config = cleanConfig(req.body?.config)
    const project = requireProject(req.params.id)
    const locks = req.body?.locks ? normalizeLocks(req.body.locks) : project.locks
    const card = resolveCard(locks.directorCardId)
    const visualForm = pick(req.body?.visual_form, VALID_FORMS, project.visual_form)
    const aspectRatio = pick(req.body?.aspect_ratio, VALID_ASPECTS, project.aspect_ratio)
    const promptLanguage = pick(req.body?.prompt_language, VALID_LANGS, project.prompt_language)
    const instruction = str(req.body?.instruction, 1000)
    const ep = db.prepare('SELECT * FROM drama_episodes WHERE project_id = ? ORDER BY ep_no ASC LIMIT 1').get(project.id)
    const context = ep?.script_md || ep?.source_text || project.idea_text || project.title
    const langDesc = promptLanguage === 'en' ? 'English' : '简体中文'

    const data = await callJsonLlm(fetchImpl, config, [
      {
        role: 'system',
        content: `你是漫剧老李体系的视觉风格总监（Lookdev）。请结合已锁定的影像基底「${locks.visualBase}」与导演卡「${card.name}（美学短语：${card.phrase}）」，为本剧定出跨镜头不漂移的视觉定调与 Lookdev 测试图提示词。
要求：
1. lookdevPrompt 用 ${langDesc} 编写，包含画幅 ${aspectRatio}、${locks.visualBase} 渲染材质与核心主场景典型光照，结尾明确无文字、无水印（绝不出现导演/影片人名）。
2. 只返回一个 JSON 对象：
{
  "era": "时代背景与器物边界",
  "artDirection": "整体画风与模型质感",
  "lighting": "主光方向、光比区间与暗部补色",
  "palette": "主色调、辅色与饱和度",
  "cameraRules": "景别焦段区间与3D防平视规则",
  "fixedRules": "跨镜不可漂移的固定项",
  "variableRules": "随场次情绪微调项",
  "lookdevPrompt": "可直接生成的Lookdev测试图提示词"
}`,
      },
      {
        role: 'user',
        content: [
          `项目：${project.title}`,
          `制作形态：${visualForm}，画幅：${aspectRatio}，基底：${locks.visualBase}，参考美学：${card.phrase}`,
          instruction ? `补充风格要求：${instruction}` : '',
          `剧本内容参考：\n${String(context).slice(0, 6000)}`,
        ].filter(Boolean).join('\n\n'),
      },
    ], { temperature: 0.6 })

    const prev = project.style_bible || defaultStyleBible()
    const rawStyle = data?.style_bible && typeof data.style_bible === 'object' ? data.style_bible : (data || {})
    const parsedAi = normalizeStyleBible(rawStyle)
    const merged = { ...prev }
    for (const [k, v] of Object.entries(parsedAi)) {
      if (v) merged[k] = v
    }
    if (!merged.lookdevPrompt) {
      merged.lookdevPrompt = buildDefaultLookdevPrompt({
        aspectRatio,
        visualBase: locks.visualBase,
        card,
        styleBible: merged,
        lang: promptLanguage,
      })
    }
    const nextStyle = normalizeStyleBible(merged)
    const now = Date.now()
    db.prepare('UPDATE drama_projects SET visual_form=?, aspect_ratio=?, prompt_language=?, style_bible_json=?, locks_json=?, updated_at=? WHERE id=?')
      .run(visualForm, aspectRatio, promptLanguage, JSON.stringify(nextStyle), JSON.stringify(locks), now, project.id)
    return getProject(project.id)
  })

  // ---------- 7. AI 流程生成：步骤3 拆解四格无脸角色板 / C++(C+)场景 / 道具资产 ----------
  app.post('/api/drama/projects/:id/episodes/:epId/ai/assets', async req => {
    const config = cleanConfig(req.body?.config)
    const project = requireProject(req.params.id)
    const ep = requireEpisode(project.id, req.params.epId)
    const scriptMd = str(req.body?.script_md, 60000) || ep.script_md
    if (!scriptMd) throw badRequest('请先完成剧本编写，再拆解角色和场景资产')

    const existing = listAssets(project.id)
    const isIncremental = existing.some(a => Boolean(a.image_prompt)) && !req.body?.rebuild
    const sb = project.style_bible || defaultStyleBible()
    const lk = project.locks || DEFAULT_LOCKS
    const card = resolveCard(lk.directorCardId)
    const langDesc = project.prompt_language === 'en' ? 'English' : '简体中文'

    const styleTextureBlock = {
      '真人实拍质感': '真人电影级写实摄影质感：哑光自然皮肤肌理，鼻尖与两颊见细小自然毛孔，无磨皮塑料感与油光反光；按角色真实年龄与生活史体现肤色、细软绒毛/胡茬或自然皱纹与岁月痕迹；服装体现真实织物纹路与日常穿着磨损；明亮均匀前侧柔和棚拍平光（全身清晰不虚化）。绝对禁止在角色/道具设定图提示词里写入「浅景深」「硬切」「抽帧」「夜雨暖橙双色剧照打光」等分镜剪辑或剧场氛围词。',
      '3D CG动画': '3D国漫CG次世代电影级角色建模：UE5 PBR半写实渲染，皮肤柔和次表面散射（SSS）透亮无塑料感，单根发丝自然分明，眼神光清晰，布料物理模拟自然褶皱；明亮均匀前侧柔和棚拍布光（全身清晰不虚化）。',
      '2D手绘动画': '2D高品质手绘动画/赛璐璐插画质感：干净流畅线条或厚涂色块层次，二分/三色风格化明暗清晰，发丝分组与服饰纹样工整明确，均匀明亮棚拍平光。',
      '水墨二维': '传统宣纸水墨二维动画质感：焦墨实边轮廓配淡墨写意渲染与适度留白层次，材质轮廓清晰不洇散，均匀柔光。',
    }[lk.visualBase] || '明亮均匀前侧柔和棚拍布光，全清晰无虚化。'

    const charRule = lk.charLayout === '3:2八格拼版'
      ? `【角色板式：3:2 八格拼版】3:2横屏，纯浅灰无缝背景，左三正/侧/背无脸全身（端正站立 no pose、头顶至鞋完整入画）+右五面部与局部特写，50mm平视无畸变，含唯一面部记忆点、对应风格皮肤服装质感、图底横向声纹波形+≤8词英文音色速览标签，文末附完整 negative prompt（含 headless, cropped shoes, holding prop, text labels, watermark）。`
      : `【角色板式：16:9 四格纯图板（必须完整展开，每角色约 450~850 字，禁止电报式缩写）】
每位角色的 image_prompt 必须按以下 5 段结构逐项展开写作：
  ① 版式与站位硬锁：「16:9 横屏整板，全图共 4 格，横向并排：①面部特写（全图唯一清晰脸，头部占该格高度 75%）②无脸正面全身 ③无脸 90°侧面全身 ④无脸背面全身——仅此 4 格，不重复任何视角、不出现第 5 格。」紧接写明精确年龄段、身高体重与头身比、端正站立展示（no pose，手垂身侧不持任何道具）、②③④头部与鞋袜完整入画且面部不刻画任何五官（featureless face）、**纯浅灰无缝背景**（无任何场景背景）、50mm 等效焦距平视无畸变。
  ② 风格与质感段：完整写入「${lk.visualBase}」质感（${styleTextureBlock}）。
  ③ 五官 10 项锁定（仅第①格面部特写）：用自然完整句子逐项写出 ①脸型骨相与颧/颌；②眉形；③眼型与眼神；④鼻梁鼻头；⑤唇形；⑥下颌角；⑦双耳；⑧唯一面部记忆点（排异项）；⑨真实肤色与皮肤/手背细节（毛孔/皱纹/疤痕/冻红等）；⑩收尾年龄性别身份锁定。
  ④ 服装与配饰：完整描写形制、颜色、面料质感、磨损细节、内搭、下装、具体鞋袜及身上佩戴物（严禁手持或地面放道具）。
  ⑤ 图底横向细节条 + 英文负向词：写明「四格正下方另设一条横向细节条，左侧为一条水平灰色声纹波形图案，右侧渲染清晰英文图底音色速览标签：\`{voiceLabel}\`。除图底该行标签外全图零其他文字、零编号、零视角名。」文末另起一行写全套英文 \`negative prompt: fifth panel, extra panel, five-panel layout, different face, second recognizable face, mosaic, pixelated, headless, cropped shoes, cropped feet, holding prop, shallow depth of field, text labels, Chinese characters, watermark\`（再追加该角色专属反漂移排异词）。绝对禁止出现「主图」「马赛克」「headless」在正向正文里。`

    const sceneRule = lk.sceneScheme === '双图方案C+'
      ? '【场景方案：双图方案 C+（16:9 五宫格，约 350~600 字）】image_prompt 必须只写给生图模型看的纯画面语言：以「16:9 横屏，全图共 5 格，左 2/3 无剖面高角全景 + 右 1/3 纵向正面/背面/左侧/右侧四向无人空镜，纯无人空镜」开头，用自然段落写清时代与空间陈设细节、五格各自视角构图、统一画风与有源光影、格内极小编号 1~5；文末以「禁止：」写明负向要素（严禁任何人物、彩棋人偶、3D正交等轴测沙盘模型、纯白无缝背景、矮墙剖面、拆顶、水印、Logo）。严禁在 image_prompt 正文写入「双图方案」「C+」「场景定位」「五宫格内容分配」「参考场景锁定模式」「中文固定锚点」「降级条款」等工程设定词。'
      : '【场景方案：二合一方案 C++（约 300~550 字，禁止缩写）】image_prompt 必须只写给生图模型看的纯画面语言：以「16:9 横屏单幅 45° 正交等轴测实景空间图，纯白无缝背景，完整保留四面通顶高墙与头顶天花板材质（若为室外露天场景则按自然地形边界与天光呈现，不硬造房屋墙顶），无矮墙剖面，内部用纯色无五官圆头人偶标出人物初始位置」开头；随后用自然段展开：① 空间布局（各方向墙体/地形边界、门窗家具陈设与材质）；② 人物初始站位（逐人写出位置、朝向与高饱和纯色人偶颜色）；③ 材质与有源光影；文末另起一行以「禁止：」收口负向画面要素。严禁在 image_prompt 正文写入「二合一方案」「C++」「同时承担场景母版与初始站位参考」「坐标锚点」「替换坐标」「负向约束」等工程设定词或括号备注。'

    const existingChars = existing.filter(a => a.kind === 'character')
    const charDedupBlock = existingChars.length
      ? `【全剧角色面部排重禁区（硬性约束）】下方已有角色的脸型骨相、发型与唯一面部记忆点均已被永久占用，新增角色必须与其拉开明显区分，严禁复用意象或部位相同的面部记忆点（例如已有角色占用右眉尾缺口/划痕，新角色严禁再使用任何眉尾缺口/断眉/眉疤，须改用其他完全不同的部位或自然特征，并在 negative prompt 中排除撞车特征）：\n${existingChars.map(c => {
        const desc = [c.lock_phrase, c.appearance].filter(Boolean).join('；').slice(0, 140)
        return `- @${c.extra?.assetNo || ''} ${c.name}：${desc || '待补充'}`
      }).join('\n')}`
      : ''

    const incrementalHint = isIncremental
      ? [
          `【增量模式】本项目已有以下全剧资产（请直接跳过、不要重复重写已有条目！）：\n${existing.map(a => `- @${a.extra?.assetNo || ''} [${a.kind}] ${a.name}`).join('\n')}\n只输出本集【全新出现】的核心角色/新场景/新道具；如均已被已有资产覆盖，可返回空数组 []。`,
          charDedupBlock,
        ].filter(Boolean).join('\n\n')
      : ''

    const data = await callJsonLlm(fetchImpl, config, [
      {
        role: 'system',
        content: `你是漫剧老李资产锁定引擎（sd-asset-engine）。请从剧本提取「核心角色（含四项同类骨相/发型/记忆点/服装轮廓排异）」「关键场景」「关键道具」，并按下方权威模板展开可直接生图的完整自包含提示词（禁止写「同上/同图N」等跨条引用，禁止电报式名词罗列）。
硬性规范：
1. 数量控制：只拆核心有戏角色（最多4名；群众/龙套/路人不单拆）、主要场景（最多3个；同地点合并）和核心关键道具（最多3个；普通摆件不拆）。已开启流式传输，请确保每条提示词完整丰满、严格按下方字数与结构展开！
2. 时代与画风隔离：时代背景「${sb.era || '贴合剧本'}」，影像基底「${lk.visualBase}」（参考导演美学仅取时代与写实材质，角色/道具立绘一律采用纯浅灰无缝背景与均匀棚拍平光，绝不带入「浅景深/硬切快刃/夜雨抽帧」等分镜词；场景图按实际剧情光影编写）。
3. ${charRule}
   每个角色必须提供：ageAnchor（如17~18岁）、bodyAnchor（如173cm·180斤，6.5头身）、identityTriplet（身份外观三件套）、antiDrift（反漂移清单）、voice_desc（2~4句英文 Voice Description，不进图）、voiceLabel（≤8词英文音色速览标签）、lock_phrase（跨镜连戏锁定词）、image_prompt（${langDesc} 编写，完整展开上述5段，约450~850字）。
   【跨角色排异铁律】同批拆出的多个角色之间、以及新角色与已有角色之间，脸型骨相、发型、唯一面部记忆点（具体部位与形态）与服装轮廓必须彼此排异，严禁多名角色撞用同一部位的缺口/断眉/疤痕/痣。
4. ${sceneRule}
5. 每个关键道具（约 180~300 字）：image_prompt 只写纯画面语言，写明「16:9 横屏纯净单体静物图，纯浅灰中性哑光无缝背景，45° 轻微俯拍将唯一物体完整居中展示，禁止拆分四宫格，绝对禁止出现人物、人手或手持展示」，依次描述外观尺寸与材质、棚拍布光质感，文末以「禁止：」写明负向要素（不写入「道具设定图」「【外观与材质】」「【负向约束】」等工程设定词）。
6. 只返回一个 JSON 对象：
{
  "characters": [
    {
      "name": "角色名",
      "ageAnchor": "...",
      "bodyAnchor": "...",
      "identityTriplet": "...",
      "antiDrift": "...",
      "appearance": "...",
      "outfit_or_layout": "...",
      "lock_phrase": "...",
      "voice_desc": "A young ... voice...",
      "voiceLabel": "Young male baritone, calm, clear",
      "wiringControl": "锁定脸型/发型/体态/服装",
      "wiringNotControl": "动作姿态与光影",
      "image_prompt": "..."
    }
  ],
  "scenes": [
    {
      "name": "场景名",
      "appearance": "...",
      "outfit_or_layout": "...",
      "wiringControl": "锁定封闭空间结构与彩棋站位",
      "wiringNotControl": "人物五官与动态运镜",
      "image_prompt": "..."
    }
  ],
  "props": [
    {
      "name": "道具名",
      "appearance": "...",
      "wiringControl": "锁定道具外形与材质",
      "wiringNotControl": "手持姿态",
      "image_prompt": "..."
    }
  ]
}`,
      },
      {
        role: 'user',
        content: [
          `项目：${project.title}（${lk.visualBase} / ${project.aspect_ratio}）`,
          sb.fixedRules ? `固定视觉规则：${sb.fixedRules}` : '',
          incrementalHint || (existing.length ? `已有角色名参考：\n${existing.map(a => `- [${a.kind}] ${a.name}: ${a.appearance}`).join('\n')}` : ''),
          `本集剧本：\n${scriptMd.slice(0, 14000)}`,
        ].filter(Boolean).join('\n\n'),
      },
    ], { temperature: 0.55, timeoutMs: 280000 })

    const now = Date.now()
    const prevByKey = new Map(existing.map(a => [`${a.kind}:${a.name}`, a]))
    const nextRows = []
    const baseNo = isIncremental ? existing.length : 0
    const pushGroup = (list, kind) => {
      if (!Array.isArray(list)) return
      list.forEach((item, idx) => {
        const name = str(item?.name, 80)
        if (!name) return
        const prev = prevByKey.get(`${kind}:${name}`)
        if (isIncremental && prev) return
        const assetNo = `图${baseNo + nextRows.length + 1}`
        const extra = normalizeAssetExtra({
          assetNo,
          ageAnchor: item.ageAnchor,
          bodyAnchor: item.bodyAnchor,
          identityTriplet: item.identityTriplet,
          antiDrift: item.antiDrift,
          voiceLabel: item.voiceLabel,
          wiringControl: item.wiringControl,
          wiringNotControl: item.wiringNotControl,
        })
        nextRows.push({
          id: prev?.id || randomUUID(),
          project_id: project.id,
          kind,
          code: prev?.code || makeCode(kind, name, baseNo + idx),
          name,
          appearance: str(item.appearance, 2000),
          outfit_or_layout: str(item.outfit_or_layout, 2000),
          lock_phrase: str(item.lock_phrase, 400),
          voice_desc: str(item.voice_desc, 500),
          image_prompt: sanitizeDramaImagePrompt(str(item.image_prompt, 8000)),
          image_url: prev?.image_url || '',
          extra_json: JSON.stringify(extra),
          sort_order: baseNo + nextRows.length,
        })
      })
    }
    // 优先先排一个主场景为图1，然后角色、其余场景、道具
    if (Array.isArray(data.scenes) && data.scenes.length) pushGroup([data.scenes[0]], 'scene')
    pushGroup(data.characters, 'character')
    if (Array.isArray(data.scenes) && data.scenes.length > 1) pushGroup(data.scenes.slice(1), 'scene')
    pushGroup(data.props, 'prop')
    if (!isIncremental && !nextRows.length) throw httpError(502, '模型未拆出有效的角色或场景资产')

    const tx = db.transaction(() => {
      if (!isIncremental) {
        db.prepare('DELETE FROM drama_assets WHERE project_id = ?').run(project.id)
      }
      const ins = db.prepare(`
        INSERT INTO drama_assets (id, project_id, kind, code, name, appearance, outfit_or_layout, lock_phrase, voice_desc, image_prompt, image_url, extra_json, sort_order, first_episode_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      for (const r of nextRows) {
        ins.run(r.id, r.project_id, r.kind, r.code, r.name, r.appearance, r.outfit_or_layout, r.lock_phrase, r.voice_desc, r.image_prompt, r.image_url, r.extra_json, r.sort_order, ep.id, now, now)
      }
      db.prepare('UPDATE drama_projects SET updated_at = ? WHERE id = ?').run(now, project.id)
    })
    tx()

    return { assets: listAssets(project.id), incremental: isIncremental, added: nextRows.length }
  })

  // ---------- 7b. 安全原地按当前方案重写已有场景资产提示词（不删任何资产、不改 ID/图号） ----------
  app.post('/api/drama/projects/:id/assets/rewrite-scheme', async req => {
    const config = cleanConfig(req.body?.config)
    const project = requireProject(req.params.id)
    const existing = listAssets(project.id)
    const wantedIds = Array.isArray(req.body?.assetIds) ? new Set(req.body.assetIds.map(x => str(x, 64)).filter(Boolean)) : null
    const targets = existing.filter(a => a.kind === 'scene' && (!wantedIds || wantedIds.has(a.id)))
    if (!targets.length) throw badRequest('当前项目没有可重写的场景资产')

    const lk = project.locks || DEFAULT_LOCKS
    const sb = project.style_bible || defaultStyleBible()
    const langDesc = project.prompt_language === 'en' ? 'English' : '简体中文'
    const sceneRule = lk.sceneScheme === '双图方案C+'
      ? '【目标方案：双图方案 C+（16:9 五宫格无人空镜，约 350~600 字）】以「16:9 横屏，全图共 5 格，左 2/3 无剖面高角全景 + 右 1/3 纵向正面/背面/左侧/右侧四向无人空镜，纯无人空镜」开头；写清时代与空间陈设细节、五格各自视角构图、统一画风与有源光影、角落极小编号 1~5；文末「禁止：」必须禁止任何人物、彩棋人偶、3D正交等轴测沙盘模型、纯白无缝背景、矮墙剖面、拆顶、水印、Logo。严禁在正文写入工程设定词。'
      : '【目标方案：二合一方案 C++（约 300~550 字）】以「16:9 横屏单幅 45° 正交等轴测实景空间图，纯白无缝背景，完整保留四面通顶高墙与头顶天花板材质（若为室外露天场景则按自然地形边界与天光呈现，不硬造房屋墙顶），无矮墙剖面，内部用纯色无五官圆头人偶标出人物初始位置」开头；写清空间布局、人物初始站位（纯色无五官圆头人偶）、材质与有源光影；文末以「禁止：」收口。严禁写入工程设定词。'

    const data = await callJsonLlm(fetchImpl, config, [
      {
        role: 'system',
        content: `你是漫剧老李资产提示词重写引擎。请把以下已有场景资产的生图提示词原地改写为当前锁定的场景方案，完整保留每个场景的物理空间、时代细节、东南西北陈设与光源方向，绝不删减或合并场景。
硬性规则：
1. ${sceneRule}
2. 时代背景：「${sb.era || '贴合原场景'}」；影像基底：「${lk.visualBase}」；语言：${langDesc}。
3. 必须严格按传入的 id 逐条返回，只返回 JSON：
{
  "scenes": [
    {
      "id": "原场景 id",
      "outfit_or_layout": "精简空间布局说明（不写旧方案字样）",
      "wiringControl": "锁定控制项",
      "image_prompt": "按目标方案重写后的完整自包含生图提示词"
    }
  ]
}`,
      },
      {
        role: 'user',
        content: [
          `项目：${project.title}（${lk.visualBase} / ${project.aspect_ratio} / 目标场景方案：${lk.sceneScheme}）`,
          sb.fixedRules ? `固定视觉规则：${sb.fixedRules}` : '',
          `待重写场景清单：\n${targets.map(a => `- id="${a.id}" | ${a.extra?.assetNo || ''} ${a.name}\n  外观与空间：${a.appearance}\n  原布局：${a.outfit_or_layout}\n  原提示词：${a.image_prompt}`).join('\n\n')}`,
        ].filter(Boolean).join('\n\n'),
      },
    ], { temperature: 0.35, timeoutMs: 280000 })

    const items = Array.isArray(data.scenes) ? data.scenes : []
    const byId = new Map(items.map(x => [str(x?.id, 64), x]))
    const now = Date.now()
    let rewritten = 0

    const tx = db.transaction(() => {
      const upd = db.prepare(`
        UPDATE drama_assets SET outfit_or_layout=?, image_prompt=?, extra_json=?, updated_at=?
        WHERE id=? AND project_id=?
      `)
      for (const cur of targets) {
        const next = byId.get(cur.id)
        const nextPrompt = sanitizeDramaImagePrompt(str(next?.image_prompt, 8000))
        if (!nextPrompt) continue
        const curExtra = normalizeAssetExtra(cur.extra_json)
        const nextExtra = normalizeAssetExtra({
          ...curExtra,
          wiringControl: str(next?.wiringControl, 400) || curExtra.wiringControl,
        })
        upd.run(
          str(next?.outfit_or_layout, 2000) || cur.outfit_or_layout,
          nextPrompt,
          JSON.stringify(nextExtra),
          now,
          cur.id,
          project.id,
        )
        rewritten++
      }
      if (rewritten) db.prepare('UPDATE drama_projects SET updated_at = ? WHERE id = ?').run(now, project.id)
    })
    tx()

    if (!rewritten) throw httpError(502, '模型未返回有效的重写场景提示词')
    return { assets: listAssets(project.id), rewritten, sceneScheme: lk.sceneScheme }
  })

  // ---------- 8. AI 流程生成：步骤4 拆分镜（含 3D 防平视特写铁律） ----------
  app.post('/api/drama/projects/:id/episodes/:epId/ai/storyboards', async req => {
    const config = cleanConfig(req.body?.config)
    const project = requireProject(req.params.id)
    const ep = requireEpisode(project.id, req.params.epId)
    const scriptMd = str(req.body?.script_md, 60000) || ep.script_md
    if (!scriptMd) throw badRequest('请先完成剧本编写，再拆解分镜')

    const assets = listAssets(project.id)
    const sb = project.style_bible || defaultStyleBible()
    const lk = project.locks || DEFAULT_LOCKS
    const vm = findVideoModel(lk.videoModel)
    const card = resolveCard(lk.directorCardId)
    const langDesc = project.prompt_language === 'en' ? 'English' : '简体中文'
    const instruction = str(req.body?.instruction, 1000)
    const combat = combatGuide(lk.combatTier)
    const combatBlock = combat ? `\n\n${combat}` : ''

    const assetSummary = assets.map(a =>
      `- id="${a.id}" | ${a.extra?.assetNo || ''} [${a.kind}] ${a.name} | 锁定词="${a.lock_phrase || '无'}" | 外观=${a.appearance}`
    ).join('\n')

    const baseCameraRule = lk.visualBase === '3D CG动画'
      ? '【3D CG 基底机位铁律】人物脸部特写/近景必须带角度（侧45度/侧面/微俯微仰），严禁「特写×平视正面」大头贴，防止塑料恐怖谷！'
      : '【常规机位比例】侧45度为主，常规平视正面压缩至30%以下。'

    const targetSec = Number(ep.target_seconds) > 0 ? Number(ep.target_seconds) : 0
    const storyboardPaceRule = targetSec
      ? `覆盖剧本全部场次，${vm.shotPace}，总时长贴近 ${targetSec} 秒（每镜一完整物理动作，不拆碎）。${vm.promptHint ? ` ${vm.promptHint}` : ''}`
      : `完整覆盖剧本全部场次，不设固定镜数与总时长上限——按戏剧冲突与动作节奏自然分镜（每镜一完整物理动作，${vm.shotPace}、不拆碎），剧情需要几镜就拆几镜。${vm.promptHint ? ` ${vm.promptHint}` : ''}`

    const data = await callJsonLlm(fetchImpl, config, [
      {
        role: 'system',
        content: `你是漫剧老李分镜引擎（sd-storyboard-engine）。请将剧本拆解为切镜有据、起止连贯的分镜脚本，并逐镜编写「首帧提示词」与「视频动作提示词」。
硬性规则：
1. ${baseCameraRule}
2. ${storyboardPaceRule}
3. 每句台词保留原味与语气位（如 周凯（理所当然）："..."），禁止擅删剧本台词。
4. first_frame_prompt 用 ${langDesc} 编写，只描述 start_state 定格瞬间，带入 ${project.aspect_ratio}、${card.phrase} 与出场角色「锁定词」，末尾加无文字无水印。
5. 只返回一个 JSON 对象：
{
  "shots": [
    {
      "shot_code": "SHOT-${epTag(ep.ep_no)}-001",
      "title": "...",
      "scene_ref": "${epTag(ep.ep_no)}-SC001",
      "duration_sec": 5,
      "shot_size": "中近景 · 50mm · 侧45度平视",
      "camera_move": "固定",
      "start_state": "...",
      "action_desc": "...",
      "end_state": "...",
      "audio_desc": "...",
      "screen_text": "",
      "asset_ids": ["..."],
      "first_frame_prompt": "...",
      "video_prompt": "..."
    }
  ]
}${combatBlock}`,
      },
      {
        role: 'user',
        content: [
          `项目：${project.title}（${lk.visualBase} / ${project.aspect_ratio} / ${vm.name}，单段上限 ${vm.maxSec} 秒）`,
          `整体画风：${card.phrase}；${sb.lighting || ''}；固定项：${sb.fixedRules || ''}`,
          assetSummary ? `可用资产与连戏锁定词：\n${assetSummary}` : '暂无预拆资产',
          instruction ? `分镜补充要求：${instruction}` : '',
          `剧本正文：\n${scriptMd.slice(0, 14000)}`,
        ].filter(Boolean).join('\n\n'),
      },
    ], { temperature: 0.6 })

    const rawShots = Array.isArray(data.shots) ? data.shots : []
    if (!rawShots.length) throw httpError(502, '模型未生成有效分镜列表')

    const validAssetIds = new Set(assets.map(a => a.id))
    const prevShots = listShots(ep.id)
    const now = Date.now()

    const tx = db.transaction(() => {
      db.prepare('DELETE FROM drama_shots WHERE episode_id = ?').run(ep.id)
      const ins = db.prepare(`
        INSERT INTO drama_shots (id, project_id, episode_id, sort_order, shot_code, title, scene_ref, duration_sec, shot_size, camera_move, start_state, action_desc, end_state, audio_desc, screen_text, asset_ids_json, first_frame_prompt, video_prompt, image_url, video_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      rawShots.forEach((s, idx) => {
        const code = str(s?.shot_code, 40) || shotTag(ep.ep_no, idx)
        const prev = prevShots.find(p => p.shot_code === code)
        const bound = Array.isArray(s?.asset_ids) ? s.asset_ids.filter(id => validAssetIds.has(id)) : []
        ins.run(
          prev?.id || randomUUID(), project.id, ep.id, idx, code,
          str(s?.title, 120) || `镜头 ${idx + 1}`,
          str(s?.scene_ref, 60) || `${epTag(ep.ep_no)}-SC001`,
          Math.max(1, Math.min(60, int(s?.duration_sec, 5))),
          str(s?.shot_size, 120), str(s?.camera_move, 160) || '固定',
          str(s?.start_state, 1000), str(s?.action_desc, 1500), str(s?.end_state, 1000),
          str(s?.audio_desc, 800), str(s?.screen_text, 400),
          JSON.stringify(bound),
          str(s?.first_frame_prompt, 8000), str(s?.video_prompt, 8000),
          prev?.image_url || '', prev?.video_id || '', now, now,
        )
      })
      db.prepare('UPDATE drama_projects SET updated_at = ? WHERE id = ?').run(now, project.id)
    })
    tx()

    return { shots: listShots(ep.id) }
  })

  // ---------- 8a. 故事板图提示词（每段一张，CLEAN_GRID 干净版） ----------
  app.post('/api/drama/projects/:id/episodes/:epId/ai/storyboard-sheets', async req => {
    const config = cleanConfig(req.body?.config)
    const project = requireProject(req.params.id)
    const ep = requireEpisode(project.id, req.params.epId)
    const assets = listAssets(project.id)
    const shots = listShots(ep.id)
    if (!shots.length) throw badRequest('请先拆分镜，再生成故事板图')

    const lk = project.locks || DEFAULT_LOCKS
    const vm = findVideoModel(lk.videoModel)
    const sb = project.style_bible || defaultStyleBible()
    const card = resolveCard(lk.directorCardId)
    const cap = vm.maxSec
    const segs = groupShotsIntoSegments(shots, cap)
    const assetById = new Map(assets.map(a => [a.id, a]))
    const assetLine = a => `${a.extra?.assetNo || ''}=${a.name}（${a.kind === 'character' ? '人物' : a.kind === 'scene' ? '场景' : '道具'}${a.lock_phrase ? `，锁定词：${a.lock_phrase}` : ''}）`

    const segText = segs.map(seg => {
      const used = [...new Set(seg.shots.flatMap(s => s.asset_ids || []))].map(id => assetById.get(id)).filter(Boolean)
      return [
        `### 段${seg.seg_no}（${seg.shots.length} 镜 · ${seg.seconds} 秒 · 版式 ${sheetLayout(seg.shots.length)}）`,
        used.length ? `本段资产：${used.map(assetLine).join('；')}` : '',
        ...seg.shots.map((s, i) => `镜${i + 1} ${s.shot_code}｜${s.shot_size || ''}｜${s.camera_move || ''}｜起：${s.start_state}｜动作：${s.action_desc}｜止：${s.end_state}`),
      ].filter(Boolean).join('\n')
    }).join('\n\n')

    const data = await callJsonLlm(fetchImpl, config, [
      {
        role: 'system',
        content: `你是漫剧老李分镜引擎的故事板图模块（sd-storyboard-engine · storyboard-sheet-template）。为每一段写一条「故事板图」生图提示词（CLEAN_GRID 干净版），一段一张图，作为视频生成的视觉依据。
硬规则：
1. 格数 = 该段镜数，按给定版式排列（如 2×3），面板之间细白线分隔、画面填满，不得多画或少画。
2. 每格写一个动作相位（起始/过程/接触/顶点/结果/反应/出口），并写清：景别与机位、人物位置与朝向、视线落点、正在做的动作。第 1 格是入口帧，必须承接上一段最后一格的画面状态；最后一格是出口帧，写全人物、手位、道具状态、光影、轴线、未完成动作。
3. 只搬运分镜里已有的动作和镜头，不新造情节；用「图N」引用人物、场景、道具资产，同一角色跨面板保持同一张脸、同一套服装，保持左右轴线不越轴。
4. 统一画风：${project.aspect_ratio} 画幅，${lk.visualBase}，${card.phrase}；统一时段光影与色调（${sb.palette || '按场景'}）。
5. 提示词末尾写禁止项：任何文字、字幕、对白框、序号、箭头、水印、Logo、技术标注，未点名的额外人物。
6. 提示词用${project.prompt_language === 'en' ? '英文' : '简体中文'}写，开头写「生成一张 ${project.aspect_ratio} 的故事板图，整张图分为 N 个等大的面板，按 版式 排列」。
7. 只返回 JSON：{ "sheets": [{ "seg_no": 1, "title": "本段主题（10 字内）", "prompt": "完整生图提示词" }] }`,
      },
      {
        role: 'user',
        content: [
          `项目：${project.title} | ${project.aspect_ratio} | ${vm.name}（单段上限 ${cap} 秒）`,
          sb.era ? `时代背景：${sb.era}` : '',
          segText,
        ].filter(Boolean).join('\n\n'),
      },
    ], { temperature: 0.4 })

    const prev = new Map(normalizeSheets(ep.sheet_json).map(x => [x.shot_ids.join(','), x.image_url]))
    const byNo = new Map((Array.isArray(data.sheets) ? data.sheets : []).map((x, i) => [int(x?.seg_no, i + 1), x]))
    const sheets = normalizeSheets(segs.map(seg => {
      const gen = byNo.get(seg.seg_no) || {}
      const ids = seg.shots.map(s => s.id)
      return {
        seg_no: seg.seg_no,
        title: gen.title,
        seconds: seg.seconds,
        shot_ids: ids,
        shot_codes: seg.shots.map(s => s.shot_code),
        panels: seg.shots.length,
        layout: sheetLayout(seg.shots.length),
        prompt: gen.prompt,
        image_url: prev.get(ids.join(',')) || '',
      }
    }))
    if (!sheets.some(x => x.prompt)) throw httpError(502, '模型没有生成故事板图提示词')
    const now = Date.now()
    db.prepare('UPDATE drama_episodes SET sheet_json=?, updated_at=? WHERE id=?').run(JSON.stringify(sheets), now, ep.id)
    db.prepare('UPDATE drama_projects SET updated_at=? WHERE id=?').run(now, project.id)
    return getEpisode(project.id, ep.id)
  })

  // ---------- 8b. AI 生成漫剧老李七段式投喂稿 + P4.5 预演故事板 + P5 连续性台账 ----------
  app.post('/api/drama/projects/:id/episodes/:epId/ai/feed', async req => {
    const config = cleanConfig(req.body?.config)
    const project = requireProject(req.params.id)
    const ep = requireEpisode(project.id, req.params.epId)
    const assets = listAssets(project.id)
    const shots = listShots(ep.id)
    if (!shots.length) throw badRequest('请先拆分镜，再封装七段式投喂稿')

    const lk = project.locks || DEFAULT_LOCKS
    const vm = findVideoModel(lk.videoModel)
    const sb = project.style_bible || defaultStyleBible()
    const card = resolveCard(lk.directorCardId)
    const segRange = vm.segRange
    const combat = combatGuide(lk.combatTier)
    const combatBlock = combat ? `\n\n${combat}` : ''

    const data = await callJsonLlm(fetchImpl, config, [
      {
        role: 'system',
        content: `你是漫剧老李投喂封装引擎（sd-feed-engine + sd-qc-engine）。请把以下分镜封装为可直接喂给 ${vm.name} 的【七段式投喂稿】，同时输出【P4.5 预演故事板】与【P5 跨镜连续性台账】。
七段式硬规范：
1. 每段时长 ${segRange}，段内每镜时码从 00:00 起，镜行格式：\`00:00-00:06 [镜头1] 景别 ・ 焦段 ・ 机位角度 ・ 运镜（用途）。画面主体：...。声音：...。台词：【角色（情绪・语速・功能）："..."】\`（注意行首不要写 - 列表符）。${vm.promptHint ? `\n   - ${vm.promptHint}` : ''}
2. 每段必须包含全部七栏：\`【画幅风格】\`（带 ${project.aspect_ratio}、年代锚、${card.phrase}）、\`【场景资产】\`（用 @图N 并附时段光影五件套）、\`【核心人物】\`（用 @人名（图N，声线锁：...）不重复展开废话）、\`【站位声明】\`（五要素+机位侧+固定可见锚）、\`【时间轴分镜】\`、\`【音效】\`、\`【强制禁止项】\`（前中段零禁项，≤6 条放段尾）。
3. 段标题写成 \`### 段1（段1/N · 时长 Xs · 本段主题）\`，正文包在 \`\`\`text ... \`\`\` 内，并在段前附「相邻段边界推荐表」（段缝衔接：${lk.segmentTransition}）。
4. previs_md（P4.5 预演故事板）写给人看、用大白话，结构固定：
   - 每段一节，标题 \`## 段N\`，段数与投喂稿一致；节内依次写「本段要验什么：」「风险提示：」「故事板提示词（K 格）：」「看图先看这三点：」
   - 故事板提示词下逐格写 \`第k格：〔镜N 景别〕……\`，k 从 1 连续编号且与声明的 K 一致，镜号对应投喂稿时间轴里的 [镜头N]
   - 每格都要交代六件事：谁在哪、朝哪、看哪、做什么、镜头在哪（景别/俯仰）、光从哪来；不写“同上/略/待补”，不出现“九宫格、七段式、投喂稿、R1/R2/R3”等内部术语，也不要声称已看过图
   - 末尾写一行交付清单：\`预演故事板：段1~段N ✅\`
5. 只返回一个 JSON 对象：
{
  "feed_md": "完整七段式投喂稿 Markdown（含相邻段边界表、逐段代码块与《逐段参考图挂载表》）",
  "previs_md": "P4.5 预演故事板 Markdown（按第 4 条结构）",
  "continuity_md": "P5 跨镜连续性台账表格（段落 | SET_STATE | CHAR_STATE | 出口帧与衔接点）"
}${combatBlock}`,
      },
      {
        role: 'user',
        content: [
          `项目：${project.title} | ${vm.name} | ${project.aspect_ratio} | 段缝：${lk.segmentTransition} | 场景方案：${lk.sceneScheme}`,
          `时代背景：${sb.era}`,
          `资产台账：\n${assets.map(a => `- ${a.extra?.assetNo || ''} [${a.kind}] ${a.name} | 声线=${a.voice_desc || '无'}`).join('\n')}`,
          ep.script_md ? `本集剧本（台词必须逐句写进对应镜头的「台词：」里，不得遗漏或改写原意）：\n${String(ep.script_md).slice(0, 12000)}` : '',
          `分镜列表：\n${shots.map((s, i) => `${i + 1}. ${s.shot_code} (${s.duration_sec}s) [${s.shot_size} / ${s.camera_move}] 起点:${s.start_state} | 动作:${s.action_desc} | 终点:${s.end_state} | 声音:${s.audio_desc}`).join('\n')}`,
        ].filter(Boolean).join('\n\n'),
      },
    ], { temperature: 0.45 })

    const feedMd = str(data.feed_md, 60000)
    const previsMd = str(data.previs_md, 40000)
    const continuityMd = str(data.continuity_md, 20000)
    if (!feedMd) throw httpError(502, '模型未生成七段式投喂稿')
    const now = Date.now()
    db.prepare('UPDATE drama_episodes SET feed_md=?, previs_md=?, continuity_md=?, updated_at=? WHERE id=?')
      .run(feedMd, previsMd, continuityMd, now, ep.id)
    return getEpisode(project.id, ep.id)
  })

  // ---------- 9. 内置本地机检 + 一键修正 + 离线 HTML 分镜看板 ----------
  app.post('/api/drama/projects/:id/episodes/:epId/check', req => {
    const project = requireProject(req.params.id)
    const ep = requireEpisode(project.id, req.params.epId)
    const assets = listAssets(project.id)
    const shots = listShots(ep.id)
    const bundle = buildMarkdownBundle({ project, episode: ep, assets, shots, customCards: listCustomCards() })
    const skip = output => ({ ok: true, skipped: true, output })

    const lk = project.locks || DEFAULT_LOCKS
    const vm = findVideoModel(lk.videoModel)
    const assetRes = assets.length
      ? checkAssetBlocks(bundle['资产提示词与接线单.md'], { minBlocks: 1 })
      : skip('暂无资产')
    const feedRes = shots.length || ep.feed_md
      ? checkFeedGate(bundle['完整交付主档.md'], {
          model: lk.videoModel,
          assetCount: Math.max(assets.length, 1),
          aspect: project.aspect_ratio,
          mode: 'M1',
        })
      : skip('暂无分镜或投喂稿')

    // 分集剧本检查：断章卡点、情绪流变、开场钩子、台词量等；带上一集剧本做跨集比对
    const scriptMd = String(ep.script_md || '').trim()
    let scriptRes = skip('还没有剧本')
    if (scriptMd) {
      const prev = db.prepare('SELECT script_md FROM drama_episodes WHERE project_id = ? AND ep_no < ? AND script_md <> \'\' ORDER BY ep_no DESC LIMIT 1').get(project.id, ep.ep_no)
      scriptRes = validateEpisodeScript(scriptMd, {
        prevTexts: prev?.script_md ? [prev.script_md] : [],
        format: episodeProfile(ep.target_seconds),
      })
    }

    // 台词对照：剧本里的台词不能在投喂稿里凭空消失
    const names = assets.filter(a => a.kind === 'character').map(a => String(a.name || '').trim())
      .filter(n => n && !/[\\^$.|?*+()[\]{}]/.test(n))
    const feedMd = String(ep.feed_md || '').trim()
    let dialogueRes = skip('剧本和投喂稿都齐了才能对照')
    if (scriptMd && feedMd) {
      dialogueRes = names.length
        ? diffScriptFeed(scriptMd, feedMd, names)
        : skip('还没有角色，无法识别台词归属')
    }

    // P4.5 预演故事板检查
    const previsMd = String(ep.previs_md || '').trim()
    const previsRes = previsMd
      ? checkPrevis(previsMd, { expectedSegments: countFeedSegments(feedMd), feedText: feedMd })
      : skip('还没有预演故事板')

    const checks = [
      { key: 'script', label: '分集剧本检查', script: 'builtin:episode', ...scriptRes },
      { key: 'asset', label: '资产描述检查', script: 'builtin:assets', ...assetRes },
      { key: 'feed', label: `投喂闸门（${vm.name}）`, script: 'builtin:feed', ...feedRes },
      { key: 'dialogue', label: '台词对照', script: 'builtin:dialogue', ...dialogueRes },
      { key: 'previs', label: 'P4.5 预演检查', script: 'builtin:previs', ...previsRes },
    ]
    return {
      available: true,
      passed: checks.every(c => c.ok),
      assetCheck: assetRes.output,
      feedCheck: feedRes.output,
      checks,
    }
  })

  // 一键修正投喂稿：把段首段中的禁止项挪进【强制禁止项】、摆正画风/表演栏位置
  app.post('/api/drama/projects/:id/episodes/:epId/feed/autofix', req => {
    const project = requireProject(req.params.id)
    const ep = requireEpisode(project.id, req.params.epId)
    const feedMd = String(ep.feed_md || '')
    if (!feedMd.trim()) throw badRequest('还没有投喂稿，先封装投喂稿')

    const { fixed, changed, report } = autofixFeedText(feedMd)
    if (changed) {
      const now = Date.now()
      db.prepare('UPDATE drama_episodes SET feed_md=?, updated_at=? WHERE id=?').run(fixed, now, ep.id)
      db.prepare('UPDATE drama_projects SET updated_at=? WHERE id=?').run(now, project.id)
    }
    return { changed, report, episode: getEpisode(project.id, ep.id) }
  })

  app.get('/api/drama/projects/:id/episodes/:epId/board', (req, reply) => {
    const project = requireProject(req.params.id)
    const ep = requireEpisode(project.id, req.params.epId)
    const assets = listAssets(project.id)
    const shots = listShots(ep.id)
    const bundle = buildMarkdownBundle({ project, episode: ep, assets, shots, customCards: listCustomCards() })
    const htmlContent = buildBoardHtml({ project, episode: ep, assets, shots, bundle })

    reply.header('Content-Type', 'text/html; charset=utf-8')
    if (req.query?.download === '1') {
      reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${project.title}-${epTag(ep.ep_no)}-分镜看板.html`)}`)
    }
    return htmlContent
  })

  // ---------- 10. 一键发往无限画布 & 导出标准 Markdown ----------
  app.post('/api/drama/projects/:id/episodes/:epId/to-canvas', req => {
    const project = requireProject(req.params.id)
    const ep = requireEpisode(project.id, req.params.epId)
    const assets = listAssets(project.id)
    const shots = listShots(ep.id)
    if (!assets.length && !shots.length && !String(ep.feed_md || '').trim()) throw badRequest('请先生成角色/场景资产、分镜或投喂稿，再发送到无限画布')

    const canvasId = randomUUID()
    const { title, ...content } = buildCanvasPayload({ project, episode: ep, assets, shots })
    const now = Date.now()
    db.prepare('INSERT INTO canvases (id, title, created, updated, data) VALUES (?, ?, ?, ?, ?)')
      .run(canvasId, title, now, now, JSON.stringify(content))
    return { canvasId, title, nodeCount: content.nodes.length, edgeCount: content.edges.length }
  })

  app.get('/api/drama/projects/:id/episodes/:epId/export', (req, reply) => {
    const project = requireProject(req.params.id)
    const ep = requireEpisode(project.id, req.params.epId)
    const assets = listAssets(project.id)
    const shots = listShots(ep.id)
    const files = buildMarkdownBundle({ project, episode: ep, assets, shots, customCards: listCustomCards() })
    if (req.query?.format === 'md') {
      reply.header('Content-Type', 'text/markdown; charset=utf-8')
      reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${project.title}-${epTag(ep.ep_no)}-完整交付.md`)}`)
      return files['完整交付主档.md']
    }
    return { project: project.title, episode: epTag(ep.ep_no), files }
  })
}
