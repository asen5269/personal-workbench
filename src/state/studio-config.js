// 图片生成、视频生成各自的接口配置（OpenAI 协议）：接口地址、API Key、模型名称，只保存在当前浏览器。
// 和“设置 → API 配置”（对话模型）分开保存，因为图片、视频模型常常用不同的服务商或不同的 Key；也可以一键沿用那边的地址和 Key。
import { readAiConfig } from './ai-config.js'

export const STUDIO_KEYS = { image: 'workbench-image-api', video: 'workbench-video-api' }
export const STUDIO_DEFAULT_MODEL = { image: 'gpt-image-2', video: 'sora-2' }

export function readStudioConfig(kind) {
  try {
    const saved = JSON.parse(localStorage.getItem(STUDIO_KEYS[kind]))
    return { baseUrl: '', apiKey: '', model: '', ...(saved && typeof saved === 'object' ? saved : {}) }
  } catch { return { baseUrl: '', apiKey: '', model: '' } }
}

export function saveStudioConfig(kind, config) {
  localStorage.setItem(STUDIO_KEYS[kind], JSON.stringify({ baseUrl: config.baseUrl, apiKey: config.apiKey, model: config.model }))
}

export const studioConfigured = config => Boolean(config.baseUrl && config.apiKey && config.model)

/** “设置 → API 配置”里的地址和 Key，加上这类生成的默认模型名；对话那边没配置时地址和 Key 为空。 */
export function inheritedConfig(kind) {
  const { baseUrl, apiKey } = readAiConfig()
  return { baseUrl, apiKey, model: STUDIO_DEFAULT_MODEL[kind] }
}

export const fileToDataUrl = file => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(reader.result)
  reader.onerror = () => reject(Error('读取图片失败'))
  reader.readAsDataURL(file)
})

export const blobToDataUrl = fileToDataUrl

export const MAX_REFERENCE_BYTES = 20 * 1024 * 1024
export const REFERENCE_TYPES = ['image/png', 'image/jpeg', 'image/webp']

export function formatSeconds(total) {
  const s = Math.max(0, Math.floor(total))
  return s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`
}

export const formatTime = value => new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value))
