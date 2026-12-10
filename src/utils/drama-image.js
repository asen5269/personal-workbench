// 剧本工坊生图工具：复用工作台 /api/images/generate 异步队列，支持把已生成角色/场景图转成参考图一起发送
import { imageSize } from './image-size.js'
import { imageModelCaps } from './image-models.js'
import { sanitizeDramaImagePrompt } from './drama-prompt.js'

async function urlToDataUrl(url) {
  if (!url) return null
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const blob = await res.blob()
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(blob.type)) return null
    if (blob.size > 15 * 1024 * 1024) return null
    return await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(new Error('参考图读取失败'))
      reader.readAsDataURL(blob)
    })
  } catch {
    return null
  }
}

export async function generateDramaImage({ config, prompt, aspectRatio = '16:9', referenceUrls = [] }) {
  const cleanPrompt = sanitizeDramaImagePrompt(prompt)
  if (!cleanPrompt) throw new Error('请先填写生图提示词')
  const caps = imageModelCaps(config?.model)
  const targetRatio = caps.ratios.includes(aspectRatio) ? aspectRatio : (aspectRatio === '9:16' ? '2:3' : '3:2')
  const size = imageSize(targetRatio, '1k')

  const references = []
  for (const url of referenceUrls.slice(0, 4)) {
    const dataUrl = await urlToDataUrl(url)
    if (dataUrl) references.push(dataUrl)
  }

  // 后端同时最多跑几个生图任务，满了会回 429：这里排队等空位，最多等 5 分钟
  const body = JSON.stringify({ config, prompt: cleanPrompt, n: 1, size, references })
  const queueDeadline = Date.now() + 300000
  let res
  let created
  for (;;) {
    res = await fetch('/api/images/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
    created = await res.json().catch(() => ({}))
    if (res.status !== 429 || Date.now() > queueDeadline) break
    await new Promise(resolve => setTimeout(resolve, 3000))
  }
  if (!res.ok || !created.id) throw new Error(created.error || '提交生图任务失败')

  const deadline = Date.now() + 240000
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 2000))
    const pollRes = await fetch(`/api/images/jobs/${encodeURIComponent(created.id)}`)
    const pollData = await pollRes.json().catch(() => ({}))
    if (!pollRes.ok) throw new Error(pollData.error || '查询生图进度失败')
    if (pollData.status === 'running') continue
    if (pollData.status === 'failed') throw new Error(pollData.error || '生成失败')
    const item = pollData.items?.[0]
    if (!item?.id) throw new Error('生图完成但未返回图片')
    return `/api/images/${encodeURIComponent(item.id)}/file`
  }
  throw new Error('生成超时，请到「图片生成」历史查看结果')
}
