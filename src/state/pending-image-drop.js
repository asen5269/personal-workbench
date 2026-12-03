import { ref } from 'vue'

// 跨窗口图片拖放中转：灵动岛或桌宠把图片暂存到后端后，发来 drop-image:<target>:<stageId>；
// 主窗口跳到对应页面，由目标页面消费并自动填入表单。
export const pendingImageDrop = ref(null) // { target: 'reverse' | 'generate', stageId: string, ts: number }

export function dispatchImageDropAction(actionId, router) {
  const match = /^drop-image:(reverse|generate):([0-9a-f-]{36})$/i.exec(String(actionId || ''))
  if (!match) return false
  const [, target, stageId] = match
  pendingImageDrop.value = { target, stageId, ts: Date.now() }
  const routeName = target === 'reverse' ? 'image-reverse' : 'image-studio'
  router?.push({ name: routeName })
  return true
}

function dataUrlToFile(dataUrl, name, mime) {
  const [header, body = ''] = String(dataUrl || '').split(',')
  const actualMime = mime || header.match(/data:([^;]+)/)?.[1] || 'image/png'
  const binary = atob(body)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new File([bytes], name || 'image.png', { type: actualMime })
}

export async function consumePendingImageDrop(target) {
  const current = pendingImageDrop.value
  if (!current || current.target !== target) return []
  pendingImageDrop.value = null
  const response = await fetch(`/api/images/drop-stage/${encodeURIComponent(current.stageId)}`)
  const data = await response.json().catch(() => ({}))
  if (!response.ok || !Array.isArray(data.files)) {
    throw new Error(data.error || '读取拖入的图片失败')
  }
  return data.files.map(item => dataUrlToFile(item.dataUrl, item.name, item.mime))
}
