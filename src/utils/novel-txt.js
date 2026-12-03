// 本地 TXT / MD 小说解码与智能分章工具（复用「本地阅读」与「剧本工坊」导入）

const CHAPTER_HEADING_RE = /^(?:第[零〇一二三四五六七八九十百千万两\d]+[章节卷回部篇][^\n]{0,65}|(?:序章|楔子|引子|前言|后记|尾声)[^\n]{0,40}|Chapter\s+\d+[^\n]{0,65})[ \t]*$/gm

export async function decodeNovelFile(file) {
  const bytes = await file.arrayBuffer()
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    text = new TextDecoder('gb18030').decode(bytes)
  }
  return text.replace(/\r\n?/g, '\n').replace(/\0/g, '').trim()
}

export function splitTxtChapters(rawText, fallbackTitle = '未命名小说') {
  const text = String(rawText || '').replace(/\r\n?/g, '\n').trim()
  if (!text) return []

  const matches = [...text.matchAll(CHAPTER_HEADING_RE)]
  const rawChunks = []

  if (matches.length) {
    const firstIdx = matches[0].index
    const preamble = text.slice(0, firstIdx).trim()
    if (preamble.length >= 120) {
      rawChunks.push({ title: '序章 · 引子', content: preamble })
    }
    for (let i = 0; i < matches.length; i++) {
      const start = matches[i].index
      const end = i + 1 < matches.length ? matches[i + 1].index : text.length
      const heading = matches[i][0].trim()
      const fullSlice = text.slice(start, end).trim()
      const bodyOnly = fullSlice.slice(heading.length).trim()
      rawChunks.push({ title: heading, content: fullSlice, bodyLen: bodyOnly.length })
    }
    // 过滤纯目录页标题（连续只有标题无正文的目录项），若全部都短则保留原样
    const richChunks = rawChunks.filter(c => (c.bodyLen ?? c.content.length) >= 20)
    const chosen = richChunks.length ? richChunks : rawChunks
    return chosen.map((c, idx) => ({
      id: `txt-ch-${idx + 1}`,
      idx: idx + 1,
      title: c.title || `${fallbackTitle} 第${idx + 1}章`,
      content: c.content,
      word_count: c.content.length,
    }))
  }

  // 无明确章节标题时，按段落切分为约 3500 字一节
  const chunkSize = 3500
  const chunks = []
  let pos = 0
  while (pos < text.length) {
    let end = Math.min(pos + chunkSize, text.length)
    if (end < text.length) {
      const nl = text.lastIndexOf('\n', end)
      if (nl > pos + 500) end = nl + 1
    }
    const piece = text.slice(pos, end).trim()
    if (piece) chunks.push(piece)
    pos = end
  }
  return chunks.map((content, idx) => ({
    id: `txt-part-${idx + 1}`,
    idx: idx + 1,
    title: chunks.length === 1 ? `${fallbackTitle} 全文` : `第 ${idx + 1} 节`,
    content,
    word_count: content.length,
  }))
}
