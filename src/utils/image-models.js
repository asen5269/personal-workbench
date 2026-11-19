// 按用户填的图片模型名，判断这个模型支持哪些参数：页面据此显示、收起和约束选项，后端据此拒绝明显不支持的参数。
// 依据 OpenAI 官方文档：
//   gpt-image-2.6 系列（sunburst / flare）：任意尺寸、质量含 xhigh / max、输出 GIF 和 SVG、复杂度（complexity）、透明背景；
//   gpt-image-2.5 系列：任意尺寸、质量含 xhigh / max、透明背景，没有 GIF / SVG / 复杂度；
//   gpt-image-2：任意尺寸，质量只有 low / medium / high，不支持透明背景（官方标注为预览，第三方文档称已返回 400），没有 GIF / SVG / 复杂度；
//   gpt-image-1.5、gpt-image-1、gpt-image-1-mini 等更老的：只支持 1024x1024、1536x1024、1024x1536 三种固定尺寸。
// 名字里认不出版本的（国内兼容 OpenAI 协议的模型、网关自己起的别名）无法判断，按完整能力显示，不支持的参数服务商会报错。
import { RATIOS, TIERS } from './image-size.js'

export const STANDARD_SIZES = ['1024x1024', '1536x1024', '1024x1536']
const FIXED_RATIOS = ['auto', '1:1', '3:2', '2:3']
const BASIC_QUALITIES = ['auto', 'low', 'medium', 'high']
const ALL_QUALITIES = ['auto', 'low', 'medium', 'high', 'xhigh', 'max']
const RASTER = ['', 'png', 'jpeg', 'webp']
const ALL_FORMATS = [...RASTER, 'gif', 'svg']
export const FORMAT_LABELS = { png: 'PNG', jpeg: 'JPEG', webp: 'WebP', gif: 'GIF 动图', svg: 'SVG 矢量图' }

const full = { flexibleSize: true, ratios: RATIOS, tiers: TIERS, qualities: ALL_QUALITIES, formats: ALL_FORMATS, complexity: true, transparent: true }

/** 返回 { family, label, known, flexibleSize, ratios, tiers, qualities, formats, complexity, transparent }。 */
export function imageModelCaps(model) {
  const match = /gpt-image-(\d+(?:\.\d+)?)/i.exec(String(model || ''))
  if (!match) return { ...full, family: 'custom', label: '未识别的模型', known: false }
  const version = parseFloat(match[1])
  if (version >= 2.6) return { ...full, family: '2.6', label: 'gpt-image-2.6 系列', known: true }
  if (version >= 2.5) return { ...full, family: '2.5', label: 'gpt-image-2.5 系列', known: true, formats: RASTER, complexity: false }
  if (version >= 2) return { ...full, family: '2', label: 'gpt-image-2', known: true, qualities: BASIC_QUALITIES, formats: RASTER, complexity: false, transparent: false }
  return { family: '1', label: 'gpt-image-1 系列', known: true, flexibleSize: false, ratios: FIXED_RATIOS, tiers: ['1k'], qualities: BASIC_QUALITIES, formats: RASTER, complexity: false, transparent: true }
}

/**
 * 检查一次生成请求里有没有这个模型明确不支持的参数；有就返回中文说明，没有返回空字符串。
 * params 用后端整理过的字段：size、quality、background、outputFormat、complexity。没填的参数（undefined / 空）不检查。
 */
export function checkImageRequest(model, params) {
  const caps = imageModelCaps(model)
  const { size, quality, background, outputFormat, complexity } = params
  if (outputFormat && !caps.formats.includes(outputFormat)) {
    return `${caps.label}不支持输出${FORMAT_LABELS[outputFormat] || outputFormat}${outputFormat === 'gif' || outputFormat === 'svg' ? '（需要 gpt-image-2.6 系列）' : ''}`
  }
  if (complexity && !caps.complexity) return `${caps.label}不支持复杂度（仅 gpt-image-2.6 系列支持）`
  if (quality && quality !== 'auto' && !caps.qualities.includes(quality)) {
    return `${caps.label}不支持“${quality}”质量${quality === 'xhigh' || quality === 'max' ? '（超高和最高需要 gpt-image-2.5 及以上）' : ''}`
  }
  if (background === 'transparent') {
    if (!caps.transparent) return `${caps.label}不支持透明背景`
    // 官方文档只写了 png / webp；实测 2.6 上 GIF（1 位透明）和 SVG 也可以，只有 JPEG 一定报 400。这里只拦 JPEG，其他交给服务商判断
    if (outputFormat === 'jpeg') return `透明背景不支持 JPEG 输出，请改用 ${['png', 'webp', 'gif', 'svg'].filter(f => caps.formats.includes(f)).map(f => FORMAT_LABELS[f]).join('、')}`
  }
  if (size && size !== 'auto' && !caps.flexibleSize && !STANDARD_SIZES.includes(size)) {
    return `${caps.label}只支持 ${STANDARD_SIZES.join('、')} 三种固定尺寸`
  }
  return ''
}
