import { ref } from 'vue'

// 跨组件的界面请求：比如从信息管理页面直接打开「设置 → 密码加密」。
export const settingsRequest = ref(null) // { tab, focus, at }
// focus：打开“模型配置”时直接展开哪一行（chat / image / video）
export function openSettings(tab = 'basic', focus = '') { settingsRequest.value = { tab, focus, at: Date.now() } }

