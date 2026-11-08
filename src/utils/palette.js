// 从图片像素里挑一个「主色」并生成可用的强调色。纯函数，方便测试。
//
// 做法：把有颜色的像素按色相分成 24 组，按「饱和度 × 像素数」加权，取权重最大的一组求平均色；
// 再换到 OKLCH，把亮度固定在浅色主题 / 深色主题各自好读的位置，彩度限制在 0.13～0.2，
// 超出 sRGB 色域时逐步降低彩度。几乎没有颜色的图片返回 null，由主题回落到默认色。

const toLinear = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const toGamma = c => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)

export function rgbToOklch([r, g, b]) {
  const [lr, lg, lb] = [r, g, b].map(v => toLinear(v / 255))
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return [L, Math.hypot(A, B), (Math.atan2(B, A) * 180) / Math.PI]
}

/** OKLCH 转 sRGB；超出色域返回 null */
export function oklchToRgb([L, C, H]) {
  const h = (H * Math.PI) / 180, A = C * Math.cos(h), B = C * Math.sin(h)
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  if (rgb.some(v => v < -0.0005 || v > 1.0005)) return null
  return rgb.map(v => Math.round(toGamma(Math.min(1, Math.max(0, v))) * 255))
}

const hex = rgb => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('')

/** 固定亮度、限制彩度，必要时降彩度直到落进 sRGB */
function tone(L, C, H) {
  for (let c = Math.min(0.2, Math.max(0.13, C)); c >= 0; c -= 0.005) {
    const rgb = oklchToRgb([L, c, H])
    if (rgb) return hex(rgb)
  }
  return hex(oklchToRgb([L, 0, H]))
}

/** 主色：像素是 RGBA 平铺数组（canvas 的 ImageData.data） */
export function dominantColor(pixels) {
  const bins = Array.from({ length: 24 }, () => ({ w: 0, r: 0, g: 0, b: 0 }))
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2]
    const max = Math.max(r, g, b), min = Math.min(r, g, b)
    const light = (max + min) / 510, chroma = (max - min) / 255
    if (chroma < 0.12 || light < 0.08 || light > 0.97) continue
    let hue
    if (max === r) hue = ((g - b) / (max - min) + 6) % 6
    else if (max === g) hue = (b - r) / (max - min) + 2
    else hue = (r - g) / (max - min) + 4
    const bin = bins[Math.floor((hue / 6) * 24) % 24], w = chroma * chroma
    bin.w += w; bin.r += r * w; bin.g += g * w; bin.b += b * w
  }
  // 相邻色相合并一下，避免一种颜色被切在两组之间
  let best = null, bestW = 0
  bins.forEach((_, i) => {
    const group = [bins[(i + 23) % 24], bins[i], bins[(i + 1) % 24]]
    const w = group.reduce((sum, x) => sum + x.w * (x === bins[i] ? 1 : 0.5), 0)
    if (w > bestW && bins[i].w > 0) { bestW = w; best = bins[i] }
  })
  if (!best || bestW < 0.6) return null
  return [best.r / best.w, best.g / best.w, best.b / best.w].map(Math.round)
}

/** 由主色生成强调色：light 用在浅色主题（白字 / 浅底上都清楚），dark 用在深色主题 */
export function accentFromColor(rgb) {
  const [, C, H] = rgbToOklch(rgb)
  return { light: tone(0.56, C, H), dark: tone(0.74, C * 0.9, H) }
}

export function accentFromPixels(pixels) {
  const color = dominantColor(pixels)
  return color ? accentFromColor(color) : null
}
