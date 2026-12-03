// 小说 AI 封面生成：对接工作台异步生图队列（POST /api/images/generate → 轮询 /api/images/jobs/:id → /api/images/:id/file）
import { imageSize } from './image-size.js'
import { imageModelCaps } from './image-models.js'

export async function generateNovelCoverUrl(novel, config) {
  const caps = imageModelCaps(config.model)
  const chosenRatio = caps.ratios.includes('3:4') ? '3:4' : '2:3'
  const size = imageSize(chosenRatio, '1k')

  const prompt = [
    `中文长篇小说 3:4 竖版封面插画，题材：${novel.genre || '文学'}，书名意境：《${novel.title}》`,
    novel.subtitle || novel.premise ? `故事核心：${(novel.subtitle || novel.premise).slice(0, 140)}` : '',
    '构图饱满、主体人物或核心意象鲜明、电影级光影质感、高级出版物视觉，画面干净纯粹无任何文字和水印。',
  ].filter(Boolean).join('\n')

  const res = await fetch('/api/images/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config, prompt, n: 1, size }),
  })
  const created = await res.json().catch(() => ({}))
  if (!res.ok || !created.id) throw new Error(created.error || '提交生图任务失败')

  // 轮询异步生图任务，最多等待 3 分钟
  const deadline = Date.now() + 180000
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 2000))
    const pollRes = await fetch(`/api/images/jobs/${encodeURIComponent(created.id)}`)
    const pollData = await pollRes.json().catch(() => ({}))
    if (!pollRes.ok) throw new Error(pollData.error || '查询生图进度失败')
    if (pollData.status === 'running') continue
    if (pollData.status === 'failed') throw new Error(pollData.error || '封面生成失败')
    const item = pollData.items?.[0]
    if (!item?.id) throw new Error('生图完成但未返回图片')
    return `/api/images/${encodeURIComponent(item.id)}/file`
  }
  throw new Error('生成封面超时，请稍后重试')
}
