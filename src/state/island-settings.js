import { reactive, watch } from 'vue'
import { normalizeDock } from './island-dock.js'

// 灵动岛偏好：是否显示、固定展开、哪些类型的活动会出现在岛上。存在浏览器里，并随客户端设置一起备份。
const KEY = 'workbench-island-settings'
export const ISLAND_KINDS = [
  ['download', '视频下载'], ['transcribe', '语音转写'], ['rewrite', 'AI 改写'], ['image', '图片生成'], ['video', '视频生成'], ['publish', '发布'], ['notice', '提醒'], ['wechat', '微信未读'], ['qq', 'QQ 未读'],
]
export const ISLAND_SKINS = [
  ['black', '经典黑', '#0b0c0d'], ['cream', '奶油', '#f7f0e4'], ['glass-light', '毛玻璃·浅', 'linear-gradient(135deg, #fff, #dfe3ea)'],
  ['glass-dark', '毛玻璃·深', 'linear-gradient(135deg, #4a4d57, #1e1e24)'], ['cloud', '悬浮云', 'linear-gradient(135deg, #fff 30%, #c9b6ff 70%, #ffb3cf)'],
]
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) ?? {} } catch { return {} } }
const saved = read()

export const islandSettings = reactive({
  enabled: saved.enabled !== false,
  pinned: saved.pinned === true,
  peek: saved.peek !== false,
  keepAlive: saved.keepAlive === true,
  hover: saved.hover !== false,
  // 形态：notch 贴着屏幕顶边（有刘海的 Mac 包住刘海）| capsule 浮在屏幕顶部的药丸（macOS 与 Windows 均支持）
  shape: saved.shape === 'capsule' ? 'capsule' : 'notch',
  // 皮肤：经典黑 | 奶油 | 毛玻璃·浅 | 毛玻璃·深 | 悬浮云
  skin: ISLAND_SKINS.some(([id]) => id === saved.skin) ? saved.skin : 'black',
  // 自定义位置（逻辑像素：{ x, y } 水平中心与顶边）；null 表示默认屏幕顶部居中
  position: saved.position && Number.isFinite(saved.position.x) && Number.isFinite(saved.position.y)
    ? { x: Math.round(saved.position.x), y: Math.round(saved.position.y) }
    : null,
  // 旧版本（没有 dockVersion）保存的菜单里没有“速记”：补在最前面
  dock: normalizeDock(saved.dockVersion === 2 || !Array.isArray(saved.dock) ? saved.dock : ['capture', ...saved.dock.filter(id => id !== 'capture')]),
  dockVersion: 2,
  kinds: Object.fromEntries(ISLAND_KINDS.map(([kind]) => [kind, saved.kinds?.[kind] !== false])),
})
watch(islandSettings, value => { try { localStorage.setItem(KEY, JSON.stringify(value)) } catch {} }, { deep: true })

/** 没有登记过的类型默认显示 */
export const islandKindEnabled = kind => islandSettings.kinds[kind] !== false
