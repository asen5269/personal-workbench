// 语言模型的接口配置（OpenAI 协议）：在“设置 → 模型配置”里填写，具体存储见 model-config.js。
import { MODEL_KINDS, readModelConfig, isConfigured } from './model-config.js'

export const AI_CONFIG_KEY = MODEL_KINDS.chat.key

export const readAiConfig = () => readModelConfig('chat')

export const aiConfigured = (config = readAiConfig()) => isConfigured(config)
