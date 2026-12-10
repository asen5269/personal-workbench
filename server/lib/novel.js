// 长篇小说创作工作台后端：SQLite 持久化 + 按章最小上下文组装 + 流式 AI 创作 + 章节入账 + 整书导出
import { randomUUID } from 'node:crypto'
import { badRequest, httpError } from './http-error.js'
import { cleanConfig, upstreamError, readDeltas } from './rewrite.js'
import { analyzeStats, runQualityCheck, normalizePunctuation, runBookAudit } from './novel-quality.js'

const str = (v, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const int = (v, fallback = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n) : fallback
}
const jsonArr = (v, fallback = []) => {
  if (Array.isArray(v)) return v
  if (typeof v === 'string') { try { const p = JSON.parse(v); if (Array.isArray(p)) return p } catch {} }
  return fallback
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS novels (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      genre TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT '起点',
      pov TEXT NOT NULL DEFAULT '第三人称有限视角',
      tone TEXT NOT NULL DEFAULT '',
      premise TEXT NOT NULL DEFAULT '',
      world_summary TEXT NOT NULL DEFAULT '',
      outline TEXT NOT NULL DEFAULT '',
      style_rules TEXT NOT NULL DEFAULT '',
      target_words INTEGER NOT NULL DEFAULT 300000,
      chapter_words INTEGER NOT NULL DEFAULT 3000,
      status TEXT NOT NULL DEFAULT 'serializing',
      cover_url TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS novel_world_entries (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'worldview',
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS novel_characters (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'supporting',
      archetype TEXT NOT NULL DEFAULT '',
      personality TEXT NOT NULL DEFAULT '',
      motivation TEXT NOT NULL DEFAULT '',
      flaw TEXT NOT NULL DEFAULT '',
      catchphrase TEXT NOT NULL DEFAULT '',
      appearance TEXT NOT NULL DEFAULT '',
      current_state TEXT NOT NULL DEFAULT '',
      relationships TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS novel_volumes (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL,
      idx INTEGER NOT NULL DEFAULT 1,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      arc_goal TEXT NOT NULL DEFAULT '',
      emotion_arc TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS novel_chapters (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL,
      volume_id TEXT,
      idx INTEGER NOT NULL DEFAULT 1,
      title TEXT NOT NULL,
      outline TEXT NOT NULL DEFAULT '',
      beats_json TEXT NOT NULL DEFAULT '[]',
      cast_json TEXT NOT NULL DEFAULT '[]',
      hook TEXT NOT NULL DEFAULT '',
      target_words INTEGER NOT NULL DEFAULT 3000,
      content TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      word_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'outline',
      committed_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS novel_checkpoints (
      id TEXT PRIMARY KEY,
      chapter_id TEXT NOT NULL,
      novel_id TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      word_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (chapter_id) REFERENCES novel_chapters(id) ON DELETE CASCADE,
      FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS novel_foreshadowing (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL,
      code TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      importance TEXT NOT NULL DEFAULT 'medium',
      planted_chapter INTEGER NOT NULL DEFAULT 1,
      target_chapter INTEGER,
      resolved_chapter INTEGER,
      notes TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS novel_timelines (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL,
      layer TEXT NOT NULL DEFAULT 'reader_known',
      chapter_idx INTEGER NOT NULL DEFAULT 1,
      story_time TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      revealed INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_novel_chapters_novel ON novel_chapters(novel_id, idx);
    CREATE INDEX IF NOT EXISTS idx_novel_checkpoints_chapter ON novel_checkpoints(chapter_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_novel_foreshadowing_novel ON novel_foreshadowing(novel_id, status);
    CREATE INDEX IF NOT EXISTS idx_novel_timelines_novel ON novel_timelines(novel_id, layer, chapter_idx);
  `)
  try { db.pragma('foreign_keys = ON') } catch {}
}

/**
 * 组装按章最小上下文（避免把整本书塞给 LLM，兼顾几百章连载的连贯性与作者真相隔离）
 */
export function buildChapterContext(db, novelId, chapterId) {
  const novel = db.prepare('SELECT * FROM novels WHERE id = ?').get(novelId)
  if (!novel) throw httpError(404, '小说不存在')
  const chapter = chapterId
    ? db.prepare('SELECT * FROM novel_chapters WHERE id = ? AND novel_id = ?').get(chapterId, novelId)
    : null
  const chapterIdx = chapter?.idx || 1

  const volume = chapter?.volume_id
    ? db.prepare('SELECT * FROM novel_volumes WHERE id = ?').get(chapter.volume_id)
    : null

  // 最近 3 章滚动摘要（严格在当前章之前）
  const recentChapters = db.prepare(
    `SELECT idx, title, summary, hook FROM novel_chapters
     WHERE novel_id = ? AND idx < ? ORDER BY idx DESC LIMIT 3`,
  ).all(novelId, chapterIdx).reverse()

  // 出场角色优先：如果本章指定了 cast_json 则精确加载这些角色 + 主角，否则加载前 6 个主要角色
  const allChars = db.prepare(
    'SELECT * FROM novel_characters WHERE novel_id = ? ORDER BY sort_order ASC, created_at ASC',
  ).all(novelId)
  const castNames = new Set(jsonArr(chapter?.cast_json))
  const activeCharacters = castNames.size
    ? allChars.filter(c => castNames.has(c.name) || castNames.has(c.id) || c.role === 'protagonist')
    : allChars.slice(0, 6)

  // 世界观核心条目（最多 6 条摘要）
  const worldEntries = db.prepare(
    'SELECT category, title, summary, content FROM novel_world_entries WHERE novel_id = ? ORDER BY sort_order ASC, created_at ASC LIMIT 6',
  ).all(novelId)

  // 活跃伏笔（open / advance，优先高重要度与临近回收章）
  const activeForeshadowing = db.prepare(
    `SELECT code, title, detail, status, importance, planted_chapter, target_chapter
     FROM novel_foreshadowing
     WHERE novel_id = ? AND status IN ('open', 'advance')
     ORDER BY CASE importance WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, planted_chapter ASC
     LIMIT 10`,
  ).all(novelId)

  // 双时间线：读者已知 vs 作者真相（未揭示）
  const readerKnown = db.prepare(
    `SELECT chapter_idx, story_time, title, detail FROM novel_timelines
     WHERE novel_id = ? AND layer = 'reader_known' AND chapter_idx <= ?
     ORDER BY chapter_idx DESC LIMIT 8`,
  ).all(novelId, chapterIdx).reverse()

  const hiddenTruths = db.prepare(
    `SELECT chapter_idx, title, detail FROM novel_timelines
     WHERE novel_id = ? AND layer = 'author_truth' AND revealed = 0
     ORDER BY chapter_idx ASC LIMIT 8`,
  ).all(novelId)

  return {
    novel,
    volume,
    chapter,
    recentChapters,
    activeCharacters,
    worldEntries,
    activeForeshadowing,
    readerKnown,
    hiddenTruths,
  }
}

function formatContextBlock(ctx) {
  const { novel, volume, chapter, recentChapters, activeCharacters, worldEntries, activeForeshadowing, readerKnown, hiddenTruths } = ctx
  const lines = []
  lines.push(`【作品信息】《${novel.title}》｜题材：${novel.genre || '未设定'}｜平台：${novel.platform}｜视角：${novel.pov}｜基调：${novel.tone || '自然克制'}`)
  if (novel.premise) lines.push(`核心梗：${novel.premise}`)
  if (novel.world_summary) lines.push(`世界观总览：${novel.world_summary}`)
  if (novel.style_rules) lines.push(`本书文风约束：\n${novel.style_rules}`)

  if (worldEntries.length) {
    lines.push('\n【关键设定】')
    for (const w of worldEntries) lines.push(`- [${w.category}] ${w.title}：${w.summary || w.content.slice(0, 140)}`)
  }

  if (activeCharacters.length) {
    lines.push('\n【本章相关角色与当前状态】')
    for (const c of activeCharacters) {
      const parts = [c.role, c.archetype, c.personality, c.motivation ? `动机:${c.motivation}` : '', c.flaw ? `缺陷:${c.flaw}` : '', c.catchphrase ? `口头禅:${c.catchphrase}` : '', c.current_state ? `当前状态:${c.current_state}` : ''].filter(Boolean)
      lines.push(`- ${c.name}（${parts.join('｜')}）`)
    }
  }

  if (volume) {
    lines.push(`\n【当前卷】第${volume.idx}卷 ${volume.title}${volume.arc_goal ? `｜目标：${volume.arc_goal}` : ''}${volume.emotion_arc ? `｜情绪弧线：${volume.emotion_arc}` : ''}`)
  }

  if (recentChapters.length) {
    lines.push('\n【前情滚动摘要】')
    for (const r of recentChapters) {
      lines.push(`- 第${r.idx}章《${r.title}》：${r.summary || '（暂无摘要）'}${r.hook ? `｜上章钩子：${r.hook}` : ''}`)
    }
  }

  if (activeForeshadowing.length) {
    lines.push('\n【活跃伏笔账】')
    for (const f of activeForeshadowing) {
      lines.push(`- ${f.code || 'F'} [${f.status}/${f.importance}] ${f.title}（埋第${f.planted_chapter}章${f.target_chapter ? `→预计第${f.target_chapter}章回收` : ''}）：${f.detail}`)
    }
  }

  if (readerKnown.length) {
    lines.push('\n【读者已知时间线】')
    for (const t of readerKnown) lines.push(`- 第${t.chapter_idx}章 ${t.story_time ? `(${t.story_time}) ` : ''}${t.title}：${t.detail}`)
  }

  if (hiddenTruths.length) {
    lines.push('\n【作者真相（严格隔离：正文揭示前，角色不得未卜先知，旁白不得提前剧透）】')
    for (const t of hiddenTruths) lines.push(`- [未揭示] ${t.title}：${t.detail}`)
  }

  if (chapter) {
    const beats = jsonArr(chapter.beats_json)
    lines.push(`\n【本章任务】第${chapter.idx}章《${chapter.title}》｜目标字数：约 ${chapter.target_words || novel.chapter_words || 3000} 字`)
    if (chapter.outline) lines.push(`本章细纲：\n${chapter.outline}`)
    if (beats.length) lines.push(`情节点：\n${beats.map((b, i) => `${i + 1}. ${b}`).join('\n')}`)
    if (chapter.hook) lines.push(`章尾钩子：${chapter.hook}`)
  }

  return lines.join('\n')
}

const ANTI_AI_SYSTEM_RULES = `写作铁律（必须严格遵守）：
1. 展示而非讲述：用具体动作、对话、感官细节和人物选择推动剧情，禁止空洞抽象的心理总结。
2. 严禁 AI 腔：禁止高频使用「不是……而是……」「没有……没有……」「声音不大，却……」「仿佛/一丝/一抹/深吸一口气/缓缓/微微/眼中闪过/嘴角勾起/指节泛白/心头一震」；禁止预告片式结尾（「才刚刚开始」「没人知道」「命运的齿轮」「这一夜注定」）。
3. 严禁工程词泄漏：正文中绝不能出现「细纲」「情节点」「卷纲」「章尾钩子」「读者」「伏笔」「本章」等元信息词。
4. 严格遵守双时间线：未揭示的「作者真相」绝不能让角色未卜先知。
5. 段落有节奏：长短句与长短段交错，对话自然利落，单段尽量不超过 180 字。
6. 只输出纯小说正文（不加章节标题、不加开场白、不加 Markdown 符号和创作说明）。`

function buildStreamMessages(mode, ctx, { instruction = '', selection = '', findings = [] } = {}) {
  const contextText = formatContextBlock(ctx)
  const targetWords = ctx.chapter?.target_words || ctx.novel.chapter_words || 3000

  if (mode === 'outline') {
    return {
      temperature: 0.75,
      messages: [
        {
          role: 'system',
          content: '你是资深中文长篇小说架构师。请基于作品设定、前情摘要和活跃伏笔，为当前章节设计结构清晰、冲突扎实、承上启下的细纲。直接输出细纲正文（含开篇承接、核心冲突与转折、3-5 个关键情节点、章尾钩子），不要寒暄。',
        },
        {
          role: 'user',
          content: `${contextText}\n\n${instruction ? `作者补充要求：${instruction}\n` : ''}请生成本章详细细纲。`,
        },
      ],
    }
  }

  if (mode === 'deslop') {
    const issueText = Array.isArray(findings) && findings.length
      ? findings.map((f, i) => `${i + 1}. 第${f.line}行 [${f.label}]：${f.excerpt} → 建议：${f.hint}`).join('\n')
      : '请全面扫描并消除 AI 模板腔、套词堆砌、破折号过密与预告片式收尾。'
    const sourceText = selection || ctx.chapter?.content || ''
    return {
      temperature: 0.55,
      messages: [
        {
          role: 'system',
          content: `你是顶尖中文网文与出版小说精修编辑，擅长「去 AI 味」润色。\n${ANTI_AI_SYSTEM_RULES}\n保真原则：保留原剧情事件、人物关系、对话信息与字数规模，只把 AI 模板腔改写为有呼吸感、有画面感、符合人物性格的真人中文叙述。`,
        },
        {
          role: 'user',
          content: `${contextText}\n\n【需要修复的 AI 味清单】\n${issueText}\n\n${instruction ? `作者补充要求：${instruction}\n` : ''}【待润色原文】\n${sourceText}`,
        },
      ],
    }
  }

  if (mode === 'expand') {
    const sourceText = selection || ctx.chapter?.content || ''
    return {
      temperature: 0.75,
      messages: [
        {
          role: 'system',
          content: `你是资深中文长篇小说作家，擅长将偏简略的草稿扩写为血肉丰满、细节扎实的正文。\n${ANTI_AI_SYSTEM_RULES}\n扩写原则：通过补足环境氛围、人物微表情与动作博弈、潜台词对话来拉满张力，严禁注水凑字数或重复表达。`,
        },
        {
          role: 'user',
          content: `${contextText}\n\n${instruction ? `扩写方向：${instruction}\n` : ''}目标字数约 ${targetWords} 字。\n【待扩写片段/草稿】\n${sourceText}`,
        },
      ],
    }
  }

  if (mode === 'continue') {
    const existing = String(ctx.chapter?.content || '')
    const tail = existing.slice(-1800)
    return {
      temperature: 0.8,
      messages: [
        {
          role: 'system',
          content: `你是资深中文长篇小说作家。请紧接已有正文无缝续写后续内容，保持叙事视角、人物语气与时间线完全连贯，直到自然完成本章目标并留下强力章尾钩子。\n${ANTI_AI_SYSTEM_RULES}`,
        },
        {
          role: 'user',
          content: `${contextText}\n\n${instruction ? `续写指示：${instruction}\n` : ''}【已有正文末尾（请紧接此处直接往下写，不要重复最后一句）】\n${tail}`,
        },
      ],
    }
  }

  // 默认 mode === 'write'
  return {
    temperature: 0.8,
    messages: [
      {
        role: 'system',
        content: `你是顶尖中文长篇小说作家，擅长长线连载、人物塑造与高张力叙事。\n${ANTI_AI_SYSTEM_RULES}\n字数要求：请写足约 ${targetWords} 字的完整章节，节奏扎实，结尾留下自然有力的悬念钩子。`,
      },
      {
        role: 'user',
        content: `${contextText}\n\n${instruction ? `作者本章特别指示：${instruction}\n` : ''}请开始撰写本章完整正文。`,
      },
    ],
  }
}

async function callJsonLlm(fetchImpl, config, messages, { temperature = 0.6, timeoutMs = 90000 } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(config.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ model: config.model, messages, temperature }),
      signal: controller.signal,
    })
    if (!res.ok) throw await upstreamError(res)
    const data = await res.json()
    const content = data?.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim()) throw httpError(502, '模型未返回有效内容')
    const match = content.match(/```(?:json)?\s*([\s\S]*?)```/i)
    const rawJson = match ? match[1].trim() : content.trim()
    const start = rawJson.indexOf('{')
    const end = rawJson.lastIndexOf('}')
    if (start < 0 || end <= start) throw httpError(502, '模型返回内容不是有效的 JSON 格式')
    return JSON.parse(rawJson.slice(start, end + 1))
  } catch (err) {
    if (err.statusCode) throw err
    if (controller.signal.aborted) throw httpError(502, '模型响应超时，请稍后重试')
    throw httpError(502, err.message || '调用模型失败')
  } finally {
    clearTimeout(timer)
  }
}

export function registerNovel(app, db, { fetchImpl = fetch, connectTimeout = 180000, idleTimeout = 300000 } = {}) {
  initSchema(db)

  // ---------- 1. 书架 CRUD ----------
  app.get('/api/novels', () => {
    const novels = db.prepare('SELECT * FROM novels ORDER BY updated_at DESC').all()
    const statsStmt = db.prepare(`
      SELECT
        COUNT(*) AS chapter_count,
        COALESCE(SUM(word_count), 0) AS total_words,
        MAX(idx) AS latest_idx
      FROM novel_chapters WHERE novel_id = ?
    `)
    const latestStmt = db.prepare('SELECT title FROM novel_chapters WHERE novel_id = ? ORDER BY idx DESC LIMIT 1')
    const fsStmt = db.prepare("SELECT COUNT(*) AS cnt FROM novel_foreshadowing WHERE novel_id = ? AND status IN ('open','advance')")
    return novels.map(n => {
      const s = statsStmt.get(n.id)
      const latest = latestStmt.get(n.id)
      const fs = fsStmt.get(n.id)
      return {
        ...n,
        chapter_count: s?.chapter_count || 0,
        total_words: s?.total_words || 0,
        latest_chapter_title: latest?.title || '',
        active_foreshadowing: fs?.cnt || 0,
      }
    })
  })

  app.post('/api/novels', { bodyLimit: 20 * 1024 * 1024 }, async (req, reply) => {
    const b = req.body || {}
    const title = str(b.title, 100)
    if (!title) return reply.code(400).send({ error: '请填写小说书名' })
    const now = Date.now()
    const id = randomUUID()

    const createTx = db.transaction(() => {
      db.prepare(`
        INSERT INTO novels (id, title, subtitle, genre, platform, pov, tone, premise, world_summary, outline, style_rules, target_words, chapter_words, status, cover_url, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, title, str(b.subtitle, 160), str(b.genre, 60), str(b.platform, 40) || '起点',
        str(b.pov, 60) || '第三人称有限视角', str(b.tone, 120), str(b.premise, 2000),
        str(b.world_summary, 4000), str(b.outline, 12000), str(b.style_rules, 4000),
        Math.max(10000, int(b.target_words, 300000)), Math.max(500, int(b.chapter_words, 3000)),
        str(b.status, 30) || 'serializing', str(b.cover_url, 1000), now, now,
      )

      // 默认创建第一卷
      const volId = randomUUID()
      const firstVol = b.initialVolume || {}
      db.prepare(`
        INSERT INTO novel_volumes (id, novel_id, idx, title, summary, arc_goal, emotion_arc, created_at, updated_at)
        VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)
      `).run(volId, id, str(firstVol.title, 120) || '第一卷', str(firstVol.summary, 2000), str(firstVol.arc_goal, 500), str(firstVol.emotion_arc, 500), now, now)

      // 可选：向导批量写入世界观/角色/初始章节
      const worldList = Array.isArray(b.worldEntries) ? b.worldEntries : []
      worldList.forEach((w, i) => {
        if (!str(w?.title, 120)) return
        db.prepare(`INSERT INTO novel_world_entries (id, novel_id, category, title, summary, content, tags_json, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(randomUUID(), id, str(w.category, 30) || 'worldview', str(w.title, 120), str(w.summary, 400), str(w.content, 6000), JSON.stringify(jsonArr(w.tags)), i, now, now)
      })

      const charList = Array.isArray(b.characters) ? b.characters : []
      charList.forEach((c, i) => {
        if (!str(c?.name, 80)) return
        db.prepare(`INSERT INTO novel_characters (id, novel_id, name, role, archetype, personality, motivation, flaw, catchphrase, appearance, current_state, relationships, notes, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(randomUUID(), id, str(c.name, 80), str(c.role, 30) || 'supporting', str(c.archetype, 100), str(c.personality, 500), str(c.motivation, 500), str(c.flaw, 400), str(c.catchphrase, 200), str(c.appearance, 400), str(c.current_state, 400), str(c.relationships, 600), str(c.notes, 1000), i, now, now)
      })

      const chList = Array.isArray(b.chapters) && b.chapters.length
        ? b.chapters
        : [{ idx: 1, title: '第一章', outline: '', hook: '' }]
      chList.forEach((ch, i) => {
        const chContent = str(ch.content, 80000)
        const wordCount = chContent ? chContent.replace(/\s+/g, '').length : 0
        const chStatus = chContent ? 'draft' : 'outline'
        db.prepare(`INSERT INTO novel_chapters (id, novel_id, volume_id, idx, title, outline, beats_json, cast_json, hook, target_words, content, summary, word_count, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(randomUUID(), id, volId, int(ch.idx, i + 1), str(ch.title, 120) || `第${i + 1}章`, str(ch.outline, 4000), JSON.stringify(jsonArr(ch.beats)), JSON.stringify(jsonArr(ch.cast)), str(ch.hook, 500), Math.max(500, int(ch.target_words, int(b.chapter_words, 3000))), chContent, str(ch.summary, 1000), wordCount, chStatus, now, now)
      })
    })
    createTx()

    return db.prepare('SELECT * FROM novels WHERE id = ?').get(id)
  })

  app.get('/api/novels/:id', (req, reply) => {
    const novel = db.prepare('SELECT * FROM novels WHERE id = ?').get(req.params.id)
    if (!novel) return reply.code(404).send({ error: '小说不存在' })
    const world = db.prepare('SELECT * FROM novel_world_entries WHERE novel_id = ? ORDER BY sort_order ASC, created_at ASC').all(novel.id)
      .map(r => ({ ...r, tags: jsonArr(r.tags_json) }))
    const characters = db.prepare('SELECT * FROM novel_characters WHERE novel_id = ? ORDER BY sort_order ASC, created_at ASC').all(novel.id)
    const volumes = db.prepare('SELECT * FROM novel_volumes WHERE novel_id = ? ORDER BY idx ASC, created_at ASC').all(novel.id)
    const chapters = db.prepare(`
      SELECT id, novel_id, volume_id, idx, title, outline, beats_json, cast_json, hook, target_words, summary, word_count, status, committed_at, created_at, updated_at
      FROM novel_chapters WHERE novel_id = ? ORDER BY idx ASC, created_at ASC
    `).all(novel.id).map(r => ({ ...r, beats: jsonArr(r.beats_json), cast: jsonArr(r.cast_json) }))
    const foreshadowing = db.prepare('SELECT * FROM novel_foreshadowing WHERE novel_id = ? ORDER BY planted_chapter ASC, created_at ASC').all(novel.id)
    const timelines = db.prepare('SELECT * FROM novel_timelines WHERE novel_id = ? ORDER BY chapter_idx ASC, created_at ASC').all(novel.id)
    const totalWords = chapters.reduce((sum, c) => sum + (c.word_count || 0), 0)
    return { novel: { ...novel, total_words: totalWords }, world, characters, volumes, chapters, foreshadowing, timelines }
  })

  app.put('/api/novels/:id', (req, reply) => {
    const existing = db.prepare('SELECT * FROM novels WHERE id = ?').get(req.params.id)
    if (!existing) return reply.code(404).send({ error: '小说不存在' })
    const b = req.body || {}
    const now = Date.now()
    db.prepare(`
      UPDATE novels SET
        title = ?, subtitle = ?, genre = ?, platform = ?, pov = ?, tone = ?,
        premise = ?, world_summary = ?, outline = ?, style_rules = ?,
        target_words = ?, chapter_words = ?, status = ?, cover_url = ?, updated_at = ?
      WHERE id = ?
    `).run(
      str(b.title, 100) || existing.title,
      b.subtitle !== undefined ? str(b.subtitle, 160) : existing.subtitle,
      b.genre !== undefined ? str(b.genre, 60) : existing.genre,
      b.platform !== undefined ? str(b.platform, 40) : existing.platform,
      b.pov !== undefined ? str(b.pov, 60) : existing.pov,
      b.tone !== undefined ? str(b.tone, 120) : existing.tone,
      b.premise !== undefined ? str(b.premise, 2000) : existing.premise,
      b.world_summary !== undefined ? str(b.world_summary, 4000) : existing.world_summary,
      b.outline !== undefined ? str(b.outline, 16000) : existing.outline,
      b.style_rules !== undefined ? str(b.style_rules, 4000) : existing.style_rules,
      b.target_words !== undefined ? Math.max(10000, int(b.target_words, existing.target_words)) : existing.target_words,
      b.chapter_words !== undefined ? Math.max(500, int(b.chapter_words, existing.chapter_words)) : existing.chapter_words,
      b.status !== undefined ? str(b.status, 30) : existing.status,
      b.cover_url !== undefined ? str(b.cover_url, 1000) : existing.cover_url,
      now,
      existing.id,
    )
    return db.prepare('SELECT * FROM novels WHERE id = ?').get(existing.id)
  })

  app.delete('/api/novels/:id', (req, reply) => {
    const r = db.prepare('DELETE FROM novels WHERE id = ?').run(req.params.id)
    if (!r.changes) return reply.code(404).send({ error: '小说不存在' })
    return { ok: true }
  })

  // ---------- 2. 世界观设定 CRUD ----------
  app.post('/api/novels/:id/world', (req, reply) => {
    const b = req.body || {}
    const title = str(b.title, 120)
    if (!title) return reply.code(400).send({ error: '请填写设定标题' })
    const now = Date.now(), id = randomUUID()
    db.prepare(`INSERT INTO novel_world_entries (id, novel_id, category, title, summary, content, tags_json, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, req.params.id, str(b.category, 30) || 'worldview', title, str(b.summary, 400), str(b.content, 10000), JSON.stringify(jsonArr(b.tags)), int(b.sort_order, 0), now, now)
    db.prepare('UPDATE novels SET updated_at = ? WHERE id = ?').run(now, req.params.id)
    const row = db.prepare('SELECT * FROM novel_world_entries WHERE id = ?').get(id)
    return { ...row, tags: jsonArr(row.tags_json) }
  })

  app.put('/api/novels/:id/world/:wid', (req, reply) => {
    const cur = db.prepare('SELECT * FROM novel_world_entries WHERE id = ? AND novel_id = ?').get(req.params.wid, req.params.id)
    if (!cur) return reply.code(404).send({ error: '设定条目不存在' })
    const b = req.body || {}, now = Date.now()
    db.prepare(`UPDATE novel_world_entries SET category = ?, title = ?, summary = ?, content = ?, tags_json = ?, updated_at = ? WHERE id = ?`)
      .run(b.category !== undefined ? str(b.category, 30) : cur.category, str(b.title, 120) || cur.title, b.summary !== undefined ? str(b.summary, 400) : cur.summary, b.content !== undefined ? str(b.content, 10000) : cur.content, b.tags !== undefined ? JSON.stringify(jsonArr(b.tags)) : cur.tags_json, now, cur.id)
    const row = db.prepare('SELECT * FROM novel_world_entries WHERE id = ?').get(cur.id)
    return { ...row, tags: jsonArr(row.tags_json) }
  })

  app.delete('/api/novels/:id/world/:wid', (req) => {
    db.prepare('DELETE FROM novel_world_entries WHERE id = ? AND novel_id = ?').run(req.params.wid, req.params.id)
    return { ok: true }
  })

  // ---------- 3. 角色档案 CRUD ----------
  app.post('/api/novels/:id/characters', (req, reply) => {
    const b = req.body || {}
    const name = str(b.name, 80)
    if (!name) return reply.code(400).send({ error: '请填写角色姓名' })
    const now = Date.now(), id = randomUUID()
    db.prepare(`INSERT INTO novel_characters (id, novel_id, name, role, archetype, personality, motivation, flaw, catchphrase, appearance, current_state, relationships, notes, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, req.params.id, name, str(b.role, 30) || 'supporting', str(b.archetype, 100), str(b.personality, 600), str(b.motivation, 600), str(b.flaw, 400), str(b.catchphrase, 200), str(b.appearance, 400), str(b.current_state, 600), str(b.relationships, 800), str(b.notes, 2000), int(b.sort_order, 0), now, now)
    db.prepare('UPDATE novels SET updated_at = ? WHERE id = ?').run(now, req.params.id)
    return db.prepare('SELECT * FROM novel_characters WHERE id = ?').get(id)
  })

  app.put('/api/novels/:id/characters/:cid', (req, reply) => {
    const cur = db.prepare('SELECT * FROM novel_characters WHERE id = ? AND novel_id = ?').get(req.params.cid, req.params.id)
    if (!cur) return reply.code(404).send({ error: '角色不存在' })
    const b = req.body || {}, now = Date.now()
    db.prepare(`UPDATE novel_characters SET name = ?, role = ?, archetype = ?, personality = ?, motivation = ?, flaw = ?, catchphrase = ?, appearance = ?, current_state = ?, relationships = ?, notes = ?, updated_at = ? WHERE id = ?`)
      .run(
        str(b.name, 80) || cur.name,
        b.role !== undefined ? str(b.role, 30) : cur.role,
        b.archetype !== undefined ? str(b.archetype, 100) : cur.archetype,
        b.personality !== undefined ? str(b.personality, 600) : cur.personality,
        b.motivation !== undefined ? str(b.motivation, 600) : cur.motivation,
        b.flaw !== undefined ? str(b.flaw, 400) : cur.flaw,
        b.catchphrase !== undefined ? str(b.catchphrase, 200) : cur.catchphrase,
        b.appearance !== undefined ? str(b.appearance, 400) : cur.appearance,
        b.current_state !== undefined ? str(b.current_state, 600) : cur.current_state,
        b.relationships !== undefined ? str(b.relationships, 800) : cur.relationships,
        b.notes !== undefined ? str(b.notes, 2000) : cur.notes,
        now, cur.id,
      )
    return db.prepare('SELECT * FROM novel_characters WHERE id = ?').get(cur.id)
  })

  app.delete('/api/novels/:id/characters/:cid', (req) => {
    db.prepare('DELETE FROM novel_characters WHERE id = ? AND novel_id = ?').run(req.params.cid, req.params.id)
    return { ok: true }
  })

  // ---------- 4. 卷纲 CRUD ----------
  app.post('/api/novels/:id/volumes', (req, reply) => {
    const b = req.body || {}
    const maxRow = db.prepare('SELECT COALESCE(MAX(idx), 0) AS m FROM novel_volumes WHERE novel_id = ?').get(req.params.id)
    const idx = int(b.idx, (maxRow?.m || 0) + 1)
    const title = str(b.title, 120) || `第${idx}卷`
    const now = Date.now(), id = randomUUID()
    db.prepare(`INSERT INTO novel_volumes (id, novel_id, idx, title, summary, arc_goal, emotion_arc, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, req.params.id, idx, title, str(b.summary, 3000), str(b.arc_goal, 600), str(b.emotion_arc, 600), now, now)
    return db.prepare('SELECT * FROM novel_volumes WHERE id = ?').get(id)
  })

  app.put('/api/novels/:id/volumes/:vid', (req, reply) => {
    const cur = db.prepare('SELECT * FROM novel_volumes WHERE id = ? AND novel_id = ?').get(req.params.vid, req.params.id)
    if (!cur) return reply.code(404).send({ error: '卷纲不存在' })
    const b = req.body || {}, now = Date.now()
    db.prepare(`UPDATE novel_volumes SET idx = ?, title = ?, summary = ?, arc_goal = ?, emotion_arc = ?, updated_at = ? WHERE id = ?`)
      .run(b.idx !== undefined ? int(b.idx, cur.idx) : cur.idx, str(b.title, 120) || cur.title, b.summary !== undefined ? str(b.summary, 3000) : cur.summary, b.arc_goal !== undefined ? str(b.arc_goal, 600) : cur.arc_goal, b.emotion_arc !== undefined ? str(b.emotion_arc, 600) : cur.emotion_arc, now, cur.id)
    return db.prepare('SELECT * FROM novel_volumes WHERE id = ?').get(cur.id)
  })

  app.delete('/api/novels/:id/volumes/:vid', (req) => {
    db.prepare('DELETE FROM novel_volumes WHERE id = ? AND novel_id = ?').run(req.params.vid, req.params.id)
    return { ok: true }
  })

  // ---------- 5. 章节 & 检查点 CRUD ----------
  app.post('/api/novels/:id/chapters', (req, reply) => {
    const novel = db.prepare('SELECT * FROM novels WHERE id = ?').get(req.params.id)
    if (!novel) return reply.code(404).send({ error: '小说不存在' })
    const b = req.body || {}
    const maxRow = db.prepare('SELECT COALESCE(MAX(idx), 0) AS m FROM novel_chapters WHERE novel_id = ?').get(novel.id)
    const idx = int(b.idx, (maxRow?.m || 0) + 1)
    const defaultVol = db.prepare('SELECT id FROM novel_volumes WHERE novel_id = ? ORDER BY idx DESC LIMIT 1').get(novel.id)
    const now = Date.now(), id = randomUUID()
    const content = typeof b.content === 'string' ? b.content : ''
    const wordCount = analyzeStats(content).wordCount
    db.prepare(`
      INSERT INTO novel_chapters (id, novel_id, volume_id, idx, title, outline, beats_json, cast_json, hook, target_words, content, summary, word_count, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, novel.id, b.volume_id || defaultVol?.id || null, idx,
      str(b.title, 120) || `第${idx}章`, str(b.outline, 6000),
      JSON.stringify(jsonArr(b.beats)), JSON.stringify(jsonArr(b.cast)),
      str(b.hook, 500), Math.max(500, int(b.target_words, novel.chapter_words || 3000)),
      content, str(b.summary, 1500), wordCount,
      content ? 'draft' : 'outline', now, now,
    )
    db.prepare('UPDATE novels SET updated_at = ? WHERE id = ?').run(now, novel.id)
    const row = db.prepare('SELECT * FROM novel_chapters WHERE id = ?').get(id)
    return { ...row, beats: jsonArr(row.beats_json), cast: jsonArr(row.cast_json) }
  })

  app.get('/api/novels/:id/chapters/:cid', (req, reply) => {
    const row = db.prepare('SELECT * FROM novel_chapters WHERE id = ? AND novel_id = ?').get(req.params.cid, req.params.id)
    if (!row) return reply.code(404).send({ error: '章节不存在' })
    const checkpoints = db.prepare('SELECT id, label, word_count, created_at FROM novel_checkpoints WHERE chapter_id = ? ORDER BY created_at DESC LIMIT 30').all(row.id)
    const ctx = buildChapterContext(db, req.params.id, row.id)
    return {
      chapter: { ...row, beats: jsonArr(row.beats_json), cast: jsonArr(row.cast_json) },
      checkpoints,
      contextPreview: {
        recentChapters: ctx.recentChapters,
        activeCharacters: ctx.activeCharacters.map(c => ({ id: c.id, name: c.name, role: c.role, current_state: c.current_state })),
        activeForeshadowing: ctx.activeForeshadowing,
        hiddenTruths: ctx.hiddenTruths,
      },
    }
  })

  app.put('/api/novels/:id/chapters/:cid', (req, reply) => {
    const cur = db.prepare('SELECT * FROM novel_chapters WHERE id = ? AND novel_id = ?').get(req.params.cid, req.params.id)
    if (!cur) return reply.code(404).send({ error: '章节不存在' })
    const b = req.body || {}, now = Date.now()
    const content = b.content !== undefined ? String(b.content) : cur.content
    const wordCount = analyzeStats(content).wordCount
    let nextStatus = b.status !== undefined ? str(b.status, 30) : cur.status
    if (b.status === undefined && cur.status === 'outline' && wordCount > 0) nextStatus = 'draft'

    db.prepare(`
      UPDATE novel_chapters SET
        volume_id = ?, idx = ?, title = ?, outline = ?, beats_json = ?, cast_json = ?,
        hook = ?, target_words = ?, content = ?, summary = ?, word_count = ?, status = ?, updated_at = ?
      WHERE id = ?
    `).run(
      b.volume_id !== undefined ? b.volume_id : cur.volume_id,
      b.idx !== undefined ? int(b.idx, cur.idx) : cur.idx,
      b.title !== undefined ? (str(b.title, 120) || cur.title) : cur.title,
      b.outline !== undefined ? str(b.outline, 6000) : cur.outline,
      b.beats !== undefined ? JSON.stringify(jsonArr(b.beats)) : cur.beats_json,
      b.cast !== undefined ? JSON.stringify(jsonArr(b.cast)) : cur.cast_json,
      b.hook !== undefined ? str(b.hook, 500) : cur.hook,
      b.target_words !== undefined ? Math.max(500, int(b.target_words, cur.target_words)) : cur.target_words,
      content,
      b.summary !== undefined ? str(b.summary, 1500) : cur.summary,
      wordCount,
      nextStatus,
      now,
      cur.id,
    )
    db.prepare('UPDATE novels SET updated_at = ? WHERE id = ?').run(now, req.params.id)
    const row = db.prepare('SELECT * FROM novel_chapters WHERE id = ?').get(cur.id)
    return { ...row, beats: jsonArr(row.beats_json), cast: jsonArr(row.cast_json) }
  })

  app.delete('/api/novels/:id/chapters/:cid', (req) => {
    db.prepare('DELETE FROM novel_chapters WHERE id = ? AND novel_id = ?').run(req.params.cid, req.params.id)
    return { ok: true }
  })

  app.post('/api/novels/:id/chapters/:cid/checkpoints', (req, reply) => {
    const ch = db.prepare('SELECT * FROM novel_chapters WHERE id = ? AND novel_id = ?').get(req.params.cid, req.params.id)
    if (!ch) return reply.code(404).send({ error: '章节不存在' })
    const b = req.body || {}, now = Date.now(), id = randomUUID()
    const content = typeof b.content === 'string' ? b.content : ch.content
    const wordCount = analyzeStats(content).wordCount
    db.prepare(`INSERT INTO novel_checkpoints (id, chapter_id, novel_id, label, content, word_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, ch.id, ch.novel_id, str(b.label, 80) || '手动快照', content, wordCount, now)
    return db.prepare('SELECT id, label, word_count, created_at FROM novel_checkpoints WHERE id = ?').get(id)
  })

  app.post('/api/novels/:id/chapters/:cid/checkpoints/:cpId/restore', (req, reply) => {
    const ch = db.prepare('SELECT * FROM novel_chapters WHERE id = ? AND novel_id = ?').get(req.params.cid, req.params.id)
    const cp = db.prepare('SELECT * FROM novel_checkpoints WHERE id = ? AND chapter_id = ?').get(req.params.cpId, req.params.cid)
    if (!ch || !cp) return reply.code(404).send({ error: '检查点不存在' })
    const now = Date.now()
    db.transaction(() => {
      // 回滚前自动保护当前正文
      if (ch.content && ch.content !== cp.content) {
        db.prepare(`INSERT INTO novel_checkpoints (id, chapter_id, novel_id, label, content, word_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(randomUUID(), ch.id, ch.novel_id, '回滚前自动备份', ch.content, ch.word_count, now - 1)
      }
      db.prepare('UPDATE novel_chapters SET content = ?, word_count = ?, updated_at = ? WHERE id = ?')
        .run(cp.content, cp.word_count, now, ch.id)
    })()
    const row = db.prepare('SELECT * FROM novel_chapters WHERE id = ?').get(ch.id)
    return { ...row, beats: jsonArr(row.beats_json), cast: jsonArr(row.cast_json) }
  })

  // ---------- 6. 伏笔账 & 双时间线 CRUD ----------
  app.post('/api/novels/:id/foreshadowing', (req, reply) => {
    const b = req.body || {}
    const title = str(b.title, 160)
    if (!title) return reply.code(400).send({ error: '请填写伏笔标题' })
    const count = db.prepare('SELECT COUNT(*) AS c FROM novel_foreshadowing WHERE novel_id = ?').get(req.params.id)?.c || 0
    const code = str(b.code, 20) || `F${String(count + 1).padStart(3, '0')}`
    const now = Date.now(), id = randomUUID()
    db.prepare(`INSERT INTO novel_foreshadowing (id, novel_id, code, title, detail, status, importance, planted_chapter, target_chapter, resolved_chapter, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, req.params.id, code, title, str(b.detail, 1200), str(b.status, 20) || 'open', str(b.importance, 20) || 'medium', int(b.planted_chapter, 1), b.target_chapter ? int(b.target_chapter, null) : null, b.resolved_chapter ? int(b.resolved_chapter, null) : null, str(b.notes, 800), now, now)
    return db.prepare('SELECT * FROM novel_foreshadowing WHERE id = ?').get(id)
  })

  app.put('/api/novels/:id/foreshadowing/:fid', (req, reply) => {
    const cur = db.prepare('SELECT * FROM novel_foreshadowing WHERE id = ? AND novel_id = ?').get(req.params.fid, req.params.id)
    if (!cur) return reply.code(404).send({ error: '伏笔不存在' })
    const b = req.body || {}, now = Date.now()
    db.prepare(`UPDATE novel_foreshadowing SET title = ?, detail = ?, status = ?, importance = ?, planted_chapter = ?, target_chapter = ?, resolved_chapter = ?, notes = ?, updated_at = ? WHERE id = ?`)
      .run(
        str(b.title, 160) || cur.title,
        b.detail !== undefined ? str(b.detail, 1200) : cur.detail,
        b.status !== undefined ? str(b.status, 20) : cur.status,
        b.importance !== undefined ? str(b.importance, 20) : cur.importance,
        b.planted_chapter !== undefined ? int(b.planted_chapter, cur.planted_chapter) : cur.planted_chapter,
        b.target_chapter !== undefined ? (b.target_chapter ? int(b.target_chapter, null) : null) : cur.target_chapter,
        b.resolved_chapter !== undefined ? (b.resolved_chapter ? int(b.resolved_chapter, null) : null) : cur.resolved_chapter,
        b.notes !== undefined ? str(b.notes, 800) : cur.notes,
        now, cur.id,
      )
    return db.prepare('SELECT * FROM novel_foreshadowing WHERE id = ?').get(cur.id)
  })

  app.delete('/api/novels/:id/foreshadowing/:fid', (req) => {
    db.prepare('DELETE FROM novel_foreshadowing WHERE id = ? AND novel_id = ?').run(req.params.fid, req.params.id)
    return { ok: true }
  })

  app.post('/api/novels/:id/timelines', (req, reply) => {
    const b = req.body || {}
    const title = str(b.title, 160)
    if (!title) return reply.code(400).send({ error: '请填写事件标题' })
    const layer = b.layer === 'author_truth' ? 'author_truth' : 'reader_known'
    const now = Date.now(), id = randomUUID()
    db.prepare(`INSERT INTO novel_timelines (id, novel_id, layer, chapter_idx, story_time, title, detail, revealed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, req.params.id, layer, int(b.chapter_idx, 1), str(b.story_time, 100), title, str(b.detail, 1500), b.revealed ? 1 : 0, now, now)
    return db.prepare('SELECT * FROM novel_timelines WHERE id = ?').get(id)
  })

  app.put('/api/novels/:id/timelines/:tid', (req, reply) => {
    const cur = db.prepare('SELECT * FROM novel_timelines WHERE id = ? AND novel_id = ?').get(req.params.tid, req.params.id)
    if (!cur) return reply.code(404).send({ error: '时间线条目不存在' })
    const b = req.body || {}, now = Date.now()
    db.prepare(`UPDATE novel_timelines SET layer = ?, chapter_idx = ?, story_time = ?, title = ?, detail = ?, revealed = ?, updated_at = ? WHERE id = ?`)
      .run(
        b.layer === 'author_truth' || b.layer === 'reader_known' ? b.layer : cur.layer,
        b.chapter_idx !== undefined ? int(b.chapter_idx, cur.chapter_idx) : cur.chapter_idx,
        b.story_time !== undefined ? str(b.story_time, 100) : cur.story_time,
        str(b.title, 160) || cur.title,
        b.detail !== undefined ? str(b.detail, 1500) : cur.detail,
        b.revealed !== undefined ? (b.revealed ? 1 : 0) : cur.revealed,
        now, cur.id,
      )
    return db.prepare('SELECT * FROM novel_timelines WHERE id = ?').get(cur.id)
  })

  app.delete('/api/novels/:id/timelines/:tid', (req) => {
    db.prepare('DELETE FROM novel_timelines WHERE id = ? AND novel_id = ?').run(req.params.tid, req.params.id)
    return { ok: true }
  })

  // ---------- 7. 确定性去 AI 味质量检查 & 标点规范化 ----------
  app.post('/api/novels/quality/check', (req) => {
    const text = String(req.body?.text || '')
    const mode = req.body?.mode === 'short' ? 'short' : 'long'
    return runQualityCheck(text, { mode })
  })

  app.post('/api/novels/quality/normalize', (req) => {
    return normalizePunctuation(String(req.body?.text || ''))
  })

  // ---------- 7.5 全书机械审读报告（节奏突变 / 人物断档 / 口头禅落实 / 重复短语 / 引号配对） ----------
  app.get('/api/novels/:id/report', (req, reply) => {
    const novel = db.prepare('SELECT * FROM novels WHERE id = ?').get(req.params.id)
    if (!novel) return reply.code(404).send({ error: '小说不存在' })
    const chapters = db.prepare('SELECT * FROM novel_chapters WHERE novel_id = ? ORDER BY idx ASC').all(novel.id)
    const characters = db.prepare('SELECT * FROM novel_characters WHERE novel_id = ? ORDER BY sort_order ASC').all(novel.id)
    const foreshadowing = db.prepare('SELECT * FROM novel_foreshadowing WHERE novel_id = ? ORDER BY planted_chapter ASC').all(novel.id)
    return runBookAudit({ novel, chapters, characters, foreshadowing })
  })

  // ---------- 8. AI 向导开书（书名候选 + 初始设定集/大纲/前3章细纲） ----------
  app.post('/api/novels/ai/wizard', async (req, reply) => {
    let config
    try { config = cleanConfig(req.body?.config) }
    catch (error) { return reply.code(error.statusCode || 400).send({ error: error.message }) }
    const b = req.body || {}
    const step = b.step === 'bible' ? 'bible' : 'titles'
    try {
      if (step === 'titles') {
        const result = await callJsonLlm(fetchImpl, config, [
          { role: 'system', content: '你是顶级中文网文与出版小说策划编辑。根据作者的创意，输出严格 JSON：{"titles":[{"title":"书名","subtitle":"一句话卖点","hook":"核心爽点/悬念"}]}，给 4 个差异化强、有网感或文学张力的候选书名。' },
          { role: 'user', content: `题材：${str(b.genre, 60) || '都市/悬疑'}\n目标平台：${str(b.platform, 40) || '起点'}\n核心想法：${str(b.premise, 1500)}\n基调与视角：${str(b.tone, 120)} / ${str(b.pov, 60)}` },
        ], { temperature: 0.85 })
        return { titles: Array.isArray(result.titles) ? result.titles.slice(0, 4) : [] }
      }

      const result = await callJsonLlm(fetchImpl, config, [
        {
          role: 'system',
          content: `你是顶级长篇小说架构师。请根据作者提供的书名和设定，一次性生成开书初始设定包，输出严格 JSON：
{
  "world_summary": "200字以内世界观总览",
  "outline": "全书主线总纲（分3-4阶段）",
  "style_rules": "本书文风约束（3-5条具体写法规则）",
  "worldEntries": [{"category":"worldview|faction|location|system","title":"条目名","summary":"一句话概述","content":"详细设定"}],
  "characters": [{"name":"角色名","role":"protagonist|antagonist|supporting","archetype":"定位","personality":"性格","motivation":"核心动机","flaw":"致命缺陷","catchphrase":"口头禅","current_state":"开局状态"}],
  "initialVolume": {"title":"第一卷名","summary":"本卷主线","arc_goal":"本卷核心目标","emotion_arc":"情绪起伏"},
  "chapters": [{"idx":1,"title":"第一章名","outline":"详细章纲","beats":["情节点1","情节点2","情节点3"],"cast":["出场角色名"],"hook":"章尾悬念钩子"}]
}
要求：worldEntries 3-4 条，characters 3-4 人，chapters 生成前 3 章（黄金三章）。`,
        },
        {
          role: 'user',
          content: `书名：《${str(b.title, 100)}》\n题材：${str(b.genre, 60)}\n平台：${str(b.platform, 40)}\n视角：${str(b.pov, 60)}\n基调：${str(b.tone, 120)}\n单章目标字数：${int(b.chapter_words, 3000)}\n核心创意：${str(b.premise, 2000)}`,
        },
      ], { temperature: 0.75, timeoutMs: 120000 })
      return result
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: error.message || 'AI 策划生成失败' })
    }
  })

  // ---------- 9. AI 流式创作（细纲 / 正文 / 续写 / 扩写 / 去AI味） ----------
  app.post('/api/novels/:id/ai/stream', { bodyLimit: 512 * 1024 }, async (req, reply) => {
    let config, ctx, payload
    try {
      config = cleanConfig(req.body?.config)
      const mode = ['outline', 'write', 'continue', 'expand', 'deslop'].includes(req.body?.mode) ? req.body.mode : 'write'
      ctx = buildChapterContext(db, req.params.id, req.body?.chapterId)
      payload = buildStreamMessages(mode, ctx, {
        instruction: str(req.body?.instruction, 1000),
        selection: typeof req.body?.selection === 'string' ? req.body.selection.slice(0, 30000) : '',
        findings: Array.isArray(req.body?.findings) ? req.body.findings.slice(0, 30) : [],
      })
    } catch (error) {
      return reply.code(error.statusCode || 400).send({ error: error.message })
    }

    const controller = new AbortController()
    let timer = setTimeout(() => controller.abort(), connectTimeout)
    const refresh = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), idleTimeout) }
    reply.raw.on('close', () => { if (!reply.raw.writableEnded) controller.abort() })

    let upstream
    try {
      upstream = await fetchImpl(config.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({ model: config.model, messages: payload.messages, stream: true, temperature: payload.temperature }),
        signal: controller.signal,
      })
    } catch {
      clearTimeout(timer)
      return reply.code(502).send({ error: controller.signal.aborted ? '连接模型超时' : '无法连接模型服务，请检查模型配置' })
    }
    if (!upstream.ok) {
      clearTimeout(timer)
      const err = await upstreamError(upstream)
      return reply.code(err.statusCode).send({ error: err.message })
    }

    refresh()
    reply.hijack()
    reply.raw.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' })
    const send = ev => { if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.write(JSON.stringify(ev) + '\n') }
    try {
      let any = false
      for await (const delta of readDeltas(upstream.body, { onChunk: refresh })) { any = true; send({ delta }) }
      if (!any) send({ error: '模型未返回任何文本' })
      else send({ done: true })
    } catch (err) {
      send({ error: controller.signal.aborted ? '模型生成超时' : err.message || '生成中断' })
    } finally {
      clearTimeout(timer)
      if (!reply.raw.writableEnded) reply.raw.end()
    }
  })

  // ---------- 10. 章节一键入账（Chapter Commit：自动提取摘要/更新角色状态/推进伏笔/写入双时间线） ----------
  app.post('/api/novels/:id/chapters/:cid/commit', async (req, reply) => {
    let config
    try { config = cleanConfig(req.body?.config) }
    catch (error) { return reply.code(error.statusCode || 400).send({ error: error.message }) }

    const ch = db.prepare('SELECT * FROM novel_chapters WHERE id = ? AND novel_id = ?').get(req.params.cid, req.params.id)
    if (!ch) return reply.code(404).send({ error: '章节不存在' })
    if (!ch.content || ch.content.trim().length < 50) return reply.code(400).send({ error: '章节正文太短，无法执行入账提取' })

    const chars = db.prepare('SELECT id, name, current_state FROM novel_characters WHERE novel_id = ?').all(ch.novel_id)
    const openFs = db.prepare("SELECT id, code, title, status FROM novel_foreshadowing WHERE novel_id = ? AND status IN ('open','advance')").all(ch.novel_id)

    try {
      const extracted = await callJsonLlm(fetchImpl, config, [
        {
          role: 'system',
          content: `你是长篇小说连载一致性审计员。请阅读本章正文，提取影响后续连载的结构化事实变更，输出严格 JSON：
{
  "summary": "120-200字本章滚动摘要（只写客观发生的事件与结果）",
  "hook": "本章结尾留下的悬念或下一章承接点",
  "characterUpdates": [{"name": "角色名", "current_state": "本章结束后的最新位置/伤势/心理/持有物状态"}],
  "newForeshadowing": [{"title": "新埋伏笔标题", "detail": "伏笔细节", "importance": "high|medium|low"}],
  "foreshadowingUpdates": [{"code": "已有伏笔编号如F001", "status": "advance|resolve", "note": "推进或回收说明"}],
  "readerKnownEvents": [{"story_time": "故事内时间", "title": "读者已知事件", "detail": "简要经过"}],
  "authorTruthCandidates": [{"title": "未公开真相候选", "detail": "仅供作者掌握的幕后真相"}]
}
没有变更的数组返回空数组 []。`,
        },
        {
          role: 'user',
          content: `当前章节：第${ch.idx}章《${ch.title}》\n已有角色：${chars.map(c => `${c.name}(${c.current_state || '无'})`).join('、') || '无'}\n当前活跃伏笔：${openFs.map(f => `${f.code}:${f.title}`).join('；') || '无'}\n\n【本章正文】\n${ch.content.slice(0, 16000)}`,
        },
      ], { temperature: 0.3, timeoutMs: 90000 })

      const now = Date.now()
      const applied = { characterUpdates: 0, newForeshadowing: 0, foreshadowingUpdates: 0, timelineEvents: 0 }

      db.transaction(() => {
        // 1. 保存定稿检查点 & 更新章节摘要与状态
        db.prepare(`INSERT INTO novel_checkpoints (id, chapter_id, novel_id, label, content, word_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(randomUUID(), ch.id, ch.novel_id, `第${ch.idx}章入账定稿`, ch.content, ch.word_count, now)

        db.prepare('UPDATE novel_chapters SET summary = ?, hook = ?, status = ?, committed_at = ?, updated_at = ? WHERE id = ?')
          .run(str(extracted.summary, 1500) || ch.summary, str(extracted.hook, 500) || ch.hook, 'committed', now, now, ch.id)

        // 2. 回写角色当前状态
        for (const u of jsonArr(extracted.characterUpdates)) {
          const name = str(u?.name, 80), state = str(u?.current_state, 600)
          if (!name || !state) continue
          const found = chars.find(c => c.name === name)
          if (found) {
            db.prepare('UPDATE novel_characters SET current_state = ?, updated_at = ? WHERE id = ?').run(state, now, found.id)
            applied.characterUpdates++
          }
        }

        // 3. 新增伏笔
        let fsCount = db.prepare('SELECT COUNT(*) AS c FROM novel_foreshadowing WHERE novel_id = ?').get(ch.novel_id)?.c || 0
        for (const nf of jsonArr(extracted.newForeshadowing)) {
          const title = str(nf?.title, 160)
          if (!title) continue
          fsCount++
          db.prepare(`INSERT INTO novel_foreshadowing (id, novel_id, code, title, detail, status, importance, planted_chapter, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`)
            .run(randomUUID(), ch.novel_id, `F${String(fsCount).padStart(3, '0')}`, title, str(nf.detail, 1000), ['high', 'medium', 'low'].includes(nf.importance) ? nf.importance : 'medium', ch.idx, now, now)
          applied.newForeshadowing++
        }

        // 4. 更新已有伏笔状态
        for (const fu of jsonArr(extracted.foreshadowingUpdates)) {
          const code = str(fu?.code, 20)
          const target = openFs.find(f => f.code === code)
          if (!target) continue
          const st = fu.status === 'resolve' ? 'resolve' : 'advance'
          db.prepare('UPDATE novel_foreshadowing SET status = ?, resolved_chapter = ?, notes = ?, updated_at = ? WHERE id = ?')
            .run(st, st === 'resolve' ? ch.idx : null, str(fu.note, 500), now, target.id)
          applied.foreshadowingUpdates++
        }

        // 5. 写入双时间线
        for (const ev of jsonArr(extracted.readerKnownEvents)) {
          const title = str(ev?.title, 160)
          if (!title) continue
          db.prepare(`INSERT INTO novel_timelines (id, novel_id, layer, chapter_idx, story_time, title, detail, revealed, created_at, updated_at) VALUES (?, ?, 'reader_known', ?, ?, ?, ?, 1, ?, ?)`)
            .run(randomUUID(), ch.novel_id, ch.idx, str(ev.story_time, 100), title, str(ev.detail, 1200), now, now)
          applied.timelineEvents++
        }
        for (const ev of jsonArr(extracted.authorTruthCandidates)) {
          const title = str(ev?.title, 160)
          if (!title) continue
          db.prepare(`INSERT INTO novel_timelines (id, novel_id, layer, chapter_idx, story_time, title, detail, revealed, created_at, updated_at) VALUES (?, ?, 'author_truth', ?, '', ?, ?, 0, ?, ?)`)
            .run(randomUUID(), ch.novel_id, ch.idx, title, str(ev.detail, 1200), now, now)
          applied.timelineEvents++
        }
      })()

      return { ok: true, summary: extracted.summary, hook: extracted.hook, applied }
    } catch (error) {
      return reply.code(error.statusCode || 502).send({ error: error.message || '章节入账提取失败' })
    }
  })

  // ---------- 11. 整书导出（TXT / Markdown 完整工程） ----------
  app.get('/api/novels/:id/export', (req, reply) => {
    const novel = db.prepare('SELECT * FROM novels WHERE id = ?').get(req.params.id)
    if (!novel) return reply.code(404).send({ error: '小说不存在' })
    const format = req.query?.format === 'md' ? 'md' : 'txt'
    const chapters = db.prepare('SELECT * FROM novel_chapters WHERE novel_id = ? ORDER BY idx ASC').all(novel.id)
    const safeName = encodeURIComponent(`${novel.title}.${format}`)

    if (format === 'txt') {
      const parts = [`《${novel.title}》`, novel.subtitle ? novel.subtitle : '', '']
      for (const ch of chapters) {
        parts.push(`第${ch.idx}章 ${ch.title}`)
        parts.push('')
        parts.push(ch.content || '（尚未撰写正文）')
        parts.push('\n')
      }
      reply.header('Content-Type', 'text/plain; charset=utf-8')
      reply.header('Content-Disposition', `attachment; filename*=UTF-8''${safeName}`)
      return parts.join('\n')
    }

    // Markdown 完整作品圣经 + 正文
    const world = db.prepare('SELECT * FROM novel_world_entries WHERE novel_id = ? ORDER BY sort_order ASC').all(novel.id)
    const chars = db.prepare('SELECT * FROM novel_characters WHERE novel_id = ? ORDER BY sort_order ASC').all(novel.id)
    const fs = db.prepare('SELECT * FROM novel_foreshadowing WHERE novel_id = ? ORDER BY planted_chapter ASC').all(novel.id)
    const md = [
      `# 《${novel.title}》`,
      novel.subtitle ? `> ${novel.subtitle}` : '',
      `- 题材：${novel.genre || '未设定'} ｜ 平台：${novel.platform} ｜ 视角：${novel.pov}`,
      '',
      novel.premise ? `## 核心梗\n\n${novel.premise}\n` : '',
      novel.world_summary ? `## 世界观总览\n\n${novel.world_summary}\n` : '',
      novel.outline ? `## 全书总纲\n\n${novel.outline}\n` : '',
      world.length ? `## 设定集\n\n${world.map(w => `### [${w.category}] ${w.title}\n\n${w.content || w.summary}`).join('\n\n')}\n` : '',
      chars.length ? `## 人物档案\n\n${chars.map(c => `### ${c.name}（${c.role}）\n- 性格：${c.personality}\n- 动机：${c.motivation}\n- 缺陷：${c.flaw}\n- 当前状态：${c.current_state}`).join('\n\n')}\n` : '',
      fs.length ? `## 伏笔账\n\n${fs.map(f => `- **${f.code}** [${f.status}/${f.importance}] ${f.title}（第${f.planted_chapter}章）：${f.detail}`).join('\n')}\n` : '',
      '## 正文',
      ...chapters.map(ch => `\n### 第${ch.idx}章 ${ch.title}\n\n${ch.content || '（尚未撰写正文）'}`),
    ].filter(Boolean).join('\n')

    reply.header('Content-Type', 'text/markdown; charset=utf-8')
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${safeName}`)
    return md
  })
}
