import { reactive, watch } from 'vue'
import { currentTheme } from './theme.js'

// 壁纸：无 / 每日必应 / 自己上传的图片 / 内置的流光 / 跟随主题色的渐变。图片存在服务端数据库里，随备份走。
// 晶透主题离不开壁纸：选了「不使用」时自动用流光。
const KEY = 'workbench-wallpaper'
export const GRADIENTS = [
  { id: 'flow', name: '流光' },
  { id: 'aurora', name: '极光' },
  { id: 'dawn', name: '晨雾' },
  { id: 'dusk', name: '暮色' },
]
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {} } catch { return {} } }
export const wallpaper = reactive({ source: 'none', veil: 72, blur: 8, version: 0, bing: null, ...read() })
export const isGlass = () => currentTheme.value.startsWith('glass')
/** 实际生效的壁纸来源 */
export const effectiveSource = () => (wallpaper.source === 'none' && isGlass() ? 'flow' : wallpaper.source)
/** 实际生效的壁纸图片地址；渐变壁纸由主题色生成，没有图片 */
export async function wallpaperImageUrl() {
  const source = effectiveSource()
  if (source === 'image') return `/api/wallpaper?v=${wallpaper.version}`
  if (source === 'bing') return bingUrl()
  if (source === 'flow') return '/wallpapers/flow.svg'
  return null
}
watch(currentTheme, () => apply())
watch(() => [wallpaper.source, wallpaper.veil, wallpaper.blur, wallpaper.version], () => {
  const { bing, ...rest } = wallpaper
  try { localStorage.setItem(KEY, JSON.stringify(rest)) } catch {}
  apply()
})

let bingRequest
async function bingUrl() {
  if (wallpaper.bing) return wallpaper.bing.url
  bingRequest ||= fetch('/api/wallpaper/bing').then(r => (r.ok ? r.json() : null)).catch(() => null).finally(() => { bingRequest = null })
  wallpaper.bing = await bingRequest
  return wallpaper.bing?.url
}

export async function apply() {
  const root = document.documentElement, style = root.style
  root.classList.remove('has-wallpaper')
  delete root.dataset.wallpaper
  style.removeProperty('--wallpaper-bg')
  const source = effectiveSource()
  if (source === 'none') return
  let image = ''
  if (source === 'image') image = `url("/api/wallpaper?v=${wallpaper.version}")`
  else if (source === 'bing') { const url = await bingUrl(); if (!url || effectiveSource() !== 'bing') return; image = `url("${url}")` }
  else root.dataset.wallpaper = source
  if (image) style.setProperty('--wallpaper-bg', `${image} center/cover no-repeat, var(--color-page)`)
  style.setProperty('--wallpaper-veil', wallpaper.veil + '%')
  style.setProperty('--wallpaper-blur', wallpaper.blur + 'px')
  root.classList.add('has-wallpaper')
}

export async function uploadWallpaper(file) {
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/avif'].includes(file.type) || file.size > 8 * 1024 * 1024) throw Error('请选择 8MB 以内的 JPG、PNG、WebP 或 AVIF 图片')
  const response = await fetch('/api/wallpaper', { method: 'PUT', headers: { 'Content-Type': file.type }, body: file })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(data.error || '上传失败')
  wallpaper.version = Date.now()
  wallpaper.source = 'image'
}
export async function removeWallpaperImage() {
  await fetch('/api/wallpaper', { method: 'DELETE' })
  if (wallpaper.source === 'image') wallpaper.source = 'none'
  wallpaper.version = 0
}

if (typeof document !== 'undefined') apply()
