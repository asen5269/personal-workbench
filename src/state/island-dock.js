// 灵动岛空闲时的快捷菜单（像 macOS 的 Dock）：可选的页面。id 是路由名，点击后主窗口跳到这个页面。
export const DOCK_ITEMS = [
  // capture 不是页面：点它在岛上打开“速记”（加待办 / 存笔记）
  { id: 'capture', label: '速记', color: '#ff6b35' },
  // color：取自 Apple 的系统色；底板是这个颜色上浅下深的细微渐变，没有高光和厚重阴影（像 iOS 17/18 的图标）
  { id: 'overview', label: '工作台', color: '#5e5ce6' },
  { id: 'tasks', label: '待办任务', color: '#30d158' },
  { id: 'calendar', label: '日历', color: '#ffffff' },
  { id: 'notes', label: '每日笔记', color: '#ffc40d' },
  { id: 'library', label: '资料库', color: '#0a84ff' },
  { id: 'bookshelf', label: '书架', color: '#a2845e' },
  { id: 'music', label: '音乐', color: '#ff375f' },
  { id: 'parse', label: '自媒体解析', color: '#30b0c7' },
  { id: 'rewrite', label: '稿子转写', color: '#bf5af2' },
  { id: 'image-studio', label: '图片生成', color: '#ff9f0a' },
  { id: 'video-studio', label: '视频生成', color: '#32ade6' },
  { id: 'media-jobs', label: '发布中心', color: '#7bbf2a' },
  { id: 'image-tools', label: '图片处理', color: '#2cc5a3' },
  { id: 'file-tools', label: '文件转换', color: '#8e8e93' },
  { id: 'info', label: '信息管理', color: '#636366' },
]
export const DOCK_MAX = 7
export const DEFAULT_DOCK = ['capture', 'overview', 'tasks', 'notes', 'library', 'music']
/** 快捷菜单里不是路由的项 */
export const DOCK_ACTIONS = ['capture']

/** 只保留认识的页面，去重，最多 DOCK_MAX 个；一个都没有时用默认的 */
export function normalizeDock(value) {
  const known = new Set(DOCK_ITEMS.map(item => item.id))
  const list = (Array.isArray(value) ? value : []).filter((id, index, all) => known.has(id) && all.indexOf(id) === index).slice(0, DOCK_MAX)
  return list.length ? list : [...DEFAULT_DOCK]
}
export const dockEntries = ids => normalizeDock(ids).map(id => DOCK_ITEMS.find(item => item.id === id))
