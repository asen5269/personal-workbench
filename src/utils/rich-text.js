// 备注以前是纯文本，现在是富文本（HTML）。旧的纯文本按行转成段落再显示或编辑。
const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export const isHtml = value => /^\s*<(p|h\d|ul|ol|blockquote|pre|img|div)[\s>]/i.test(value || '')
export function notesHtml(value) {
  if (!value) return ''
  if (isHtml(value)) return value
  return String(value).split('\n').map(line => `<p>${escape(line)}</p>`).join('')
}
/** 编辑器里没写任何东西时（只有空段落）当作没有备注 */
export const isEmptyHtml = html => !html || (!/<img\s/i.test(html) && !html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, '').trim())
