// 大模型接口配置（OpenAI 协议）：在“设置 → API 配置”里填写，只保存在当前浏览器，不同步到服务器。
export const AI_CONFIG_KEY = 'workbench-openai'

export function readAiConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(AI_CONFIG_KEY))
    return { baseUrl: '', apiKey: '', model: '', ...(saved && typeof saved === 'object' ? saved : {}) }
  } catch { return { baseUrl: '', apiKey: '', model: '' } }
}

export const aiConfigured = (config = readAiConfig()) => Boolean(config.baseUrl && config.apiKey && config.model)
