// 确定性小说质量检查、去 AI 味扫描与标点规范化引擎
// 规则融合自 MIT 开源项目 zenstory-ai/oh-story-claudecode 与 alonegg/novel-suite，按本工作台重写为纯 ESM 模块。

const QUOTE_SPAN_RE = /「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"|【[^】]*】/g

function stripQuotes(line) {
  return line.replace(QUOTE_SPAN_RE, ' ')
}

function visibleLen(text) {
  return String(text || '').replace(/\s+/g, '').length
}

function countChineseAndWords(text) {
  const cleaned = String(text || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^#{1,6}\s+.*$/gm, '')
    .replace(/\s+/g, '')
  return cleaned.length
}

/**
 * 统计文本画像：字数、段落数、段落长度变异系数（CV）、对话占比
 */
export function analyzeStats(text) {
  const raw = String(text || '').replace(/\r\n?/g, '\n')
  const wordCount = countChineseAndWords(raw)
  const paragraphs = raw
    .split(/\n+/)
    .map(s => s.trim())
    .filter(s => s && !/^<!--/.test(s) && !/^#{1,6}\s/.test(s))

  const lens = paragraphs.map(p => visibleLen(p))
  const avgParagraph = lens.length ? Math.round(lens.reduce((a, b) => a + b, 0) / lens.length) : 0

  let paragraphCV = null
  if (lens.length >= 4 && avgParagraph > 0) {
    const mean = lens.reduce((a, b) => a + b, 0) / lens.length
    const variance = lens.reduce((acc, n) => acc + (n - mean) ** 2, 0) / lens.length
    paragraphCV = Number((Math.sqrt(variance) / mean).toFixed(2))
  }

  let dialogueChars = 0
  for (const m of raw.matchAll(QUOTE_SPAN_RE)) dialogueChars += visibleLen(m[0])
  const dialogueRatio = wordCount > 0 ? Math.min(100, Math.round((dialogueChars / wordCount) * 100)) : 0

  return {
    wordCount,
    paragraphCount: paragraphs.length,
    avgParagraph,
    paragraphCV,
    dialogueRatio,
  }
}

const PLACEHOLDER_PATTERNS = [
  { re: /作为(一个)?(AI|人工智能|大?语言模型|智能助手|聊天助手)(?:语言模型|大?模型|助手|机器人)?(?=[，,。、；;：:！!？?\s）)」』"】]|我|无法|不能|没法|$)/, label: '元信息泄漏（AI 自指）', hard: false },
  { re: /\uFFFD/, label: '乱码（替换字符）', hard: true },
  { re: /^(Sure|Certainly|Here'?s|As an AI|I (?:cannot|can't|am unable|apologize))/i, label: '英文 AI 腔泄漏', hard: true },
  { re: /[（(](此处|以下|这里|下文|后续)?\s*(省略|略)(去|过)?[^）)]{0,10}[）)]/, label: '占位符（括号省略）', hard: true },
  { re: /(未完待续|TODO|占位符|placeholder)/i, label: '未完成占位符', hard: true },
  { re: /我(无法|不能)(继续(写|创作|生成|下去)|生成(内容|文本|正文)?|创作|续写|完成(这个|本)?(章|篇|创作|请求))/, label: '模型拒绝语泄漏', hard: false },
]

const META_TIER1_RE = /细纲|(?<!剧)情节点|卷纲|功能标签|目标情绪|字数目标|字数口径|章首钩子|章尾钩子|这章不能说破|本章禁止提前释放|排纲笔记/
const VALID_ENDING_RE = /[。！？!?…」』”"）)】\]—~～]$/

/**
 * 退化与硬错误扫描（复读、断章、占位/AI自指、工程词漏入正文）
 */
export function checkDegeneration(text) {
  const findings = []
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n')
  const bodyLines = []

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    const trimmed = lines[i].trim()
    if (!trimmed || /^#{1,6}\s/.test(trimmed) || /^<!--/.test(trimmed)) continue
    bodyLines.push({ lineNo, text: trimmed })

    const narration = stripQuotes(trimmed)
    for (const p of PLACEHOLDER_PATTERNS) {
      const target = p.hard ? trimmed : narration
      const m = target.match(p.re)
      if (m) {
        findings.push({
          line: lineNo,
          severity: 'blocking',
          type: 'placeholder',
          label: p.label,
          excerpt: m[0].slice(0, 36),
          hint: '删除元信息或占位符，补全真实场景描写',
        })
      }
    }

    const meta = narration.match(META_TIER1_RE)
    if (meta) {
      findings.push({
        line: lineNo,
        severity: 'blocking',
        type: 'meta-leak',
        label: '大纲工程词漏入正文',
        excerpt: trimmed.slice(0, 40),
        hint: `正文中出现了「${meta[0]}」，应删除或改写为故事内自然叙述`,
      })
    }
  }

  // 紧邻整行重复
  for (let i = 1; i < bodyLines.length; i++) {
    if (bodyLines[i].text === bodyLines[i - 1].text && visibleLen(bodyLines[i].text) >= 8) {
      findings.push({
        line: bodyLines[i].lineNo,
        severity: 'blocking',
        type: 'repetition',
        label: '相邻段落完全复读',
        excerpt: bodyLines[i].text.slice(0, 36),
        hint: '删除重复段落并检查是否发生模型打转',
      })
    }
  }

  // 长句重复 >= 3 次
  const sentenceCounts = new Map()
  for (const row of bodyLines) {
    const parts = stripQuotes(row.text).split(/[。！？!?]+/)
    for (const part of parts) {
      const s = part.trim()
      if (visibleLen(s) < 12) continue
      const entry = sentenceCounts.get(s) || { count: 0, line: row.lineNo }
      entry.count += 1
      sentenceCounts.set(s, entry)
    }
  }
  for (const [sentence, info] of sentenceCounts) {
    if (info.count >= 3) {
      findings.push({
        line: info.line,
        severity: 'blocking',
        type: 'repetition',
        label: `长句复读（出现 ${info.count} 次）`,
        excerpt: sentence.slice(0, 36),
        hint: '删除机械复读，改用新动作或推进信息',
      })
    }
  }

  // 半截断章检查
  const last = bodyLines.at(-1)
  if (last && visibleLen(last.text) >= 12 && !VALID_ENDING_RE.test(last.text)) {
    findings.push({
      line: last.lineNo,
      severity: 'blocking',
      type: 'truncation',
      label: '疑似半截断章',
      excerpt: last.text.slice(-32),
      hint: '结尾缺少句号/引号等收尾标点，可能被截断，建议续写收束',
    })
  }

  return findings
}

const CLICHE_RE = /仿佛|犹如|宛若|如同|一丝|一抹|些许|几分|隐约|深吸一口气|缓缓|微微|轻轻|淡淡|眼中闪过|嘴角勾起|眸光微微一闪|指节泛白|目光锐利|眼神锐利|心中涌起一股|心头一震|心中一动|心下了然|心中暗道|心中一凛|不容置疑|不容置喙|不易察觉|显而易见|毫无疑问|不可否认|语气平静无波|平静无波|声音平直|听不出情绪|不知何时|唾手可得|无声翻涌|难以言说|散发着一股|冰冷的光|格外刺眼|深邃而冰冷/g

const STOCK_REACTION_RE = /(?:指尖|指腹|手指|指节|手背|掌心|拳头|袖口|衣角|下唇|嘴唇|唇角|嘴角|眉头|眼底|眸光|目光|视线|肩膀|呼吸)[^。！？!?\n]{0,14}(?:轻轻|微微|缓缓|不自觉|下意识|攥紧|握紧|收紧|泛白|发白|摩挲|抿紧|移开|垂下|一颤|颤了?一下|顿了?一下)|(?:喉结|喉头|喉咙)[^。！？!?\n]{0,8}(?:滚|动|紧|堵|发涩)|(?:眼眶|眼圈)[^。！？!?\n]{0,6}(?:发红|红了|发热|发酸)|(?:胸口|心口)[^。！？!?\n]{0,14}(?:像|仿佛|如同)[^。！？!?\n]{0,12}(?:撞|锤|压|堵)/g

const NOT_IS_RE = /不是[^，。！？；\n]{1,24}[，,；]\s*而是[^，。！？；\n]{1,28}/g
const NEGATION_PARADE_RE = /(?:没有|没)[^，。！？；\n]{1,12}[，,]\s*(?:没有|没)[^，。！？；\n]{1,12}/g
const VOICE_CONTRAST_RE = /(?:声音|嗓音|语气)[^，。！？\n]{0,6}(?:不大|不高|很轻|轻描淡写)[^。！？\n]{0,6}[，,]\s*却/g
const TRAILER_END_RE = /(?:才刚刚开始|没人知道|命运的齿轮|这一夜注定|这一切都结束了|风暴正在酝酿|真正的较量)/g
const ABSTRACT_SUMMARY_RE = /这一刻[，,]?[^\n。！？!?]{0,20}(?:终于|才)(?:明白|意识到)|从这一刻开始|(?:命运|宿命)[^\n。！？!?]{0,20}(?:齿轮|棋局|安排)|前所未有的(?:决意|清醒|勇气|力量|平静|信念)/g

/**
 * AI 腔高频句式与风格密度扫描
 */
export function checkAiPatterns(text, { mode = 'long' } = {}) {
  const findings = []
  const raw = String(text || '').replace(/\r\n?/g, '\n')
  const lines = raw.split('\n')
  const stats = analyzeStats(raw)
  const kilo = Math.max(0.5, stats.wordCount / 1000)

  const longParaLimit = mode === 'short' ? 120 : 220
  let emDashHits = []
  let clicheHits = []
  let reactionHits = []
  let notIsHits = []
  let abstractHits = []

  const nonEmptyIndices = []
  lines.forEach((l, idx) => { if (l.trim() && !/^#{1,6}\s/.test(l.trim())) nonEmptyIndices.push(idx) })
  const tailStartIdx = nonEmptyIndices.length > 5 ? nonEmptyIndices[nonEmptyIndices.length - 5] : 0

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    const trimmed = lines[i].trim()
    if (!trimmed || /^#{1,6}\s/.test(trimmed) || /^<!--/.test(trimmed)) continue

    const narration = stripQuotes(trimmed)

    // 1. 不是……而是……
    for (const m of narration.matchAll(NOT_IS_RE)) notIsHits.push({ line: lineNo, excerpt: m[0] })

    // 2. 否定排比
    for (const m of narration.matchAll(NEGATION_PARADE_RE)) {
      findings.push({
        line: lineNo,
        severity: 'advisory',
        type: 'negation-parade',
        label: '否定排比腔',
        excerpt: m[0].slice(0, 36),
        hint: '直接写出实际发生了什么，去掉连续否定铺垫',
      })
    }

    // 3. 音量反差腔
    for (const m of narration.matchAll(VOICE_CONTRAST_RE)) {
      findings.push({
        line: lineNo,
        severity: 'review_required',
        type: 'voice-contrast',
        label: '音量反差模板腔',
        excerpt: m[0].slice(0, 36),
        hint: '删掉“声音不大，却……”，用旁人反应体现压迫感',
      })
    }

    // 4. 文末预告片式收尾
    if (i >= tailStartIdx) {
      for (const m of narration.matchAll(TRAILER_END_RE)) {
        findings.push({
          line: lineNo,
          severity: 'review_required',
          type: 'trailer-ending',
          label: '预告片式总结收尾',
          excerpt: trimmed.slice(0, 40),
          hint: '用具体动作、对话或悬念画面收尾，不要替读者总结',
        })
      }
    }

    // 5. 破折号计数（仅统计引号外叙述）
    for (const m of narration.matchAll(/——/g)) emDashHits.push({ line: lineNo, excerpt: trimmed.slice(0, 36) })

    // 6. 套词与套式反应与抽象总结
    for (const m of narration.matchAll(CLICHE_RE)) clicheHits.push({ line: lineNo, word: m[0] })
    for (const m of narration.matchAll(STOCK_REACTION_RE)) reactionHits.push({ line: lineNo, excerpt: m[0] })
    for (const m of narration.matchAll(ABSTRACT_SUMMARY_RE)) abstractHits.push({ line: lineNo, excerpt: m[0] })

    // 7. 长段落提醒
    if (visibleLen(trimmed) > longParaLimit) {
      findings.push({
        line: lineNo,
        severity: 'advisory',
        type: 'long-paragraph',
        label: `段落过长（${visibleLen(trimmed)} 字）`,
        excerpt: trimmed.slice(0, 34) + '…',
        hint: `建议按镜头或动作切分段落（推荐 ≤ ${longParaLimit} 字）`,
      })
    }
  }

  // 聚合高密度指标
  if (notIsHits.length >= 2) {
    findings.push({
      line: notIsHits[0].line,
      severity: notIsHits.length >= 3 ? 'review_required' : 'advisory',
      type: 'not-is-comparison',
      label: `「不是…而是…」句式偏多（${notIsHits.length} 处）`,
      excerpt: notIsHits[0].excerpt.slice(0, 38),
      hint: '删掉前半句否定铺垫，直接写出肯定判断或具体画面',
    })
  }

  if (emDashHits.length >= 4 && emDashHits.length / kilo >= 1.5) {
    findings.push({
      line: emDashHits[0].line,
      severity: emDashHits.length >= 8 ? 'review_required' : 'advisory',
      type: 'em-dash',
      label: `叙述破折号偏密（${emDashHits.length} 处）`,
      excerpt: emDashHits[0].excerpt,
      hint: '多数破折号可改用句号、逗号或直接拆句',
    })
  }

  if (clicheHits.length >= 6 && clicheHits.length / kilo >= 6) {
    const topWords = [...new Set(clicheHits.map(x => x.word))].slice(0, 6).join(' / ')
    findings.push({
      line: clicheHits[0].line,
      severity: clicheHits.length / kilo >= 11 ? 'review_required' : 'advisory',
      type: 'cliche-density',
      label: `AI 高频套词偏密（${clicheHits.length} 处）`,
      excerpt: topWords,
      hint: '删去空泛修饰词，换成具体感官细节或白话动作',
    })
  }

  if (reactionHits.length >= 4 && reactionHits.length / kilo >= 1.5) {
    findings.push({
      line: reactionHits[0].line,
      severity: 'advisory',
      type: 'stock-reaction',
      label: `套式微动作聚集（${reactionHits.length} 处）`,
      excerpt: reactionHits[0].excerpt.slice(0, 36),
      hint: '减少“指尖微颤/喉结滚动/眼眶发红”等模板反应，改用角色个性化的物理动作',
    })
  }

  if (abstractHits.length >= 2) {
    findings.push({
      line: abstractHits[0].line,
      severity: 'review_required',
      type: 'abstract-summary',
      label: `抽象拔高总结（${abstractHits.length} 处）`,
      excerpt: abstractHits[0].excerpt.slice(0, 36),
      hint: '把“这一刻终于明白/命运棋局”改回人物当下的决定或对话',
    })
  }

  if (stats.paragraphCV !== null && stats.paragraphCV < 0.18 && stats.paragraphCount >= 6) {
    findings.push({
      line: 1,
      severity: 'advisory',
      type: 'uniform-rhythm',
      label: `段落长度过于均匀（变异系数 ${stats.paragraphCV}）`,
      excerpt: `共 ${stats.paragraphCount} 段，均长 ${stats.avgParagraph} 字`,
      hint: '机械等长段落是典型 AI 节奏指纹，建议穿插短句段与画面展开段',
    })
  }

  return findings
}

/**
 * 综合质量检查入口
 */
export function runQualityCheck(text, options = {}) {
  const stats = analyzeStats(text)
  const degeneration = checkDegeneration(text)
  const patterns = checkAiPatterns(text, options)
  const findings = [...degeneration, ...patterns].sort((a, b) => a.line - b.line)

  let penalty = 0
  for (const f of findings) {
    if (f.severity === 'blocking') penalty += 20
    else if (f.severity === 'review_required') penalty += 8
    else penalty += 3
  }
  const score = Math.max(0, 100 - penalty)
  const summary = {
    blocking: findings.filter(f => f.severity === 'blocking').length,
    reviewRequired: findings.filter(f => f.severity === 'review_required').length,
    advisory: findings.filter(f => f.severity === 'advisory').length,
  }

  return { score, stats, summary, findings }
}

/**
 * 确定性中文标点规范化（省略号、破折号、多余分隔线与空行）
 */
export function normalizePunctuation(text) {
  const raw = String(text || '').replace(/\r\n?/g, '\n')
  let changes = 0
  const lines = raw.split('\n')
  const out = []

  for (const line of lines) {
    const trimmed = line.trim()
    // 移除正文里误插的 Markdown 分隔线
    if (/^[-*_]{3,}$/.test(trimmed)) {
      changes++
      continue
    }
    let next = line
    // 统一省略号为标准 ……
    const afterEllipsis = next.replace(/\.{3,}|。{3,}|…{3,}|(?<!…)…(?!…)/g, '……')
    if (afterEllipsis !== next) { changes++; next = afterEllipsis }
    // 统一破折号为标准 ——（避开纯数字范围）
    const afterDash = next.replace(/—{3,}|(?<!—)—(?!—)|(?<!\d)--+(?!\d)/g, '——')
    if (afterDash !== next) { changes++; next = afterDash }
    out.push(next)
  }

  const output = out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { output, changes, changed: output !== raw.trim() }
}

// ---------- 全书跨章节机械审读（借鉴 MIT chinese-novelist-skill v2.4 analysis.mjs） ----------

const countOccurrences = (text, needle) => (needle ? String(text || '').split(needle).length - 1 : 0)

function checkQuoteBalance(text) {
  const s = String(text || '')
  const pairs = [['「', '」'], ['『', '』'], ['“', '”']]
  const broken = pairs
    .filter(([o, c]) => countOccurrences(s, o) !== countOccurrences(s, c))
    .map(([o, c]) => `${o}${c}`)
  return { balanced: broken.length === 0, broken }
}

function checkEndingShape(text) {
  const paras = String(text || '').replace(/\r\n?/g, '\n').split(/\n+/).map(p => p.trim()).filter(Boolean)
  const last = paras.at(-1) || ''
  const plain = last.replace(/^[>#\s-*]+/, '').replace(/[*_`「」『』“”"]/g, '')
  const sentences = plain.split(/[。！？…]+/).filter(s => s.trim())
  const chars = (plain.match(/[\u4e00-\u9fff]/g) || []).length
  return { text: plain.slice(0, 60), chars, sentences: sentences.length, crisp: chars > 0 && chars <= 80 && sentences.length <= 2 }
}

function extractRepeatedPhrases(chapterTexts, { minLength = 4, maxLength = 12, floor = 4, limit = 12 } = {}) {
  const runs = []
  for (const text of chapterTexts) {
    for (const run of String(text || '').split(/[^\u4e00-\u9fff]+/)) {
      if (run.length >= minLength) runs.push(run)
    }
  }
  const positions = new Map()
  for (const run of runs) {
    for (let at = 0; at + minLength <= run.length; at++) {
      const gram = run.slice(at, at + minLength)
      const list = positions.get(gram)
      if (list) list.push(run, at)
      else positions.set(gram, [run, at])
    }
  }
  const best = new Map()
  for (const list of positions.values()) {
    const count = list.length / 2
    if (count < floor) continue
    let len = minLength
    while (len < maxLength) {
      let next = null, agree = true
      for (let i = 0; i < list.length; i += 2) {
        const run = list[i], at = list[i + 1]
        const ch = at + len < run.length ? run[at + len] : null
        if (ch === null || (next !== null && ch !== next)) { agree = false; break }
        next = ch
      }
      if (!agree) break
      len++
    }
    const phrase = list[0].slice(list[1], list[1] + len)
    const prev = best.get(phrase)
    if (prev === undefined || count > prev) best.set(phrase, count)
  }
  return [...best.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, limit)
    .map(([phrase, count]) => ({ phrase, count }))
}

/**
 * 全书跨章节机械审读报告：
 * - 节奏突变检测（字数中位数漂移 >=1.45x / <=0.62x 或低于最低门槛）
 * - 人物在场度与断档预警（非主角、前期提及 >=3 次且连续 >=4 章未出场）
 * - 角色口头禅落实核对（档案登记的口头禅在正文中实际出现次数）
 * - 全书高频重复短语（4-12 字）
 * - 引号配对失衡与章尾钩子形态
 */
export function runBookAudit({ novel, chapters = [], characters = [], foreshadowing = [] }) {
  const sorted = [...chapters].sort((a, b) => (a.idx || 0) - (b.idx || 0))
  const written = sorted.filter(c => (c.word_count || 0) > 0 || String(c.content || '').trim().length > 0)
  const chapterTexts = written.map(c => String(c.content || ''))
  const minTarget = Math.round((novel?.chapter_words || 3000) * 0.65)

  const wordList = written.map(c => c.word_count || analyzeStats(c.content).wordCount).filter(n => n > 0).sort((a, b) => a - b)
  const medianWords = wordList.length ? wordList[Math.floor(wordList.length / 2)] : 0

  const chapterRows = sorted.map(ch => {
    const text = String(ch.content || '')
    const words = ch.word_count || analyzeStats(text).wordCount
    const quote = text.trim() ? checkQuoteBalance(text) : { balanced: true, broken: [] }
    const ending = text.trim() ? checkEndingShape(text) : null
    let rhythm = 'ok'
    let rhythmNote = ''
    if (words > 0) {
      if (minTarget && words < minTarget) {
        rhythm = 'short'
        rhythmNote = `低于目标门槛（< ${minTarget} 字）`
      } else if (medianWords >= 800) {
        const ratio = words / medianWords
        if (ratio >= 1.45) { rhythm = 'spike'; rhythmNote = `偏长（中位数的 ${ratio.toFixed(1)} 倍）` }
        else if (ratio <= 0.62) { rhythm = 'drop'; rhythmNote = `偏短（中位数的 ${ratio.toFixed(1)} 倍）` }
      }
    } else {
      rhythm = 'empty'
    }
    return {
      id: ch.id,
      idx: ch.idx,
      title: ch.title,
      words,
      status: ch.status,
      rhythm,
      rhythmNote,
      quoteBalanced: quote.balanced,
      brokenQuotes: quote.broken,
      ending,
      uncommitted: words > 0 && ch.status !== 'committed',
    }
  })

  // 人物在场度 & 断档预警
  const characterPresence = characters.map(c => {
    const counts = written.map(ch => countOccurrences(ch.content || '', c.name))
    const total = counts.reduce((a, b) => a + b, 0)
    const appearances = counts.filter(n => n > 0).length
    return { id: c.id, name: c.name, role: c.role, total, appearances, counts }
  })

  const presenceGaps = []
  for (const m of characterPresence) {
    if (m.role === 'protagonist' || m.total < 3 || m.appearances === 0) continue
    let absent = 0, seen = 0, run = null
    for (let i = 0; i < m.counts.length; i++) {
      if (m.counts[i] > 0) {
        if (absent >= 4 && seen >= 3 && run) {
          presenceGaps.push({
            name: m.name,
            fromChapter: written[run.from]?.idx || run.from + 1,
            toChapter: written[run.to]?.idx || run.to + 1,
            gapCount: absent,
          })
        }
        absent = 0; run = null; seen += m.counts[i]
      } else if (seen >= 3) {
        absent++
        if (absent === 4) run = { from: i - 3, to: i }
        else if (run) run.to = i
      }
    }
  }

  // 口头禅落实核对
  const catchphrases = []
  for (const c of characters) {
    const rawPhrase = String(c.catchphrase || '').trim()
    if (!rawPhrase) continue
    const phrases = rawPhrase.split(/[/／,，、；;]+/).map(s => s.replace(/[「」『』“”"。\s]/g, '')).filter(Boolean)
    for (const phrase of phrases) {
      const total = chapterTexts.reduce((sum, t) => sum + countOccurrences(t, phrase), 0)
      catchphrases.push({ name: c.name, phrase, total, landed: total > 0 })
    }
  }

  // 全书高频重复短语
  const repeatedPhrases = written.length ? extractRepeatedPhrases(chapterTexts) : []

  // 超期伏笔统计
  const latestIdx = sorted.reduce((m, c) => Math.max(m, c.idx || 0), 1)
  const overdueForeshadowing = foreshadowing.filter(
    f => f.status !== 'resolve' && f.target_chapter && latestIdx > f.target_chapter,
  )

  return {
    summary: {
      totalChapters: sorted.length,
      writtenChapters: written.length,
      totalWords: chapterRows.reduce((s, r) => s + r.words, 0),
      medianWords,
      rhythmIssues: chapterRows.filter(r => ['short', 'spike', 'drop'].includes(r.rhythm)).length,
      quoteIssues: chapterRows.filter(r => !r.quoteBalanced).length,
      uncommittedChapters: chapterRows.filter(r => r.uncommitted).length,
      presenceGapCount: presenceGaps.length,
      unlandedCatchphrases: catchphrases.filter(c => !c.landed).length,
      overdueForeshadowingCount: overdueForeshadowing.length,
    },
    chapters: chapterRows,
    characterPresence: characterPresence.map(({ counts, ...rest }) => rest),
    presenceGaps,
    catchphrases,
    repeatedPhrases,
    overdueForeshadowing,
  }
}
