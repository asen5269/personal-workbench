// 图片生成 / 视频生成页的参考图状态保持：
// 1. 模块级响应式引用：切换页面再切回时，手动上传图和资产库图 100% 原样保留；
// 2. 对来自资产库（带 assetId）的参考图，额外在 localStorage 存轻量索引，刷新页面后也能自动恢复。
import { ref, watch } from 'vue'
import { assetToDataUrl } from './ai-assets.js'

const IMAGE_REFS_KEY = 'workbench-image-studio-asset-refs'
const VIDEO_REF_KEY = 'workbench-video-studio-asset-ref'

export const imageReferences = ref([]) // [{ id, name, dataUrl, assetId? }]
export const videoReference = ref(null) // { name, dataUrl, assetId? } | null

let imageHydrated = false
let videoHydrated = false

watch(imageReferences, list => {
  try {
    const saved = list.filter(r => r.assetId).map(r => ({ assetId: r.assetId, name: r.name }))
    localStorage.setItem(IMAGE_REFS_KEY, JSON.stringify(saved))
  } catch {}
}, { deep: true })

watch(videoReference, item => {
  try {
    if (item?.assetId) localStorage.setItem(VIDEO_REF_KEY, JSON.stringify({ assetId: item.assetId, name: item.name }))
    else localStorage.removeItem(VIDEO_REF_KEY)
  } catch {}
})

export async function restoreImageAssetRefs() {
  if (imageHydrated || imageReferences.value.length) { imageHydrated = true; return }
  imageHydrated = true
  let saved = []
  try { saved = JSON.parse(localStorage.getItem(IMAGE_REFS_KEY)) || [] } catch {}
  if (!Array.isArray(saved) || !saved.length) return
  for (const item of saved.slice(0, 5)) {
    if (!item?.assetId) continue
    try {
      const dataUrl = await assetToDataUrl({ id: item.assetId })
      if (!imageReferences.value.some(r => r.assetId === item.assetId)) {
        imageReferences.value.push({ id: crypto.randomUUID(), assetId: item.assetId, name: item.name || '资产', dataUrl })
      }
    } catch { /* 资产已被删除则静默跳过 */ }
  }
}

export async function restoreVideoAssetRef() {
  if (videoHydrated || videoReference.value) { videoHydrated = true; return }
  videoHydrated = true
  let saved = null
  try { saved = JSON.parse(localStorage.getItem(VIDEO_REF_KEY)) } catch {}
  if (!saved?.assetId) return
  try {
    const dataUrl = await assetToDataUrl({ id: saved.assetId })
    if (!videoReference.value) videoReference.value = { assetId: saved.assetId, name: saved.name || '资产', dataUrl }
  } catch {}
}
