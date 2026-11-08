import { ref } from 'vue'

// 主题的颜色只写在 src/css/theme.css；这里只登记名称、说明与图标。
export const themes = [
  { id: 'green', name: '薄荷庭院', note: '清新浅绿 · 专注日常', icon: 'M12 21V11m0 5C4 16 3 10 3 5c6 0 9 3 9 8 0-7 4-10 9-10 0 7-2 12-9 13' },
  { id: 'blue', name: '晴空来信', note: '澄澈蓝色 · 安静有序', icon: 'M7 18h11a4 4 0 0 0 .5-8A6 6 0 0 0 7 8a5 5 0 0 0 0 10Z' },
  { id: 'violet', name: '紫藤花信', note: '淡雅紫藤 · 温柔安静', icon: 'M12 3v4m0 0c-2 0-3 1.5-3 3s1 2 3 2 3-.5 3-2-1-3-3-3Zm0 5v4m0 0c-2 0-3 1.5-3 3s1 2 3 2 3-.5 3-2-1-3-3-3Zm0 5v3' },
  { id: 'pink', name: '草莓奶霜', note: '软萌粉色 · 一点甜意', icon: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z' },
  { id: 'red', name: '胭脂暖白', note: '深胭脂红 · 温润克制', icon: 'm12 3 8 7-8 11L4 10l8-7ZM4 10h16M8 6l4 15 4-15' },
  { id: 'orange', name: '落日橘光', note: '温暖橙色 · 活力满格', icon: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0' },
  { id: 'mono', name: '黑白之间', note: '黑色侧栏 · 白底黑字', icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 0v18M12 3a9 9 0 0 1 0 18Z' },
  { id: 'glass', name: '晶透', note: '毛玻璃卡片 · 跟随壁纸取色', icon: 'M4 7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7Zm4 1 3 3m-3 1 7-7' },
  { id: 'glass-night', name: '晶透 · 夜', note: '深色毛玻璃 · 跟随壁纸取色', icon: 'M4 7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7Zm11 3.5A3.5 3.5 0 1 1 11.5 7a2.8 2.8 0 0 0 3.5 3.5Z' },
  { id: 'night', name: '夜航', note: '深色界面 · 夜间不刺眼', icon: 'M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5Z' },
]

const STORAGE_KEY = 'workbench-theme'
const DEFAULT_THEME = 'green'

function stored() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) } catch { return null }
}

function valid(id) {
  return themes.some(theme => theme.id === id) ? id : DEFAULT_THEME
}

export const currentTheme = ref(valid(stored()))

function apply(id) {
  document.documentElement.dataset.theme = id
  // 旧版本把颜色变量写进了 html 的行内样式，清掉以免覆盖 theme.css
  // （壁纸的 --wallpaper-* 是运行时写入的，要保留）
  const style = document.documentElement.style
  for (const name of [...style]) if (name.startsWith('--') && !name.startsWith('--wallpaper-')) style.removeProperty(name)
}

apply(currentTheme.value)

/** 切换并保存主题；保存失败时仍切换当前页面，并把错误抛给调用方提示。 */
export function setTheme(id) {
  const next = valid(id)
  currentTheme.value = next
  apply(next)
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
}
