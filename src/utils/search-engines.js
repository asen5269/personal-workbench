// 网页搜索引擎。key 是快捷前缀：输入「gh vue」直接用 GitHub 搜 vue。
export const ENGINES = [
  { id: 'baidu', name: '百度', key: 'bd', url: 'https://www.baidu.com/s?wd=%s' },
  { id: 'bing', name: '必应', key: 'by', url: 'https://cn.bing.com/search?q=%s' },
  { id: 'google', name: 'Google', key: 'gg', url: 'https://www.google.com/search?q=%s' },
  { id: 'zhihu', name: '知乎', key: 'zh', url: 'https://www.zhihu.com/search?type=content&q=%s' },
  { id: 'bilibili', name: 'B站', key: 'bl', url: 'https://search.bilibili.com/all?keyword=%s' },
  { id: 'xhs', name: '小红书', key: 'xhs', url: 'https://www.xiaohongshu.com/search_result?keyword=%s' },
  { id: 'github', name: 'GitHub', key: 'gh', url: 'https://github.com/search?q=%s' },
  { id: 'douban', name: '豆瓣', key: 'db', url: 'https://www.douban.com/search?q=%s' },
]

/** 解析输入：前缀命中某个引擎时用它，否则用当前引擎。输入的是网址时直接打开。 */
export function resolveSearch(input, current) {
  const text = input.trim()
  if (!text) return null
  if (/^https?:\/\/\S+$/i.test(text)) return { url: text, engine: null, query: text }
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(text) && !/\s/.test(text) && /\.[a-z]{2,}(\/|$)/i.test(text)) return { url: 'https://' + text, engine: null, query: text }
  const [head, ...rest] = text.split(/\s+/)
  const byKey = rest.length ? ENGINES.find(e => e.key === head.toLowerCase()) : null
  const engine = byKey || ENGINES.find(e => e.id === current) || ENGINES[0]
  const query = byKey ? rest.join(' ') : text
  return { url: engine.url.replace('%s', encodeURIComponent(query)), engine, query }
}
