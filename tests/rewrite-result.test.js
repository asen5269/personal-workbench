import test from 'node:test'
import assert from 'node:assert/strict'
import { parseRewriteResult, composeRewriteResult, charCount, findPlaceholders } from '../src/utils/rewrite-result.js'

test('小红书结果拆成标题、正文和话题', () => {
  const text = '标题：熬夜党必看的 3 个入睡方法😴\n\n睡不着的第 30 天，我终于找到原因。\n\n1️⃣ 睡前一小时不看手机\n2️⃣ 卧室温度调低\n\n你们一般几点睡？\n\n#睡眠 #失眠 #熬夜 #睡眠'
  const result = parseRewriteResult(text, 'xiaohongshu')
  assert.equal(result.title, '熬夜党必看的 3 个入睡方法😴')
  assert.equal(result.tags, '#睡眠 #失眠 #熬夜')
  assert.equal(result.body, '睡不着的第 30 天，我终于找到原因。\n\n1️⃣ 睡前一小时不看手机\n2️⃣ 卧室温度调低\n\n你们一般几点睡？')
  assert.equal(result.summary, '')
  assert.equal(composeRewriteResult(result, 'xiaohongshu'), `${result.title}\n\n${result.body}\n\n${result.tags}`)
})

test('公众号结果拆成标题、摘要和正文，小标题留在正文里', () => {
  const text = '**标题：** 我用 18 天做完了报销系统\n摘要：没写过代码的人，靠什么把它做出来\n\n那天晚上……\n\n先把需求说清楚\n第二段正文'
  const result = parseRewriteResult(text, 'wechat')
  assert.equal(result.title, '我用 18 天做完了报销系统')
  assert.equal(result.summary, '没写过代码的人，靠什么把它做出来')
  assert.equal(result.body, '那天晚上……\n\n先把需求说清楚\n第二段正文')
  assert.equal(result.tags, '')
  assert.equal(composeRewriteResult(result, 'wechat'), `${result.title}\n\n${result.summary}\n\n${result.body}`)
})

test('格式不规范时尽量拆：代码块、“话题：”前缀、Windows 换行、多行话题', () => {
  const result = parseRewriteResult('```\r\n标题: 一个标题\r\n正文\r\n\r\n话题：#a #b\r\n#c\r\n```', 'xiaohongshu')
  assert.deepEqual(result, { title: '一个标题', summary: '', tags: '#a #b #c', body: '正文' })
  // 没按格式输出时，全部当正文，标题留空让用户自己填
  assert.deepEqual(parseRewriteResult('只有正文\n第二行', 'xiaohongshu'), { title: '', summary: '', tags: '', body: '只有正文\n第二行' })
  // 正文中间的“标题：”字样和夹在正文里的 # 不会被拆走
  const inner = parseRewriteResult('标题：T\n1\n2\n3\n4\n标题：这是正文里的\n用 #号 标记\n最后一句', 'xiaohongshu')
  assert.equal(inner.title, 'T')
  assert.match(inner.body, /标题：这是正文里的/)
  assert.equal(inner.tags, '')
})

test('口播稿不拆字段；字数按字符计，emoji 算一个', () => {
  assert.equal(parseRewriteResult('标题：x', 'douyin'), null)
  assert.equal(charCount('睡眠😴'), 3)
  assert.equal(charCount(''), 0)
})

test('找出稿子里的【待补】占位，写明要补什么', () => {
  const text = '标题：失眠的人都该看看\n\n我连续三周每天一点才睡，【待补：你自己的作息数据，一句话】。\n\n后来我换了做法，【待补：换了什么，以及效果】。\n\n【待补：】'
  assert.deepEqual(findPlaceholders(text), ['你自己的作息数据，一句话', '换了什么，以及效果', '内容'])
  assert.deepEqual(findPlaceholders('【待补:半角冒号也算】'), ['半角冒号也算'])
  // 没有占位、空值、跨行的括号都不算
  assert.deepEqual(findPlaceholders('这是一篇完整的稿子'), [])
  assert.deepEqual(findPlaceholders(''), [])
  assert.deepEqual(findPlaceholders(undefined), [])
  assert.deepEqual(findPlaceholders('【待补：写到一半\n换行了】'), [])
})
