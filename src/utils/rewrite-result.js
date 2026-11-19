// 平台改写结果拆字段：模型按“标题：…”“摘要：…”、正文、末尾话题行的格式输出，这里拆成可以分别编辑、复制的字段。
// 小红书：标题 / 正文 / 话题；公众号：标题 / 摘要 / 正文。其他平台（口播稿）只有正文，不拆。

// 上限取自发布界面：小红书标题 20 字、正文 1000 字；公众号标题 64 字、摘要 120 字
export const RESULT_FIELDS = {
  xiaohongshu: { title: 20, body: 1000, tags: true },
  wechat: { title: 64, summary: 120 },
}

/** 按字符数计数，emoji 算一个字 */
export const charCount = value => [...(value || '')].length

const label = name => new RegExp(`^\\s*(?:\\*\\*)?${name}(?:\\*\\*)?\\s*[：:]\\s*(.*)$`)
const TITLE = label('标题'), SUMMARY = label('摘要'), TOPICS = label('话题')
const TAG_LINE = /^(?:#[^\s#]+\s*)+$/

/** 把整段结果拆成 { title, summary, tags, body }；不拆字段的平台返回 null。 */
export function parseRewriteResult(text, platform) {
  const spec = RESULT_FIELDS[platform]
  if (!spec) return null
  // 模型偶尔会把结果包进代码块
  const lines = String(text || '').replace(/\r\n?/g, '\n').replace(/^\s*```[^\n]*\n/, '').replace(/\n```\s*$/, '').split('\n')
  const take = (pattern, from = 0, to = lines.length) => {
    for (let i = from; i < Math.min(to, lines.length); i++) {
      const match = lines[i].match(pattern)
      if (match) { lines.splice(i, 1); return match[1].replace(/\*\*/g, '').trim() }
    }
    return ''
  }
  // 标题、摘要只在开头几行里找，避免把正文里“标题：”之类的字样误拆出去
  const title = take(TITLE, 0, 4)
  const summary = spec.summary ? take(SUMMARY, 0, 5) : ''

  const tags = []
  if (spec.tags) {
    // 从末尾往前收集只含 #话题 的行（允许“话题：”前缀），遇到正文就停
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim()
      if (!line) continue
      const content = line.match(TOPICS)?.[1] ?? line
      if (!TAG_LINE.test(content)) break
      tags.unshift(...content.split(/\s+/).filter(Boolean))
      lines.splice(i, 1)
    }
  }
  const body = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return { title, summary, tags: [...new Set(tags)].join(' '), body }
}

/** 把字段拼回一整段文字，用于“复制全部”和存为笔记。 */
export function composeRewriteResult(fields, platform) {
  const spec = RESULT_FIELDS[platform] || {}
  const parts = [fields.title, spec.summary ? fields.summary : '', fields.body, spec.tags ? fields.tags : '']
  return parts.map(part => (part || '').trim()).filter(Boolean).join('\n\n')
}

/** 想法出稿时，模型在缺少只有用户才知道的经历或数据的地方留下的占位：【待补：要补什么】。返回每处要补的内容。 */
export function findPlaceholders(text) {
  return [...String(text || '').matchAll(/【待补[:：]?([^】\n]*)】/g)].map(match => match[1].trim() || '内容')
}
