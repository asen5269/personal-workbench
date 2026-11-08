import { ref } from 'vue'

// 跨组件的界面请求：比如从信息管理页面直接打开「设置 → 密码加密」。
export const settingsRequest = ref(null) // { tab, at }
export function openSettings(tab = 'basic') { settingsRequest.value = { tab, at: Date.now() } }

export const paletteOpen = ref(false)
// 从全局搜索跳到某个页面时加一，让目标页面重新挂载并读取 URL 里的定位参数
export const jump = ref(0)

// 顶栏番茄钟弹出层
export const focusOpen = ref(false)
