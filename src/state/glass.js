import { watch } from 'vue'
import { currentTheme } from './theme.js'
import { wallpaper, isGlass, wallpaperImageUrl } from './wallpaper.js'
import { accentFromPixels } from '../utils/palette.js'

// 晶透主题：从当前壁纸里取主色，生成浅色、深色两档强调色，写成 :root 上的 --glass-accent / --glass-accent-dark。
// 取色失败（跨域图片、渐变壁纸、几乎没有颜色的图片）时删掉变量，theme.css 会回落到系统蓝。
const STYLE_ID = 'glass-accent'
const cache = new Map()

function loadPixels(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.decoding = 'async'
    img.onload = () => {
      try {
        const size = 48, canvas = document.createElement('canvas')
        canvas.width = canvas.height = size
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        ctx.drawImage(img, 0, 0, size, size)
        resolve(ctx.getImageData(0, 0, size, size).data)
      } catch (error) { reject(error) }
    }
    img.onerror = () => reject(Error('壁纸读取失败'))
    img.src = url
  })
}

function write(accent) {
  let el = document.getElementById(STYLE_ID)
  if (!accent) { el?.remove(); return }
  if (!el) { el = document.createElement('style'); el.id = STYLE_ID; document.head.append(el) }
  el.textContent = `:root{--glass-accent:${accent.light};--glass-accent-dark:${accent.dark}}`
}

let run = 0
export async function refreshGlassAccent() {
  const id = ++run
  if (!isGlass()) return
  const url = await wallpaperImageUrl()
  if (id !== run) return
  if (!url) return write(null)
  try {
    if (!cache.has(url)) cache.set(url, accentFromPixels(await loadPixels(url)))
    if (id === run) write(cache.get(url))
  } catch {
    cache.set(url, null)
    if (id === run) write(null)
  }
}

if (typeof document !== 'undefined') {
  watch(() => [currentTheme.value, wallpaper.source, wallpaper.version, wallpaper.bing?.url], refreshGlassAccent, { immediate: true })
}
