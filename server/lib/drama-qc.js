// 剧本工坊纯 Node.js 本地机检与一键修正引擎（自包含，零 Python / 零外部 skills 依赖）
// 覆盖：分集剧本检查 (E1~E40)、资产描述检查 (A0~A8)、投喂闸门与结构/语义门禁 (G0~G8 + C 系)、
// 台词对照、P4.5 预演故事板检查 (P450~P45B)、投喂稿一键防穿帮清洗。
import { findVideoModel } from './drama-presets.js'

function formatReport({ fails = [], warns = [], infos = [], lines = [] }) {
  const out = [...lines]
  if (fails.length) {
    out.push(`FAIL ${fails.length} 条：`)
    for (const x of fails) out.push(`  ✗ ${x}`)
  }
  if (warns.length) {
    out.push(`WARN ${warns.length} 条：`)
    for (const x of warns) out.push(`  ! ${x}`)
  }
  if (infos.length) {
    out.push(`INFO ${infos.length} 条：`)
    for (const x of infos) out.push(`  i ${x}`)
  }
  if (!fails.length && !warns.length) {
    out.push('全部通过（0 FAIL / 0 WARN）')
  }
  return out.join('\n')
}

// ============================================================================
// 1. 分集剧本检查（原 validate_episode.py）
// ============================================================================

const PROFILES = {
  auto: { scenes: 2, lines: 4, midhook: false, os: 1, osLen: 25, vo: 1, voLen: 12, label: '自动分档' },
  standard: { scenes: 2, lines: 4, midhook: false, os: 1, osLen: 25, vo: 1, voLen: 12, label: '标准档 90~120 秒' },
  long: { scenes: 3, lines: 8, midhook: true, os: 2, osLen: 30, vo: 1, voLen: 12, label: '长档 150~195秒弹性' },
  manju: { scenes: 2, lines: 4, midhook: false, os: 1, osLen: 20, vo: 1, voLen: 12, label: '漫剧档 60~90 秒' },
}

const VO_OS_TAGS = new Set(['内心独白', '独白', '心声'])
const VO_LINE_RE = /^(内心独白|独白|心声|旁白|画外音|画面字幕|字幕)(（[^）]*）|\([^)]*\))?\s*[:：]\s*(.+)$/
const DIALOGUE_RE = /^([\u4e00-\u9fa5A-Za-z0-9]{1,8})(（[^）]*）|\([^)]*\))?\s*[:：]\s*(.+)$/
const PAREN_RE = /^[\u4e00-\u9fa5A-Za-z0-9]{1,8}(?:（([^）]*)）|\(([^)]*)\))?\s*[:：]/
const PUNCT_STRIP_RE = /[\s，。！？；：、…—\-·“”"'‘’（）()《》!?.]/g

const TONE_WORDS = [
  '嘶哑', '沙哑', '气音', '颤声', '发颤', '哭腔', '哽咽', '破音', '气若游丝',
  '有气无力', '低语', '轻声', '柔声', '厉声', '厉喝', '嘶吼', '低吼', '怒喝',
  '咆哮', '一字一顿', '一字一句', '拖长音', '阴阳怪气', '讥诮', '嗤笑', '冷笑',
  '咬牙切齿', '压低声音', '压着嗓', '急促', '咬着牙', '冷冷', '淡淡', '沉声',
  '低声', '高声', '尖声', '声音极低', '声音发', '嗓音', '语气', '颤', '哑',
  '低声道', '冷声道', '字字',
]
const E18_VAGUE_WORDS = ['开心', '难过', '生气', '愤怒', '悲伤', '伤心', '高兴', '邪魅', '伤感', '激动']
const E18C_CANNED_WORDS = [
  '眼神微冷', '眸光微冷', '目光微冷', '眼神微眯', '淡淡开口', '缓缓开口',
  '薄唇轻启', '朱唇轻启', '嘴角勾起', '勾起一抹', '眼中闪过', '眸中闪过',
  '神色淡漠', '面无表情',
]
const TYPO_LITERALS = [
  ['竞然', '竟然'], ['既使', '即使'], ['即然', '既然'], ['迫不急待', '迫不及待'],
  ['按耐', '按捺'], ['穿流不息', '川流不息'], ['走头无路', '走投无路'], ['挺而走险', '铤而走险'],
  ['一如继往', '一如既往'], ['按步就班', '按部就班'], ['甘败下风', '甘拜下风'], ['相形见拙', '相形见绌'],
  ['不加思索', '不假思索'], ['有持无恐', '有恃无恐'], ['天翻地复', '天翻地覆'], ['人情事故', '人情世故'],
  ['鬼鬼崇崇', '鬼鬼祟祟'], ['声名雀起', '声名鹊起'], ['一愁莫展', '一筹莫展'], ['不径而走', '不胫而走'],
  ['张慌', '张皇'], ['倍受', '备受'], ['做为', '作为'], ['帐号', '账号'], ['通霄', '通宵'],
  ['瞪目结舌', '瞠目结舌'], ['蜂涌', '蜂拥'], ['各行其事', '各行其是'], ['断章取意', '断章取义'],
  ['来不急', '来不及'], ['攒紧', '攥紧'], ['趔列', '趔趄'], ['踉仓', '踉跄'],
  ['嘀估', '嘀咕'], ['嘱付', '嘱咐'], ['多嗦', '哆嗦'], ['硬咽', '哽咽'],
]
const WEAK_MICRO_ACTIONS = [
  '眼神微动', '眼神微闪', '目光微闪', '目光微动', '微微一怔',
  '若有所思', '陷入沉思', '嘴角微扬', '嘴角微勾', '推了半寸', '移了半寸',
]
const STRONG_ACT_MARKERS = [
  '砸', '摔', '甩', '拍在', '拍桌', '拍案', '重拍', '踹', '踢', '扇',
  '掀', '撞', '掐', '抓住', '拽', '扯', '泼', '烧', '点燃', '撕',
  '跪', '瘫', '倒地', '跌', '扔', '抛', '夺', '抢', '掏出', '抽出',
  '拔出', '按住', '挡', '躲', '冲上', '扑', '抱住', '拖', '绑', '堵住',
  '捂', '翻过', '推翻', '推开', '推倒', '举', '亮出', '亮明', '逼近',
  '踉跄', '后退', '转身', '起身', '站起', '碎', '裂', '滚落', '滑落',
  '溅', '冒出', '涨红', '攥', '捏', '摁', '特写', '推给', '滑到',
]
const OPEN_BAN_WORDS = [
  '早晨起床', '起床', '拉窗帘', '太阳升起', '醒过来', '走在路上',
  '整理衣服', '开车上班', '喝咖啡闲聊', '悠闲的清晨', '阳光明媚的早晨',
]
const CONFLICT_SIGNALS = [
  '！?', '！', '枪', '刀', '巴掌', '扔', '砸', '吼',
  '逼', '跪', '撕', '拍在', '顶在', '推', '踹', '骂', '羞辱', '退婚',
  '病危', '签字', '死', '滚', '住手', '救', '断裂', '炸', '烧', '血', '休书',
]
const ACTION_SIGNALS = [
  '囤', '搬', '扛', '抬', '焊', '封', '锁', '插销', '装箱', '码',
  '发电机', '钢板', '密封', '加固', '抢购', '屯', '备货', '储', '水桶',
  '断电', '停水', '挖', '砌', '钻', '拧', '钉', '背', '贴', '算',
]
const REDLINE_WORDS = [
  '断肢', '开膛', '破肚', '身首异处', '凌迟', '活埋', '注射死刑',
  '吸毒', '制毒', '自杀方法', '下蛊害人', '蛊毒害人', '真实的国家机关',
]
const UNSHOOTABLE_NEG_ACTIONS = ['非但没跪', '非但没退', '看都没看一眼', '连眼角都没扫', '连眼皮都没抬一下']
const E39_IGNORE_WORDS = new Set(['意思', '东西', '时候', '事情', '地方', '情况', '理由', '办法', '玩意'])
const SCENE_TRANSITION_VERBS = ['走进', '推门', '推开', '来到', '赶到', '冲进', '转身', '片刻后', '次日', '当晚', '随后', '离开']
const VO_EXPO_WORDS = ['事情要从', '这一切都要从', '这一切都因为', '之所以', '众所周知', '前情', '话说当年', '回顾一下', '背景是', '原来是这样的']
const VO_ABSTRACT_WORDS = ['五味杂陈', '百感交集', '思绪万千', '心如刀割', '难以言表', '感慨万千']
const OBSCURE_JARGON_WORDS = ['法则缝隙', '气运锚点', '因果闭环', '维度坍缩', '高维投影', '底层逻辑闭环', '赋能矩阵']

function parseVoLine(line) {
  const s = line.trim()
  if (!s || /^[[\u25b3【#>]/.test(s)) return null
  const m = s.match(VO_LINE_RE)
  if (!m) return null
  return { kind: VO_OS_TAGS.has(m[1]) ? 'os' : 'vo', body: m[3] }
}

function parseDialogueLine(line) {
  const s = line.trim()
  if (!s || /^[[\u25b3【#>]/.test(s)) return null
  if (parseVoLine(s)) return null
  const m = s.match(DIALOGUE_RE)
  if (!m) return null
  // 排除「人物：A、B」元数据行
  if (/^(?:人物|场景|地点|时间|道具|情绪流变)$/.test(m[1])) return null
  return { role: m[1], hint: (m[2] || '').replace(/^[（(]|[）)]$/g, '').trim(), text: m[3] }
}

function parenOf(line) {
  const s = line.trim()
  if (!s || parseVoLine(s)) return ''
  const m = s.match(PAREN_RE)
  return m ? (m[1] || m[2] || '').trim() : ''
}

function resolveScriptProfile(text, format = 'auto') {
  if (format && format !== 'auto' && PROFILES[format]) return format
  const head = text.split(/\r?\n/).slice(0, 3).join('\n')
  if (head.includes('长档')) return 'long'
  if (head.includes('漫剧')) return 'manju'
  return 'standard'
}

function conflictMode(text) {
  const m = text.match(/【冲突形态】[：:]\s*([^\n【]{1,30})/)
  if (m) {
    const s = m[1].trim().split(/[／/\s、,，]/)[0]
    if (s.includes('行动')) return '行动型'
    if (s.includes('混合')) return '混合'
  }
  return '对话型'
}

function countScriptScenes(text) {
  const lines = text.split(/\r?\n/)
  let count = 0
  for (const l of lines) {
    const s = l.trim()
    if (/^(?:\[场景\]|【场景】|#{1,3}\s*场景|##\s*EP\d+-SC\d+)/i.test(s)) count++
  }
  return count
}

function firstContentLines(text, n = 3) {
  const out = []
  for (const raw of text.split(/\r?\n/)) {
    const s = raw.replace(/^\ufeff/, '').trim()
    if (!s || /^[#第【\[]/.test(s) || s.startsWith('>')) continue
    if (/^(?:人物|场景|地点|时间)[：:]/.test(s)) continue
    out.push(s)
    if (out.length >= n) break
  }
  return out
}

export function validateEpisodeScript(text, { prevTexts = [], format = 'auto' } = {}) {
  const src = String(text || '')
  if (!src.trim()) {
    return { ok: false, skipped: true, output: '还没有剧本' }
  }
  const profile = resolveScriptProfile(src, format)
  const prof = PROFILES[profile]
  const mode = conflictMode(src)
  const linesMin = mode === '行动型' ? Math.max(3, Math.floor(prof.lines / 2)) : mode === '混合' ? Math.max(4, prof.lines - 2) : prof.lines
  const actCredit = mode === '行动型' ? 4.0 : mode === '混合' ? 2.5 : 1.5
  const fails = []
  const warns = []
  const rawLines = src.split(/\r?\n/)

  // 计算净体量
  let nc = 0
  for (const raw of rawLines) {
    const s = raw.trim()
    if (!s) continue
    const v = parseVoLine(s)
    const d = parseDialogueLine(s)
    let body = ''
    if (v) body = v.body
    else if (d) body = d.text
    else if (s.startsWith('△')) body = s.replace(/^△\s*/, '')
    else if (s.startsWith('【本集断章卡点】')) body = s.replace(/^【本集断章卡点】\s*[:：]?\s*/, '')
    else continue
    nc += body.replace(PUNCT_STRIP_RE, '').length
  }

  // 参考带
  const head = rawLines.slice(0, 3).join('\n')
  const anime = head.includes('漫剧')
  let lo, hi
  const durMatch = src.match(/【本集时长】[：:]?\s*(\d+)/)
  if (durMatch && Number(durMatch[1]) > 0) {
    const t = Number(durMatch[1])
    const [rLo, rHi] = mode === '行动型' ? [3.5, 5.5] : mode === '混合' ? [4.2, 6.5] : [5.0, 7.6]
    lo = Math.round(t * rLo)
    hi = Math.round(t * rHi)
  } else if (profile === 'long') {
    [lo, hi] = anime ? [660, 1150] : [820, 1400]
  } else if (profile === 'manju' || anime) {
    [lo, hi] = [330, 620]
  } else {
    [lo, hi] = [480, 850]
  }

  if (nc < lo * 0.5) {
    fails.push(`E1 [${profile}] 正文体量 ${nc} 过薄（参考带 ${lo}~${hi}；仅拦极端空稿）`)
  } else if (nc < lo || nc > hi) {
    warns.push(`E1 正文体量 ${nc} 超出参考带 ${lo}~${hi}（参考值：按内容与时长判断，不拦）`)
  }

  // E2 单气口 ≤ 25 字
  const dialogues = []
  for (const raw of rawLines) {
    const d = parseDialogueLine(raw)
    if (!d) continue
    dialogues.push(d)
    for (const clause of d.text.split(/[，。！？；、…—!?;]/)) {
      const clean = clause.replace(/[\s“”"‘’（）()《》：:，。！？；、…—]/g, '')
      if (clean.length > 25) {
        warns.push(`E2 单句台词 ${clean.length} 字(>25): ${clean.slice(0, 18)}…`)
      }
    }
  }

  // E3 场景数
  const sc = countScriptScenes(src)
  let cap = prof.scenes
  if (durMatch && Number(durMatch[1]) > 0) {
    cap = Math.max(cap, Math.round(Number(durMatch[1]) / 75))
  }
  if (sc > cap) fails.push(`E3 [${profile}] 场景数 ${sc} > ${cap}`)
  if (sc === 0) warns.push('E3 未检出 [场景] 或 ## EPxxx-SCxxx 场次标记')

  // E4 / E5 黄金前 3 秒
  const headContent = firstContentLines(src, 3).join('')
  const bannedHit = OPEN_BAN_WORDS.some(w => headContent.includes(w))
  const sigs = mode === '行动型' ? [...CONFLICT_SIGNALS, ...ACTION_SIGNALS] : CONFLICT_SIGNALS
  if (bannedHit || !sigs.some(w => headContent.includes(w))) {
    fails.push('E4 前3秒无冲突/命中开篇废镜头词（须直接切入冲突顶点，禁铺垫）')
  }
  for (const w of OPEN_BAN_WORDS) {
    if (headContent.includes(w)) warns.push(`E5 开篇疑似废镜头禁词「${w}」`)
  }

  // E6 断章卡点
  const brkMatch = src.match(/(?:【本集断章卡点】|\[本集断章)(.{0,200})/s)
  if (!brkMatch) {
    fails.push('E6 缺【本集断章卡点】段')
  } else if (!['黑屏', '悬念', '下滑', '解锁'].some(w => brkMatch[1].includes(w))) {
    warns.push('E6 断章卡点缺黑屏/下滑解锁落点词')
  }

  // E7 情绪流变
  if (!/【情绪流变】.*(?:->|➔|→)/.test(src)) {
    warns.push('E7 缺【情绪流变】链条（应标：情绪A ➔ 情绪B ➔ 断章）')
  }

  // E9 / E11 / E23
  if (prof.midhook && !/【本集中段小钩】|\[本集中段小钩/.test(src)) {
    fails.push('E11 长档缺【本集中段小钩】')
  }
  if (dialogues.length < linesMin) {
    warns.push(`E9 [${profile}] 对白行仅 ${dialogues.length} 行(<${linesMin})，攻防结构不足`)
  }
  if (mode === '行动型') {
    const q = src.match(/【质疑者配角】[：:]\s*([^\n]*)/)
    if (q && ['', '无', '无。', '—', '-'].includes(q[1].trim())) {
      fails.push('E23 行动型缺【质疑者配角】')
    }
  }

  // E18a/b/c 对白语气供给
  if (dialogues.length) {
    for (const raw of rawLines) {
      const p = parenOf(raw)
      if (!p) continue
      const v = E18_VAGUE_WORDS.filter(w => p.includes(w))
      if (v.length) {
        warns.push(`E18a 神态短语含空泛情绪词「${v.join('/')}」：${p}`)
        break
      }
    }
    for (const raw of rawLines) {
      const p = parenOf(raw)
      if (!p) continue
      const c = E18C_CANNED_WORDS.filter(w => p.includes(w))
      if (c.length) {
        warns.push(`E18c 神态短语含网文常态套话「${c.join('/')}」：${p}`)
        break
      }
    }
    const toneCount = rawLines.filter(l => parseDialogueLine(l) && TONE_WORDS.some(w => parenOf(l).includes(w))).length
    if (toneCount === 0) {
      warns.push(`E18b 全篇 ${dialogues.length} 行对白未检出语气/发声方式提示词`)
    }
  }

  // E12 ~ E15 独白/旁白通道
  const seq = []
  for (const raw of rawLines) {
    const s = raw.trim()
    if (!s || /^[#>]/.test(s) || s.startsWith('[场景') || s.startsWith('[人物')) continue
    if (s.startsWith('【本集断章卡点】') || s.startsWith('[本集断章')) {
      seq.push(['break', s]); continue
    }
    if (s.startsWith('【')) continue
    const v = parseVoLine(s)
    if (v) { seq.push([v.kind, v.body]); continue }
    if (parseDialogueLine(s)) { seq.push(['dia', s]); continue }
    if (s.startsWith('△')) seq.push(['act', s])
  }
  const osCnt = seq.filter(([c]) => c === 'os').length
  const voCnt = seq.filter(([c]) => c === 'vo').length
  if (osCnt > prof.os) fails.push(`E12 [${profile}] 内心独白 ${osCnt} 处 > ${prof.os}`)
  if (voCnt > prof.vo) fails.push(`E12 [${profile}] 旁白/字幕 ${voCnt} 处 > ${prof.vo}`)
  for (const [cls, body] of seq) {
    if (cls !== 'os' && cls !== 'vo') continue
    const cLen = body.replace(PUNCT_STRIP_RE, '').length
    const capLen = cls === 'os' ? prof.osLen : prof.voLen
    if (cLen > capLen) fails.push(`E12 ${cls === 'os' ? '内心独白' : '旁白/字幕'}单处 ${cLen} 字 > ${capLen}`)
    for (const w of VO_EXPO_WORDS) {
      if (body.includes(w)) { warns.push(`E14 独白含交代设定信号「${w}」`); break }
    }
    for (const w of VO_ABSTRACT_WORDS) {
      if (body.includes(w)) { warns.push(`E14 独白写抽象情绪「${w}」`); break }
    }
  }
  for (let i = 0; i < seq.length - 1; i++) {
    if ((seq[i][0] === 'os' || seq[i][0] === 'vo') && (seq[i + 1][0] === 'os' || seq[i + 1][0] === 'vo')) {
      fails.push('E13 连续两条独白/旁白（禁连排）'); break
    }
  }
  const brkIdx = seq.findIndex(([c]) => c === 'break')
  if (brkIdx > 0 && (seq[brkIdx - 1][0] === 'os' || seq[brkIdx - 1][0] === 'vo')) {
    fails.push('E13 独白/旁白紧贴断章收尾：断章必须落在画面/事件上')
  }
  for (const fl of firstContentLines(src, 3)) {
    if (parseVoLine(fl)) {
      fails.push('E15 前 3 秒出现独白/旁白：黄金 3 秒必须是场内冲突')
      break
    }
  }

  // E16 / E17 时长虚标
  const durS = src.match(/【本集时长】[:：]?\s*(\d{2,4})(?:\s*秒)?/)
  if (durS) {
    let dlgChars = 0
    let actLines = 0
    for (const raw of rawLines) {
      const s = raw.trim()
      const v = parseVoLine(s)
      const d = parseDialogueLine(s)
      if (v) dlgChars += v.body.replace(/[\s，。！？；：、…—]/g, '').length
      else if (d) dlgChars += d.text.replace(/[\s，。！？；：、…—]/g, '').length
      else if (s.startsWith('△')) actLines++
    }
    const est = dlgChars / 4.5 + actLines * actCredit + 5
    const claimed = Number(durS[1])
    if (claimed > est * 1.2) {
      fails.push(`E16 时长虚标：标注 ${claimed}s，按台词与动作拍最多可拆 ${Math.round(est)}s`)
    }
    if (profile === 'long' && claimed < 150) {
      fails.push(`E17 长档降级：标注 ${claimed}s 低于长档下限 150s`)
    }
  }

  // E8 跨集复读
  for (const prev of prevTexts) {
    const prevSet = new Set(String(prev || '').split(/\r?\n/).map(l => parseDialogueLine(l)?.text.replace(/\s/g, '')).filter(Boolean))
    for (const d of dialogues) {
      const dd = d.text.replace(/\s/g, '')
      if (dd.length >= 8 && prevSet.has(dd)) {
        warns.push(`E8 台词与前集复读：${dd.slice(0, 16)}…`)
      }
    }
  }

  // E10 合规红线词
  for (const w of REDLINE_WORDS) {
    if (src.includes(w)) fails.push(`E10 合规一票否决类直观描写「${w}」`)
  }

  // E19 / E24 / E20 / E21 / E26 / E27
  let runChars = 0
  let runLines = 0
  let maxDryRun = 0
  let actTotal = 0
  let dlgTotal = 0
  let weakActHit = null
  let slowmoCnt = 0
  let closeupTagCnt = 0

  for (const raw of rawLines) {
    const s = raw.trim()
    if (!s) continue
    const d = parseDialogueLine(s)
    if (d) {
      const cleanD = d.text.replace(/[\s，。！？；：、…—]/g, '')
      runChars += cleanD.length
      runLines++
      if (runLines > maxDryRun) maxDryRun = runLines
      dlgTotal += d.text.replace(PUNCT_STRIP_RE, '').length
      continue
    }
    if (runChars > 105) {
      warns.push(`E19 15秒窗口台词超量：连续对白 ${runChars} 字 > 105 字，建议插入 △ 动作断点`)
    }
    runChars = 0
    runLines = 0
    if (s.startsWith('△')) {
      const body = s.replace(/^△\s*/, '')
      if (body.includes('【慢镜头】') || body.includes('[慢镜头]')) slowmoCnt++
      if (body.includes('【特写】') || body.includes('[特写]')) closeupTagCnt++
      const n = body.replace(PUNCT_STRIP_RE, '').length
      if (n > 40) warns.push(`E20 动作单段 ${n} 字(>40)，建议拆为两个 △ 镜头`)
      if (!weakActHit) {
        for (const w of WEAK_MICRO_ACTIONS) {
          if (body.includes(w) && !STRONG_ACT_MARKERS.some(m => body.includes(m))) {
            weakActHit = body
            break
          }
        }
      }
      actTotal += n
    }
  }
  if (runChars > 105) warns.push(`E19 15秒窗口台词超量：连续对白 ${runChars} 字 > 105 字`)
  if (maxDryRun > 6) warns.push(`E24 干聊断层：连续 ${maxDryRun} 行对白无 △ 动作支撑（上限 6 行）`)
  if (weakActHit) warns.push(`E26 无效微动作：『△ ${weakActHit.slice(0, 28)}』缺乏可见物理结果`)
  if (slowmoCnt >= 2 || closeupTagCnt >= 6) warns.push(`E27 机械镜头标签堆砌：慢镜头 ${slowmoCnt} 处、特写 ${closeupTagCnt} 处`)

  if (dlgTotal + actTotal > 0) {
    const ratio = dlgTotal / (dlgTotal + actTotal)
    const pct = Math.round(ratio * 100)
    const minRatio = mode === '行动型' ? 0.1 : mode === '混合' ? 0.15 : 0.25
    if (ratio > 0.7) warns.push(`E21 对白占比 ${pct}% > 70%，缺少肢体冲突与视听调度`)
    else if (ratio < minRatio) warns.push(`E21 对白占比 ${pct}% < ${Math.round(minRatio * 100)}%`)
  }

  // E22 / E25 / E37~E40
  const hitTypos = new Set()
  const hitJargon = new Set()
  let seenBefore = ''
  const sceneBlocks = []
  let curSc = null
  let curFirstAct = null

  for (const raw of rawLines) {
    const s = raw.trim()
    if (!s) continue
    if (!/^[【\[#>\u25b3]/.test(s)) {
      for (const [bad, good] of TYPO_LITERALS) {
        if (s.includes(bad) && !hitTypos.has(bad)) {
          hitTypos.add(bad)
          warns.push(`E22 台词用语：『${bad}』疑为『${good}』`)
        }
      }
      for (const jw of OBSCURE_JARGON_WORDS) {
        if (s.includes(jw) && !hitJargon.has(jw)) {
          hitJargon.add(jw)
          warns.push(`E25 谜语黑话告警：『${jw}』建议当句直给翻译为具体利害`)
        }
      }
    }
    if (/^(?:\[场景\]|【场景】|##\s*EP\d+-SC\d+)/i.test(s)) {
      if (curSc !== null) sceneBlocks.push([curSc, curFirstAct || ''])
      curSc = s.replace(/^(?:\[场景\]|【场景】|##\s*EP\d+-SC\d+)\s*[:：·]?\s*/i, '')
      curFirstAct = null
    } else if (s.startsWith('△')) {
      const body = s.replace(/^△\s*/, '')
      if (curSc !== null && curFirstAct === null) curFirstAct = body
      for (const nw of UNSHOOTABLE_NEG_ACTIONS) {
        if (body.includes(nw)) { fails.push(`E37 否定式伪动作「${nw}」：改为正向可见动作`); break }
      }
      if (body.includes('接过') && !/从[^，。！？\n]{1,12}(?:手里|手中|手上)接过|接过[^，。！？\n]{1,10}递来/.test(body)) {
        warns.push(`E38 道具交接缺来源：『△ ${body.slice(0, 22)}』`)
      }
    } else {
      const d = parseDialogueLine(s)
      if (d) {
        const qm = d.text.match(/什么([\u4e00-\u9fa5]{2,4})[？?]/)
        if (qm && !E39_IGNORE_WORDS.has(qm[1]) && !seenBefore.includes(qm[1])) {
          warns.push(`E39 疑似未提先知（幽灵反问）：「什么${qm[1]}？」`)
        }
      }
    }
    seenBefore += s + '\n'
  }
  if (curSc !== null) sceneBlocks.push([curSc, curFirstAct || ''])
  for (let i = 0; i < sceneBlocks.length - 1; i++) {
    if (sceneBlocks[i][0] === sceneBlocks[i + 1][0] && !SCENE_TRANSITION_VERBS.some(v => sceneBlocks[i + 1][1].includes(v))) {
      warns.push(`E40 同空间假切场：相邻两场均为「${sceneBlocks[i + 1][0]}」且新场首条 △ 缺过渡词`)
    }
  }

  return {
    ok: fails.length === 0,
    output: formatReport({
      lines: [`分集剧本检查（档位=${profile} · 正文 ${nc} 字 · 场景 ${sc} · 对白 ${dialogues.length} 行）`],
      fails,
      warns,
    }),
  }
}

// ============================================================================
// 2. 资产描述检查（原 check_asset_blocks.py）
// ============================================================================

const ASSET_BLOCK_RE = /^#{1,6}\s*\*{0,2}\s*图\s*(\d+)\s*\*{0,2}\s*[·:：\-—]?\s*(.*)$/
const CROSS_REF_PATTERNS = [
  [/同上/, '同上'],
  [/同规格/, '同规格'],
  [/见母版/, '见母版'],
  [/同图\s*\d/, '同图N'],
  [/见第[一二三四五六七八九十0-9]+部分/, '见第X部分'],
  [/参见[^，。；\n]{0,12}/, '参见…'],
  [/按上述/, '按上述'],
  [/同前/, '同前'],
  [/沿用上文/, '沿用上文'],
  [/降级条款同/, '降级条款同X'],
]
const SCENE_GRID_FIELDS = ['【场景定位】', '【五宫格内容分配】', '【参考场景锁定模式】']
const SCENE_GRID_FIELDS_LEGACY = ['【场景定位】', '【九宫格内容分配】', '【参考场景锁定模式】']
const PROP_FIELDS = ['正面视图', '45° 侧视图', '顶部俯视图', '关键细节特写']

function splitAssetBlocks(text) {
  const lines = String(text || '').split(/\r?\n/)
  const levels = lines.map(l => {
    const m = l.match(/^(#{1,6})\s/)
    return m ? m[1].length : 0
  })
  const blocks = []
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(ASSET_BLOCK_RE)
    if (!m) continue
    const lvl = levels[i]
    let end = lines.length
    for (let j = i + 1; j < lines.length; j++) {
      if (levels[j] && levels[j] <= lvl) { end = j; break }
    }
    blocks.push({ number: m[1], title: m[2].trim(), body: lines.slice(i, end).join('\n') })
  }
  return blocks
}

export function classifyAssetBlock(title, body) {
  if (body.includes('道具设定图') || body.includes('单体静物') || title.includes('道具')) return '道具'
  if (title.includes('五宫格') || /全图共\s*5\s*格/.test(body)) return '五宫格'
  if (title.includes('白模轴测') || title.includes('轴测站位') || body.includes('白模轴测') || body.includes('轴测空间站位') || body.includes('等轴测实景空间') || body.includes('二合一方案')) return '白模轴测站位图'
  if (title.includes('九宫格') || /全图共\s*9\s*格/.test(body)) return '九宫格'
  if (body.includes('八格拼版') || title.includes('八格拼版') || /全图共\s*4\s*格/.test(body) || body.includes('立绘')
    || body.includes('五官') || body.includes('声纹') || /[SABC]\s*级|男主|女主|主角|反派|角色/.test(title)) return '角色'
  if (/四格|4\s*格/.test(body) && /视图|材质|尺寸参照|设定/.test(body)) return '道具'
  if (title.includes('母版') || body.includes('无人空镜') || title.includes('场景')) return '场景母版'
  return '未知'
}

export function checkAssetBlocks(text, { minBlocks = 1 } = {}) {
  const src = String(text || '')
  const blocks = splitAssetBlocks(src)
  if (!blocks.length) {
    return {
      ok: false,
      output: 'FAIL A0 零资产块——未识别到任何「图N」资产提示词块。请先提取或补齐角色/场景/道具资产。',
    }
  }
  const fails = []
  const warns = []
  const lines = [`识别到 ${blocks.length} 个资产块`]

  for (const { number, title, body } of blocks) {
    const kind = classifyAssetBlock(title, body)
    const tag = `图${number}`
    const bFails = []
    const bWarns = []

    for (const [pat, label] of CROSS_REF_PATTERNS) {
      if (pat.test(body)) bFails.push(`A1 ${tag} 出现跨条引用「${label}」——单条复制即断，须自包含`)
    }
    const is8Grid = kind === '角色' && (body.includes('八格拼版') || title.includes('八格拼版'))
    if (is8Grid) {
      if (!/3\s*[:：]\s*2/.test(body)) bFails.push(`A2 ${tag} 角色八格拼版未写明「3:2」横版比例`)
    } else if (!/16\s*[:：]\s*9/.test(body)) {
      bFails.push(`A2 ${tag} 未写明「16:9」整板比例`)
    }

    if (kind === '白模轴测站位图') {
      if (!/@[^\s]+母版|参考图\s*@|基于参考图|场景母版|二合一方案|方案\s*C\+\+|等轴测实景空间/.test(body)) {
        bFails.push(`A8 ${tag} 轴测站位图未写明参考底图或二合一方案`)
      }
    }
    if (kind === '五宫格') {
      for (const f of SCENE_GRID_FIELDS) {
        const inner = f.slice(1, -1)
        if (!new RegExp(`(?:【${inner}[^】]*】|\\*\\*${inner}[^*]*\\*\\*)`).test(body)) bFails.push(`A3 ${tag} 五宫格缺字段 ${f}`)
      }
      if (!/全图共\s*5\s*格/.test(body)) bFails.push(`A3 ${tag} 五宫格未声明「全图共 5 格」`)
    }
    if (kind === '九宫格') {
      for (const f of SCENE_GRID_FIELDS_LEGACY) {
        if (!new RegExp(`${f.slice(0, -1)}[^】]*】`).test(body)) bFails.push(`A3 ${tag} 九宫格缺字段 ${f}`)
      }
      if (!/全图共\s*9\s*格/.test(body)) bFails.push(`A3 ${tag} 九宫格未声明「全图共 9 格」`)
    }
    if (kind === '角色') {
      if (is8Grid) {
        if (!body.includes('面部标记')) bFails.push(`A4 ${tag} 角色八格拼版缺唯一「面部标记」`)
        if (!body.includes('声线锚定') && !body.includes('Voice Description')) bFails.push(`A4 ${tag} 角色八格拼版缺「声线锚定」`)
      } else {
        if (!/全图共\s*4\s*格/.test(body)) bFails.push(`A4 ${tag} 角色未声明「全图共 4 格」`)
        if (!body.includes('五官 10 项锁定') && !body.includes('五官10项锁定')) bFails.push(`A4 ${tag} 角色缺「五官 10 项锁定」`)
        if (!body.includes('声纹') && !body.includes('波形')) bFails.push(`A4 ${tag} 角色缺图底声纹波形`)
        if (!body.includes('Voice Description') && !body.includes('音色速览')) bFails.push(`A4 ${tag} 角色缺「音色速览标签」`)
        if (!/fifth panel|extra panel|第\s*5\s*格/i.test(body)) bFails.push(`A4 ${tag} 角色负向词缺 fifth panel / extra panel`)
        if (!/different face|second face|second recognizable face|第二张脸/i.test(body)) bFails.push(`A4 ${tag} 角色负向词缺防第二张脸词条`)
      }
    }
    if (kind === '道具') {
      if (!body.includes('道具设定图') && !body.includes('单体静物')) bFails.push(`A6 ${tag} 道具缺「道具设定图」标识`)
      const isSingle = ['单体静物', '单张', '唯一一件', '唯一一柄', '单一物体'].some(k => body.includes(k))
      if (!isSingle) {
        const missing = PROP_FIELDS.filter(f => !body.includes(f) && !body.replace(/\s/g, '').includes(f.replace(/\s/g, '')))
        if (missing.length) bFails.push(`A6 ${tag} 道具四格字段名不全，缺：${missing.join('、')}`)
      }
      if (!/禁止手持|不得手持|不出现手/.test(body)) bFails.push(`A6 ${tag} 道具未禁手持`)
    }
    if (kind === '未知') {
      const msg = `A7 ${tag} 块类型无法判定`
      if (/四格|五宫格|九宫格|\d\s*×\s*\d|全图共\s*\d+\s*格/.test(body)) bFails.push(msg)
      else bWarns.push(msg)
    }

    fails.push(...bFails)
    warns.push(...bWarns)
    lines.push(`[${bFails.length ? 'x' : '+'}] ${tag} (${kind}) ${bFails.length ? 'FAIL' : 'PASS'}  ${title.slice(0, 32)}`)
  }

  if (blocks.length < minBlocks) warns.push(`A8 资产块仅 ${blocks.length} 个（少于预期 ${minBlocks} 个）`)
  return { ok: fails.length === 0, output: formatReport({ lines, fails, warns }) }
}

// ============================================================================
// 3. 投喂闸门与 C 系校验（原 gate_check.py + validate_prompt.py 核心判据）
// ============================================================================

const SPEED_BANDS = [
  [/耳语|气声|一字一顿|一字一停|一字一句|拖长|断续|哽咽|抽气/, 2.5, 3.5],
  [/低语|低声|压抑|嘶哑|沉声|沉冷|宣判|喃喃|放缓/, 3.5, 4.5],
  [/争吵|吼|喊|嚷|咆哮|抢话|慌乱|急促|连珠|语速快/, 5.0, 7.0],
]
const PAUSE_MAP = [['，', 0.2], ['、', 0.2], ['。', 0.4], ['？', 0.4], ['！', 0.4], ['…', 0.8], ['——', 0.6]]
const IMG_LIMIT_BY_MODEL = { '2.5': 30, '2.0': 9, muse: 9, jimeng: 9 }

const GC_TIME_RE = /(\d{1,2}):(\d{2})(?:[.:](\d{1,2}))?\s*[-~～→]\s*(\d{1,2}):(\d{2})(?:[.:](\d{1,2}))?|(\d+(?:\.\d+)?)\s*s\s*[-~～→]\s*(\d+(?:\.\d+)?)\s*s|(?:^|(?<=[\s[【\]】]))\s*([0-9]|[1-5]\d)(?:\.\d+)?\s*[-~～→]\s*([0-9]|[1-5]\d)(?:\.\d+)?秒/i
const GC_SHOT_NO_RE = /[\[【]?\s*镜头\s*(\d+)\s*[\]】]?/g
const FEED_DIALOGUE_RE = /【([^【】（(:：\n]+?)(?:[（(]([^）)\n]*)[）)])?\s*[:：]\s*["“](.*?)["”]\s*】/g
const SEVEN_SECTIONS = ['【画幅风格】', '【场景资产】', '【核心人物】', '【站位声明】', '【时间轴分镜】', '【音效】', '【强制禁止项】']
const DIRECTOR_NAME_LEAK = [
  '路阳', '王家卫', '大卫·芬奇', '大卫芬奇', '新海诚', '吉卜力', '宫崎骏', '张艺谋',
  '陈凯歌', '徐克', '诺兰', '维伦纽瓦', '库布里克', '塔可夫斯基', '黑泽明', 'MAPPA',
]
const ABSTRACT_ADJ_RE = /(?:成线|成串|成股|如注|轻蜷|微蜷)/
const CO_FRAME_RE = /(?:与[^，。；\n]{1,12}同框|同在画面|一同入画|与[^，。；\n]{1,12}同处)/
const BARE_NEG_RE = /(?:不发光|不透光|不悬浮|面无笑意|不露出笑|没有表情)/

function fracToSec(frac) {
  if (!frac) return 0
  return Number(frac) / (10 ** frac.length)
}

export function parseFeedUnits(text) {
  const src = String(text || '')
  const hdrRe = /^(?:##\s*【投喂单元[^\n]*|#{3,4}\s*(?:第\s*\d+\s*段|段\s*\d+)[^\n]*)/gm
  const matches = [...src.matchAll(hdrRe)]
  const units = []
  if (matches.length) {
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i]
      const title = m[0].replace(/^#+/, '').trim()
      const start = m.index + m[0].length
      const end = i + 1 < matches.length ? matches[i + 1].index : src.length
      const chunk = src.slice(start, end)
      const fm = chunk.match(/```(?:text|prompt)?\s*\n([\s\S]*?)```/)
      if (fm && fm[1].includes('【画幅风格】')) units.push({ title, body: fm[1] })
      else if (chunk.includes('【画幅风格】') && chunk.includes('【时间轴分镜】')) units.push({ title, body: chunk.trim() })
    }
  }
  if (!units.length) {
    let idx = 1
    for (const fm of src.matchAll(/```(?:text|prompt)?\s*\n([\s\S]*?)```/g)) {
      if (fm[1].includes('【画幅风格】') && fm[1].includes('【时间轴分镜】')) {
        units.push({ title: `段${idx++}`, body: fm[1] })
      }
    }
  }
  return units
}

export function parseFeedShots(body) {
  const shots = []
  let autoNo = 0
  for (const line of String(body || '').split(/\r?\n/)) {
    const tm = line.match(GC_TIME_RE)
    if (!tm) continue
    let s = 0
    let e = 0
    if (tm[1] !== undefined) {
      s = Number(tm[1]) * 60 + Number(tm[2]) + fracToSec(tm[3])
      e = Number(tm[4]) * 60 + Number(tm[5]) + fracToSec(tm[6])
    } else if (tm[7] !== undefined) {
      s = Number(tm[7]); e = Number(tm[8])
    } else {
      s = Number(tm[9]); e = Number(tm[10])
    }
    const sm = line.match(/[\[【]?\s*镜头\s*(\d+)\s*[\]】]?/)
    autoNo++
    shots.push({ no: sm ? Number(sm[1]) : autoNo, start: s, end: e, line })
  }
  return shots
}

export function parseFeedDialogues(body) {
  const out = []
  for (const m of String(body || '').matchAll(FEED_DIALOGUE_RE)) {
    out.push({ role: m[1].trim(), tone: (m[2] || '').trim(), text: m[3], raw: m[0] })
  }
  return out
}

function speechSeconds(line, tone = '') {
  let lo = 3.5
  let hi = 7.0
  for (const [pat, a, b] of SPEED_BANDS) {
    if (pat.test(tone)) { lo = a; hi = b; break }
  }
  const n = (line.match(/[\u4e00-\u9fff\w]/g) || []).length
  let pause = 0
  for (const [ch, p] of PAUSE_MAP) pause += (line.split(ch).length - 1) * p
  return { fast: n / hi + pause, slow: n / lo + pause }
}

function splitWiring(text) {
  const m = text.match(/^#{2,3}\s*[^\n]{0,12}素材接线单[^\n]*\n/m)
  if (!m) return [text, '']
  const start = m.index + m[0].length
  const rest = text.slice(start)
  const nxt = rest.match(/^##\s/m)
  const end = nxt ? start + nxt.index : text.length
  return [text.slice(0, m.index) + text.slice(end), text.slice(m.index, end)]
}

export function checkFeedGate(text, { model = '2.5', assetCount = 9, imgLimit = 0, mode = 'auto', tol = 0.8, aspect = '' } = {}) {
  const src = String(text || '')
  const units = parseFeedUnits(src)
  if (!units.length) {
    return {
      ok: false,
      output: 'FAIL 未找到七段式投喂单元（需含「### 段N」代码块及【画幅风格】/【时间轴分镜】）',
    }
  }

  const fails = []
  const warns = []
  const infos = []
  const vm = findVideoModel(model)
  const modelKey = vm.value
  const durCap = vm.maxSec
  const maxImgs = imgLimit || vm.imgLimit || IMG_LIMIT_BY_MODEL[modelKey] || 9

  // 素材形态 6B
  const decl = src.match(/素材形态[：:]\s*[（(]?\s*(M[012])/)
  let effMode = 'M1'
  if (!mode || mode === 'auto') {
    if (decl) effMode = decl[1]
    else warns.push('闸门6B 未声明素材形态（建议首行写「素材形态：M0/M1/M2」），按默认 M1 判定')
  } else {
    effMode = mode.toUpperCase()
    if (decl && decl[1] !== effMode) effMode = decl[1]
  }
  const [promptText, wiringText] = splitWiring(src)
  const figsPrompt = [...new Set([...promptText.matchAll(/图(\d+)/g)].map(m => Number(m[1])))].sort((a, b) => a - b)
  const figsWiring = [...new Set([...wiringText.matchAll(/图(\d+)/g)].map(m => Number(m[1])))].sort((a, b) => a - b)

  if (effMode === 'M0' && figsPrompt.length) {
    fails.push(`闸门6B 形态违约：声明 M0 却出现图号 ${figsPrompt.join(',')}`)
  }
  if (effMode === 'M1' && figsPrompt.length) {
    if (!wiringText) warns.push('闸门6B 缺少《素材接线单》')
    else {
      const oob = figsPrompt.filter(f => !figsWiring.includes(f))
      if (oob.length) fails.push(`闸门6B 稿内图号 [${oob.join(',')}] 不在《素材接线单》内`)
      if (!wiringText.includes('不控制')) warns.push('闸门6B 接线单缺少「不控制什么」说明')
    }
  }
  if (effMode === 'M0' || effMode === 'M1') {
    const lines = src.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i]
      if (/(?<![未不])已核验|(?<![未不])核对一致|(?<![未不])核验通过|已与《?资产图册》?一致/.test(ln)
        && !/未|不|禁止|不得|没有|无核验|仅适用|非/.test(ln)) {
        fails.push(`闸门6B 虚假核验断言（第 ${i + 1} 行，形态 ${effMode}）`)
        break
      }
    }
  }

  // 全稿零导演人名泄漏（C23d1）
  for (const name of DIRECTOR_NAME_LEAK) {
    if (units.some(u => u.body.includes(name))) {
      fails.push(`C23d1 投喂正文出现人名/工作室名「${name}」（应只写转译后的光影与摄影参数）`)
    }
  }

  let prevNo = null
  const outLines = [`投喂层闸门 + C 系机检（${units.length} 段 · model=${modelKey} · 形态=${effMode}）`]

  units.forEach((u, idx) => {
    const segNo = idx + 1
    const body = u.body
    const shots = parseFeedShots(body)
    const dur = shots.length ? Number((shots[shots.length - 1].end - shots[0].start).toFixed(2)) : 0
    const chars = body.length
    const figs = [...new Set([...body.matchAll(/图(\d+)/g)].map(m => Number(m[1])))].sort((a, b) => a - b)

    outLines.push(`--- 段${segNo}: ${u.title} | 镜数=${shots.length} 段长=${dur}s 字数=${chars} 图号=${figs.join(',') || '无'}`)

    // 闸门0：【】闭合与镜号连续
    for (const m of body.matchAll(/【[^】\n]*$/gm)) {
      fails.push(`闸门0 段${segNo}：【 未闭合 → ${m[0].slice(0, 32)}`)
    }
    const openCnt = (body.match(/【/g) || []).length
    const closeCnt = (body.match(/】/g) || []).length
    if (openCnt !== closeCnt) fails.push(`闸门0 段${segNo}：【/】数量不等（${openCnt} vs ${closeCnt}）`)

    const shotNos = [...body.matchAll(GC_SHOT_NO_RE)].map(m => Number(m[1]))
    if (shotNos.length) {
      const consecutive = shotNos.every((v, i) => v === shotNos[0] + i) && shotNos[0] >= 1
      const crossOk = prevNo === null || shotNos[0] === 1 || shotNos[0] === prevNo + 1
      if (!consecutive || !crossOk) fails.push(`闸门0 段${segNo}：镜号不连续 [${shotNos.join(',')}]`)
      prevNo = shotNos[shotNos.length - 1]
    }

    // C7 七段式栏位 + C11 接续状态废止
    const missingCols = SEVEN_SECTIONS.filter(col => !body.includes(col))
    if (missingCols.length) fails.push(`C7 段${segNo}：缺七段式栏目 ${missingCols.join('、')}`)
    if (body.includes('【接续状态】')) fails.push(`C11 段${segNo}：含已废止的【接续状态】栏`)

    // C1 时长预算 + C3 时间轴
    if (dur > durCap) fails.push(`C1 段${segNo}：时长 ${dur}s > ${vm.name} 上限 ${durCap}s`)
    for (let i = 0; i < shots.length; i++) {
      const sh = shots[i]
      if (sh.end <= sh.start) fails.push(`C3 段${segNo} 镜头${sh.no}：时间倒挂或零时长 (${sh.start}-${sh.end}s)`)
      if (i > 0 && Math.abs(sh.start - shots[i - 1].end) > 0.2) {
        warns.push(`C3 段${segNo} 镜头${sh.no}：与上镜时码存在断档/重叠 (${shots[i - 1].end}s -> ${sh.start}s)`)
      }
      if (sh.end - sh.start > 6) warns.push(`C10 段${segNo} 镜头${sh.no}：单镜 ${(sh.end - sh.start).toFixed(1)}s (>6s 建议拆镜或增动态)`)
    }

    // C5 版本语法 + C8 禁首尾帧 + C6b 画幅一致
    if (vm.forbidSfxHitStop && /\[SFX\s*:|Hit-Stop|顿挫感/i.test(body)) {
      fails.push(`C5 段${segNo}：${vm.name} 禁用 [SFX:] 与 Hit-Stop 顿挫词`)
    }
    if (vm.forbidStartEndFrame && /首帧[:：]|尾帧[:：]|Start\s*Frame|End\s*Frame|首尾帧/i.test(body)) {
      fails.push(`C8 段${segNo}：${vm.name} 全面禁用首尾帧写法`)
    }
    if (aspect && body.includes('【画幅风格】')) {
      const styleLine = body.match(/【画幅风格】[^\n]*/)?.[0] || ''
      const ratios = [...styleLine.matchAll(/(16:9|9:16|21:9)/g)].map(m => m[1])
      if (ratios.length && !ratios.includes(aspect)) {
        fails.push(`C6b 段${segNo}：画幅风格写为 ${ratios.join('/')}，与项目锁定 ${aspect} 不一致`)
      }
    }

    // C9 高危词
    for (const rw of REDLINE_WORDS) {
      if (body.includes(rw)) fails.push(`C9 段${segNo}：含平台高危词「${rw}」`)
    }

    // C13 镜长雷同
    if (shots.length >= 4) {
      const durs = shots.map(s => Math.round((s.end - s.start) * 10) / 10)
      const counts = new Map()
      for (const d of durs) counts.set(d, (counts.get(d) || 0) + 1)
      const top = Math.max(...counts.values())
      if (top / durs.length >= 0.7) warns.push(`C13 段${segNo}：镜长高度雷同（${top}/${durs.length} 镜同长），建议按语速与动作拉开呼吸`)
    }

    // 闸门1 节奏（10s 短段 2 镜属正常快切，仅 1 镜才提示偏慢）
    const slowShotLimit = durCap <= 10 ? 1 : 2
    if (dur >= 10 && shots.length <= slowShotLimit) warns.push(`闸门1 段${segNo}：${dur}s 仅 ${shots.length} 镜，节奏偏慢`)

    // 闸门2 台词时长 & C16 语气位 & C19/C20 镜行语义
    let dialogueShotCnt = 0
    let missingToneCnt = 0
    for (let si = 0; si < shots.length; si++) {
      const sh = shots[si]
      const dlgs = parseFeedDialogues(sh.line)
      if (dlgs.length) {
        dialogueShotCnt++
        const needFast = dlgs.reduce((sum, x) => sum + speechSeconds(x.text, x.tone).fast, 0)
        const needMid = dlgs.reduce((sum, x) => {
          const sp = speechSeconds(x.text, x.tone)
          return sum + (sp.fast + sp.slow) / 2
        }, 0)
        const budget = Math.max(0, sh.end - sh.start)
        if (needFast > budget + tol) warns.push(`闸门2 段${segNo} 镜头${sh.no}：台词最快需 ${needFast.toFixed(1)}s，镜长仅 ${budget}s`)
        else if (needMid > budget + tol) infos.push(`闸门2 段${segNo} 镜头${sh.no}：最快 ${needFast.toFixed(1)}s / 舒适 ${needMid.toFixed(1)}s`)
        for (const d of dlgs) {
          if (!d.tone) missingToneCnt++
          else if (E18_VAGUE_WORDS.some(w => d.tone.includes(w))) warns.push(`C16c 段${segNo} 镜头${sh.no}：语气位含空泛结果词「${d.tone}」`)
        }
      }
      const visualPart = sh.line.split(/台词[:：]/)[0] || sh.line
      if (BARE_NEG_RE.test(visualPart)) warns.push(`C19a 段${segNo} 镜头${sh.no}：镜行含否定式裸禁令词（改用正向材质/表情动作）`)
      if (CO_FRAME_RE.test(visualPart)) warns.push(`C20a 段${segNo} 镜头${sh.no}：首镜/镜行出现并列同框句式，易出多头/多脸`)
      if (ABSTRACT_ADJ_RE.test(visualPart)) warns.push(`C20c 段${segNo} 镜头${sh.no}：含抽象形态副词（成线/轻蜷等），建议改为可见具象动作`)
      if (si === 0 && !visualPart.includes('空镜') && !/[\u4e00-\u9fa5A-Za-z0-9]{1,8}|@/.test(visualPart)) {
        warns.push(`C18a 段${segNo} 首镜未锚定主体或空镜声明`)
      }
    }
    if (dialogueShotCnt >= 2 && missingToneCnt / dialogueShotCnt > 0.5) {
      warns.push(`C16b 段${segNo}：超过半数有台词镜头缺语气位【角色（语气）："…"】`)
    }

    // 闸门3 字数
    const [wSoft, wHard] = vm.wordBudget || [2900, 3000]
    if (chars > wHard) fails.push(`闸门3 段${segNo}：字数 ${chars} > ${wHard}`)
    else if (chars > wSoft) warns.push(`闸门3 段${segNo}：字数 ${chars} 接近上限 ${wHard}`)

    // 闸门4 交接话术
    for (const bad of ['接下一大分镜', '接下一段', '接分镜', '承接上一段', '接上段']) {
      if (body.includes(bad)) fails.push(`闸门4 段${segNo}：含交接话术「${bad}」`)
    }
    const woAspect = body.replace(/^【画幅风格】[^\n]*$/gm, '')
    for (const bad of ['分辨率', 'aspect_ratio']) {
      if (woAspect.includes(bad)) warns.push(`闸门4 段${segNo}：参数「${bad}」疑似留在正文`)
    }

    // 闸门5 图片上限 & 6A 图号越库
    if (figs.length > maxImgs) fails.push(`闸门5 段${segNo}：引用 ${figs.length} 个图号 > 上限 ${maxImgs}`)
    const oob = figs.filter(f => f > assetCount)
    if (oob.length) fails.push(`闸门6A 段${segNo}：图号 [${oob.join(',')}] 超出资产库数量 (${assetCount})`)

    // C19e 强制禁止项栏目纪律
    const banSec = body.match(/【强制禁止项】([\s\S]*)$/)?.[1] || ''
    if (BARE_NEG_RE.test(banSec)) warns.push(`C19e 段${segNo}：【强制禁止项】含否定式词根（如不发光/面无笑意），建议回落正文正向描写`)
  })

  // G7 / G8 多段空间交接硬检
  if (units.length >= 2) {
    if (!src.includes('逐段参考图挂载表')) warns.push('G7-MOUNT 多段投喂稿建议文末附《逐段参考图挂载表》')
    if (src.includes('⏳待生成')) warns.push('G7-PENDING 挂载表仍有待生成资产')
    const anchorPat = /门|窗|桌|椅|墙|柱|台|床|沙发|柜|廊|梯|北|南|东|西|前景|中景|背景|中央|画左|画右|左侧|右侧/
    units.forEach((u, idx) => {
      const segNo = idx + 1
      if (segNo === 1) {
        if (!u.body.includes('机位侧=') && !u.body.includes('固定可见锚=') && !u.body.includes('世界坐标')) {
          warns.push('G8-HANDOFF 段1建议在【站位声明】末行写明 机位侧= / 固定可见锚=')
        }
        return
      }
      const scVal = (u.body.match(/【场景资产】([^【]*)/)?.[1] || '').trim()
      const blVal = (u.body.match(/【站位声明】([^【]*)/)?.[1] || '').trim()
      const spatial = `${scVal} ${blVal}`.trim()
      if (spatial) {
        if (!u.body.includes('机位侧=') && !u.body.includes('固定可见锚=') && !u.body.includes('世界坐标')) {
          fails.push(`G8-HANDOFF 段${segNo}：多段稿缺跨段空间交接卡（须写明 机位侧=/固定可见锚=）`)
        }
        if (!anchorPat.test(spatial)) {
          fails.push(`G8-ANCHOR-REPEAT 段${segNo}：未复述房间物理坐标或固定家具锚点`)
        }
      }
    })
  }

  return { ok: fails.length === 0, output: formatReport({ lines: outLines, fails, warns, infos }) }
}

// ============================================================================
// 4. 剧本 ↔ 投喂稿 台词对照（原 script_feed_diff.py）
// ============================================================================

const normChars = s => String(s || '').replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '')

function parseScriptLinesForDiff(scriptText, names) {
  const txt = String(scriptText || '')
  const out = []
  const escaped = names.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).filter(Boolean)
  if (!escaped.length) return out
  const namePat = escaped.join('|')
  if (/^台词：/m.test(txt)) {
    for (const m of txt.matchAll(/^台词：(.+)$/gm)) {
      const re = new RegExp(`(${namePat})(（[^）]*）)?：?"(.*)"`, 'g')
      for (const q of m[1].matchAll(re)) out.push({ role: q[1], hint: (q[2] || '').replace(/[（）]/g, ''), text: q[3] })
    }
    return out
  }
  const re = new RegExp(`^(${namePat})(（[^）]*）)?：(.+)$`, 'gm')
  for (const m of txt.matchAll(re)) {
    const t = m[3].trim()
    if (!t || t.startsWith('▲') || t.startsWith('△')) continue
    out.push({ role: m[1], hint: (m[2] || '').replace(/[（）]/g, ''), text: t })
  }
  return out
}

export function ngramCoverage(a, b, n = 4) {
  const na = normChars(a)
  const nb = normChars(b)
  if (!na) return 0
  if (na.length < n) return nb.includes(na) ? 1 : 0
  let hits = 0
  const total = na.length - n + 1
  for (let i = 0; i < total; i++) {
    if (nb.includes(na.slice(i, i + n))) hits++
  }
  return hits / total
}

export function diffScriptFeed(scriptText, feedText, names = []) {
  const scriptLines = parseScriptLinesForDiff(scriptText, names)
  const feedLines = parseFeedDialogues(feedText)
  if (!scriptLines.length) {
    return { ok: true, skipped: true, output: '未从剧本中匹配到指定角色的台词行' }
  }
  const feedAll = normChars(feedLines.map(x => x.text).join(''))
  const fails = []
  const warns = []
  const lines = [`剧本 ${scriptLines.length} 句 / 投喂 ${feedLines.length} 句`]

  scriptLines.forEach((item, idx) => {
    const s = !normChars(item.text)
      ? (String(feedText || '').includes(item.text.trim()) ? 1 : 0)
      : ngramCoverage(item.text, feedAll, 4)
    if (s < 0.5) {
      fails.push(`剧本第 ${idx + 1} 句缺失 · ${item.role}：${item.text}`)
    } else if (s < 0.85) {
      warns.push(`剧本第 ${idx + 1} 句部分覆盖 (${s.toFixed(2)}) · ${item.role}：${item.text.slice(0, 36)}`)
    } else {
      lines.push(`${idx + 1}. [✓ ${s.toFixed(2)}] ${item.role}：${item.text.slice(0, 40)}`)
    }
  })

  return { ok: fails.length === 0, output: formatReport({ lines, fails, warns }) }
}

// ============================================================================
// 5. P4.5 预演故事板检查（原 check_p45.py）
// ============================================================================

const P45_TERMS = ['九宫格', 'CLEAN_GRID', 'SHOT_TEXT', 'action_phase', 'D锁', 'D 锁', 'R1', 'R2', 'R3', '图STB', '七段式', '投喂稿']
const P45_PLACEHOLDERS = ['同上', '见上', '省略', '略过', 'TBD', '待补', '此处略']
const P45_SIX = {
  谁在哪: ['在', '站', '坐', '靠', '蹲', '躺', '位于', '门口', '窗边', '桌', '床边', '角落', '中央'],
  朝哪: ['朝', '面向', '背对', '侧对', '转身', '正对', '侧身'],
  看哪: ['看', '望', '盯', '视线', '目光', '注视', '抬眼'],
  做什么: ['走', '跑', '推', '拉', '抓', '握', '抬', '低', '伸', '转', '拿', '放', '撞', '挡', '冲', '退', '停', '抱', '扶', '开', '关', '递', '接', '笑', '哭', '皱眉', '咬牙', '挥手', '回头', '俯身', '俯下', '起身'],
  镜头在哪: ['镜头', '机位', '视平线', '俯拍', '仰拍', '俯视', '平视', '近景', '中景', '特写', '全景', '远景', '过肩', '正拍', '侧拍'],
  光从哪来: ['光', '光源', '灯', '月光', '日光', '窗光', '逆光', '侧光', '顶光', '底光', '光从', '受光', '背光', '照亮'],
}

export function checkPrevis(text, { expectedSegments = 0, m2 = false, feedText = '' } = {}) {
  const src = String(text || '')
  const segMatches = [...src.matchAll(/^#{1,6}\s*\**\s*段\s*(\d+)/gm)]
  if (!segMatches.length) {
    return { ok: false, output: 'FAIL P451 未识别到任何 `## 段 N` 段' }
  }
  const fails = []
  const warns = []
  const segments = segMatches.map((m, i) => ({
    num: Number(m[1]),
    body: src.slice(m.index, i + 1 < segMatches.length ? segMatches[i + 1].index : src.length),
  }))

  // 投喂稿景别对照表
  const feedMap = new Map()
  if (feedText) {
    let segIdx = 0
    for (const fm of String(feedText).matchAll(/```(?:text)?\s*\n([\s\S]*?)```/g)) {
      segIdx++
      const d = new Map()
      for (const ln of fm[1].split(/\r?\n/)) {
        const m = ln.trim().match(/^(?:- )?\d\d:\d\d-\d\d:\d\d \[镜头\s*(\d+)\] ([^・·]+)[・·]/)
        if (m) d.set(Number(m[1]), m[2].trim())
      }
      feedMap.set(segIdx, d)
    }
  }

  for (const { num, body } of segments) {
    const tag = `段${num}`
    for (const lbl of ['本段要验什么', '风险提示', '故事板提示词']) {
      if (!body.includes(lbl)) fails.push(`P451 ${tag} 缺「${lbl}」`)
    }
    if (!((body.includes('看图') && body.includes('三点')) || body.includes('看图时先看这三点'))) {
      fails.push(`P451 ${tag} 缺「看图先看这三点」`)
    }
    const decl = body.match(/故事板提示词[^\n]*?[（(]\s*(\d+)\s*格\s*[）)]/)
    const declared = decl ? Number(decl[1]) : null
    if (declared === null) fails.push(`P452 ${tag} 缺格数声明「故事板提示词（N 格）」`)

    const panels = [...body.matchAll(/第\s*(\d+)\s*格\s*[：:]\s*(.*)/g)].map(m => ({ k: Number(m[1]), text: m[2] }))
    if (!panels.length) {
      fails.push(`P452 ${tag} 未识别到「第 k 格：」提示词`)
    } else {
      if (declared !== null && panels.length !== declared) {
        fails.push(`P452 ${tag} 声明 ${declared} 格，实际 ${panels.length} 格`)
      }
      const nums = panels.map(p => p.k).sort((a, b) => a - b)
      if (!nums.every((v, i) => v === i + 1)) fails.push(`P452 ${tag} 格号不连续或重复`)
    }

    for (const p of panels) {
      const shotM = p.text.match(/〔镜\s*(\d+)(?:\s*[+＋]\s*(\d+))?\s*([^〕]*?)〕/)
      if (!shotM) {
        fails.push(`P459 ${tag} 第${p.k}格未标投喂稿镜号〔镜N 景别〕`)
      } else if (feedMap.size) {
        const fed = feedMap.get(num) || new Map()
        const shotNo = Number(shotM[1])
        const size = shotM[3].trim()
        if (!fed.has(shotNo)) fails.push(`P45A [${tag}] 第${p.k}格标了镜${shotNo}，但投喂稿该段无此镜号`)
        else if (size && size !== fed.get(shotNo)) fails.push(`P45A [${tag}] 第${p.k}格景别「${size}」与投喂稿镜${shotNo}「${fed.get(shotNo)}」不一致`)
      }
      const emptyShot = ['空镜', '无人物', '一个人都没有', '人物不入画'].some(w => p.text.includes(w))
      const needKeys = Object.entries(P45_SIX).filter(([k]) => !(emptyShot && ['谁在哪', '朝哪', '看哪', '做什么'].includes(k)))
      const missing = needKeys.filter(([, words]) => !words.some(w => p.text.includes(w))).map(([k]) => k)
      if (missing.length >= 2) fails.push(`P453 ${tag} 第${p.k}格缺六问：${missing.join('、')}`)
      else if (missing.length === 1) warns.push(`P453 ${tag} 第${p.k}格疑似缺：${missing[0]}`)
    }

    const idx = body.indexOf('故事板提示词')
    const block = idx >= 0 ? body.slice(idx) : ''
    for (const term of P45_TERMS) {
      if (block.includes(term)) fails.push(`P454 ${tag} 故事板提示词出现内部术语「${term}」`)
    }
    for (const ph of P45_PLACEHOLDERS) {
      if (block.includes(ph)) fails.push(`P455 ${tag} 故事板提示词出现占位/跨格引用「${ph}」`)
    }
  }

  if (expectedSegments > 0) {
    const present = new Set(segments.map(s => s.num))
    const missing = []
    for (let i = 1; i <= expectedSegments; i++) if (!present.has(i)) missing.push(i)
    if (missing.length) {
      if (src.includes('⛔') && (src.includes('未附') || src.includes('豁免'))) {
        warns.push(`P457 缺段 [${missing.join(',')}]，存在 ⛔ 豁免说明`)
      } else {
        fails.push(`P457 缺段 [${missing.join(',')}]（期望 1~${expectedSegments}）`)
      }
    }
  }

  if (!m2) {
    for (const claim of ['已核验', '已看图', '图面一致', '确认过图', '已核对图面']) {
      if (src.includes(claim)) fails.push(`P456 非 M2 却写「${claim}」`)
    }
  }
  if (!src.includes('预演故事板')) warns.push('P458 缺交付清单行「预演故事板：段1~段N ✅」')

  return {
    ok: fails.length === 0,
    output: formatReport({ lines: [`P4.5 预演检查（共 ${segments.length} 段）`], fails, warns }),
  }
}

// ============================================================================
// 6. 投喂稿一键防穿帮清洗（原 autofix_feed.py）
// ============================================================================

const EARLY_NEG_RE = /[，,、\s]*(?:无文字水印|无文字|无水印|无字幕|无乱码)/g

function insertAfterSection(linesBuf, targetPrefix, blockToInsert) {
  if (!blockToInsert.length) return linesBuf
  const res = []
  let inserted = false
  let i = 0
  while (i < linesBuf.length) {
    res.push(linesBuf[i])
    if (!inserted && linesBuf[i].trim().startsWith(targetPrefix)) {
      i++
      while (i < linesBuf.length && !linesBuf[i].trim().startsWith('【')) {
        res.push(linesBuf[i])
        i++
      }
      res.push(...blockToInsert)
      inserted = true
      continue
    }
    i++
  }
  return inserted ? res : [...blockToInsert, ...res]
}

export function autofixFeedText(text) {
  const src = String(text || '')
  const collectedBans = []
  const styleBlock = []
  const perfBlock = []
  const otherLines = []
  let curTag = null

  for (const raw of src.split(/\r?\n/)) {
    const s = raw.trim()
    if (s.startsWith('【STYLE｜') || s.startsWith('【STYLE|')) {
      curTag = 'STYLE'; styleBlock.push(raw); continue
    }
    if (s.startsWith('【PERFORMANCE｜') || s.startsWith('【PERFORMANCE|')) {
      curTag = 'PERF'; perfBlock.push(raw); continue
    }
    if (s.startsWith('【')) curTag = 'OTHER'

    if (curTag === 'STYLE') {
      if (s.startsWith('针对性禁项')) {
        collectedBans.push(s.replace(/^针对性禁项\s*[:：]\s*/, '').replaceAll(' / ', '、'))
        continue
      }
      styleBlock.push(raw)
      continue
    }
    if (curTag === 'PERF') {
      let line = raw
      const mBan = line.match(/[，,；;]?\s*(严禁[^，。；\n]+)/)
      if (mBan) {
        collectedBans.push(mBan[1])
        line = (line.slice(0, mBan.index) + line.slice(mBan.index + mBan[0].length)).replace(/[，,；;\s]+$/, '')
      }
      if (line.trim()) perfBlock.push(line)
      continue
    }
    otherLines.push(raw)
  }

  let outLines = []
  let inBanSection = false
  let removedCount = collectedBans.length

  for (const raw of otherLines) {
    const s = raw.trim()
    if (s.startsWith('【强制禁止项】')) {
      inBanSection = true
      let line = raw
      if (collectedBans.length) {
        line = `${line.replace(/。+$/, '')}，${collectedBans.join('、')}。`
      }
      if (!line.includes('水印') && !line.includes('字幕')) {
        line = `${line.replace(/。+$/, '')}，禁止任何字幕、文字、乱码或水印。`
      }
      outLines.push(line)
      continue
    }
    if (s.startsWith('【') && !s.startsWith('【强制禁止项】')) inBanSection = false
    if (!inBanSection && EARLY_NEG_RE.test(raw)) {
      EARLY_NEG_RE.lastIndex = 0
      const newLine = raw.replace(EARLY_NEG_RE, '').replace(/([：:])[，,、\s]+/g, '$1')
      if (newLine !== raw) removedCount++
      outLines.push(newLine)
    } else {
      EARLY_NEG_RE.lastIndex = 0
      outLines.push(raw)
    }
  }

  if (!inBanSection && collectedBans.length && !outLines.some(l => l.trim().startsWith('【强制禁止项】'))) {
    outLines.push(`【强制禁止项】：${collectedBans.join('、')}，禁止任何字幕、文字、乱码或水印。`)
  }
  outLines = insertAfterSection(outLines, '【画幅风格】', styleBlock)
  outLines = insertAfterSection(outLines, '【核心人物】', perfBlock)

  const fixed = outLines.join('\n') + (src.endsWith('\n') ? '\n' : '')
  const changed = fixed !== src
  const report = changed
    ? `已自动修正投喂稿：归拢/清理 ${removedCount} 处禁项并校准栏目顺序`
    : '未发现需要修正的位置'
  return { fixed, changed, removedCount, report }
}
