// 导航结构：顶部一级域菜单 + 左侧二级聚焦菜单。标题统一取自 router.js。
export const navIcons = {
  overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  'media-works': 'M3 5h18v14H3z M10 9l5 3-5 3z',
  'media-jobs': 'M3 11l18-8-8 18-2-8z M11 13L21 3',
  'media-accounts': 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M20 8v6 M17 11h6',
  'media-metrics': 'M4 19h16 M7 16v-5 M12 16V7 M17 16v-8',
  parse: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  'agent-studio': 'M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z',
  'image-studio': 'M4 4h16v16H4z M4 16l5-5 4 4 3-3 4 4 M15 8h.01 M18 2v3 M16.5 3.5h3',
  'pet-studio': 'M14.7 13.5c-1.1-2-1.44-2.5-2.7-2.5s-1.74.76-2.84 2.75c-.94 1.7-2.85 1.84-3.32 3.29-.1.27-.15.68-.14.96 0 1.18.79 2 1.8 2 1.26 0 3-1 4.5-1s3.24 1 4.5 1c1.01 0 1.8-.82 1.8-2 0-.28-.05-.7-.15-.96-.47-1.45-2.51-1.84-3.45-3.54z M19.78 8c-.74.01-1.56.75-2 1.87-.52 1.33-.28 2.7.54 3.05.82.35 1.98-.4 2.42-1.78.52-1.34.27-2.7-.54-3.06A1 1 0 0 0 19.78 8z M9.47 9c.06 0 .11 0 .17-.01.94-.13 1.53-1.35 1.32-2.72C10.75 4.97 9.9 4 9.02 4c-.06 0-.11 0-.16.01-.95.13-1.54 1.35-1.32 2.72C7.74 8.03 8.59 9 9.47 9z M16.46 6.73c.21-1.37-.38-2.59-1.32-2.72A1.2 1.2 0 0 0 14.97 4c-.88 0-1.73.97-1.93 2.27-.21 1.37.38 2.59 1.32 2.72.05.01.11.01.16.01.89 0 1.73-.97 1.94-2.27z M5.69 12.92c.82-.35 1.05-1.72.54-3.05C5.79 8.74 4.96 8 4.22 8c-.14 0-.28.03-.41.08-.82.35-1.05 1.72-.54 3.05.44 1.13 1.27 1.87 2.01 1.87.14 0 .28-.03.41-.08z',
  'image-reverse': 'M4 8V6a2 2 0 0 1 2-2h2 M4 16v2a2 2 0 0 0 2 2h2 M16 4h2a2 2 0 0 1 2 2v2 M16 20h2a2 2 0 0 0 2-2v-2 M8 9h8 M8 12h8 M8 15h5',
  'video-studio': 'M3 6h13v12H3z M16 10l5-3v10l-5-3 M7 10l4 2-4 2z M20 2v3 M18.5 3.5h3',
  'drama-studio': 'M4 5h16v14H4z M8 5v14 M16 5v14 M4 10h4 M16 10h4 M4 14h4 M16 14h4 M11 9l4 3-4 3z',
  rewrite: 'M15 4V2 M15 16v-2 M8 9h2 M20 9h2 M17.8 11.8 19 13 M15 9h.01 M17.8 6.2 19 5 M3 21l9-9 M12.2 6.2 11 5',
  tasks: 'M9 5h12 M9 12h12 M9 19h12 M3 5l1 1 2-2 M3 12l1 1 2-2 M3 19l1 1 2-2',
  calendar: 'M4 5h16v15H4z M4 10h16 M8 3v4 M16 3v4 M8 14h2 M14 14h2 M8 17h2',
  notes: 'M5 3h14v18H5z M9 8h6 M9 12h6 M9 16h4',
  canvas: 'M3 4h7v6H3z M14 14h7v6h-7z M10 7h2a3 3 0 0 1 3 3v4',
  'ai-assets': 'M4 5h7v6H4z M13 5h7v6h-7z M4 13h7v6H4z M13 13h7v6h-7z',
  info: 'M4 4h16v16H4z M8 9h8 M8 13h8 M8 17h5',
  bookshelf: 'M4 3h6v18H4z M14 3h6v18h-6z',
  library: 'M3 7h18v13H3z M3 7V4h6l3 3 M8 12h8 M8 16h5',
  finance: 'M3 17l6-6 4 4 8-8 M15 7h6v6',
  knowledge: 'M6 4h11a2 2 0 0 1 2 2v13a1 1 0 0 1-1 1H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M8 8h7 M8 12h7 M8 16h4',
  customers: 'M4 4h16v16H4z M15 9h3 M15 13h3 M7 16c0-4 6-4 6 0 M12 9a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  'image-tools': 'M4 4h16v16H4z M4 16l5-5 4 4 3-3 4 4 M8 8h.01',
  'gif-maker': 'M3 5h18v14H3z M7 5v14 M17 5v14 M3 10h4 M17 10h4 M3 14h4 M17 14h4 M10 9l5 3-5 3z',
  'file-tools': 'M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 17h5',
  'test-video': 'M3 5h18v14H3z M10 9l5 3-5 3z',
  food: 'M4 3v7h5V3 M6.5 10v11 M17 3v18 M17 3c-4 4-4 9 0 9',
  logs: 'M4 5h16v14H4z M8 9h8 M8 13h8 M8 17h5',
}

// 顶部一级横向菜单：单页域（无 children）自动隐藏左侧栏，多页域在左侧栏展示二级菜单
export const topNavDomains = [
  { id: 'overview', title: '总览', route: 'overview', icon: navIcons.overview },
  {
    id: 'media-master',
    title: '自媒体',
    defaultRoute: 'media-works',
    icon: 'M3 5h18v14H3z M10 9l5 3-5 3z',
    children: ['media-works', 'media-jobs', 'media-accounts', 'media-metrics', 'parse', 'rewrite'],
  },
  {
    id: 'ai-studio',
    title: 'AI 创作',
    defaultRoute: 'image-studio',
    icon: 'M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z',
    children: ['agent-studio', 'image-studio', 'image-reverse', 'video-studio', 'canvas', 'ai-assets', 'pet-studio'],
  },
  { id: 'novel', title: '小说创作', route: 'bookshelf', icon: navIcons.bookshelf },
  { id: 'drama', title: '剧本工坊', route: 'drama-studio', icon: navIcons['drama-studio'] },
  { id: 'finance', title: '金融看板', route: 'finance', icon: navIcons.finance },
  {
    id: 'personal-space',
    title: '个人空间',
    defaultRoute: 'tasks',
    icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21v-2c0-4 3-6 8-6s8 2 8 6v2',
    children: ['tasks', 'calendar', 'notes', 'knowledge', 'info', 'library'],
  },
  {
    id: 'toolbox',
    title: '工具箱',
    defaultRoute: 'image-tools',
    icon: 'M4 7h16v14H4z M9 7V3h6v4 M4 12h16 M10 12v3h4v-3',
    children: ['image-tools', 'file-tools', 'gif-maker', 'test-video', 'food'],
  },
  {
    id: 'other',
    title: '其他',
    defaultRoute: 'customers',
    icon: 'M4 6h16 M4 12h16 M4 18h16',
    children: ['customers', 'logs'],
  },
]

export function domainForRoute(routeName) {
  return topNavDomains.find(d => d.route === routeName || d.children?.includes(routeName)) || topNavDomains[0]
}

// 兼容保留
export const navTree = topNavDomains
