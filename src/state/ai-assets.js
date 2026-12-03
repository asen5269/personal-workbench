// AI 创作资产库状态与接口封装：在资产库页、无限画布、图片生成、视频生成间共享缓存。
import { ref } from 'vue'
import { api, post, readFileAsDataUrl } from './canvas.js'

export const ASSET_CATEGORIES = [
  { value: 'all', label: '全部' },
  { value: 'character', label: '角色' },
  { value: 'scene', label: '场景' },
  { value: 'prop', label: '道具' },
  { value: 'style', label: '风格' },
  { value: 'other', label: '其他' },
]

export const categoryLabel = value => ASSET_CATEGORIES.find(c => c.value === value)?.label || '其他'

export const aiAssets = ref([])
export const aiAssetsLoaded = ref(false)
let inflight = null

export async function loadAiAssets({ force = false } = {}) {
  if (aiAssetsLoaded.value && !force) return aiAssets.value
  if (inflight && !force) return inflight
  inflight = api('/api/ai-assets')
    .then(res => {
      aiAssets.value = Array.isArray(res.items) ? res.items : []
      aiAssetsLoaded.value = true
      return aiAssets.value
    })
    .finally(() => { inflight = null })
  return inflight
}

export async function uploadAiAsset({ name, category = 'other', tags = '', dataUrl }) {
  const item = await api('/api/ai-assets', post({ name, category, tags, dataUrl }))
  aiAssets.value = [item, ...aiAssets.value.filter(a => a.id !== item.id)]
  aiAssetsLoaded.value = true
  return item
}

export async function updateAiAsset(id, patch) {
  const item = await api('/api/ai-assets/' + encodeURIComponent(id), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  const idx = aiAssets.value.findIndex(a => a.id === id)
  if (idx >= 0) aiAssets.value[idx] = item
  else aiAssets.value = [item, ...aiAssets.value]
  return item
}

export async function deleteAiAsset(id) {
  await api('/api/ai-assets/' + encodeURIComponent(id), { method: 'DELETE' })
  aiAssets.value = aiAssets.value.filter(a => a.id !== id)
}

export async function assetToDataUrl(asset) {
  const response = await fetch(asset.url || `/api/ai-assets/${asset.id}/file`)
  if (!response.ok) throw Error('资产图片读取失败，文件可能已不存在')
  const blob = await response.blob()
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(blob.type)) throw Error('不支持的图片格式')
  if (blob.size > 20 * 1024 * 1024) throw Error('参考图超过 20MB')
  return readFileAsDataUrl(blob)
}
