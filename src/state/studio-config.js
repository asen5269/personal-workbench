// 图片生成、视频生成用的接口配置，在“设置 → 模型配置”里填写，具体存储见 model-config.js。
// 图片、视频模型常常用不同的服务商或不同的 Key，所以和语言模型分开存；也可以沿用语言模型的地址和 Key。
import { readModelConfig, listEnabledModels, isConfigured } from './model-config.js'

export const readStudioConfig = (kind, modelId = '') => readModelConfig(kind, modelId)

export const listStudioModels = kind => listEnabledModels(kind)

export const studioConfigured = config => isConfigured(config)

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
