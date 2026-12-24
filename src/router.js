import { createRouter, createWebHistory } from 'vue-router'

// [name, path, 标题, 页面组件（按需加载）, 额外路由选项]
export const pageRoutes = [
  ['overview', '/', '总览', () => import('./pages/OverviewPanel.vue')],
  ['tasks', '/tasks', '待办任务', () => import('./pages/TasksPage.vue')],
  ['calendar', '/calendar', '日历', () => import('./pages/CalendarPage.vue')],
  ['customers', '/customers', '客户管理', () => import('./pages/CustomersPage.vue')],
  ['info', '/info', '信息管理', () => import('./pages/InfoPage.vue')],
  ['media-works', '/media/works', '我的作品', () => import('./pages/PublisherPage.vue'), { props: { section: 'works' } }],
  ['media-jobs', '/media/jobs', '发布中心', () => import('./pages/PublisherPage.vue'), { props: { section: 'jobs' } }],
  ['media-accounts', '/media/accounts', '账号管理', () => import('./pages/PublisherPage.vue'), { props: { section: 'accounts' } }],
  ['media-metrics', '/media/metrics', '数据概览', () => import('./pages/PublisherPage.vue'), { props: { section: 'metrics' } }],
  ['parse', '/media-parser', '自媒体解析', () => import('./pages/MediaParserPage.vue')],
  ['rewrite', '/media/rewrite', '稿子转写', () => import('./pages/RewritePage.vue')],
  ['agent-studio', '/ai/agent', 'Agent 创作', () => import('./pages/AgentStudioPage.vue')],
  ['image-studio', '/ai/image', '图片生成', () => import('./pages/ImageStudioPage.vue')],
  ['video-studio', '/ai/video', '视频生成', () => import('./pages/VideoStudioPage.vue')],
  ['image-reverse', '/ai/reverse', '反推提示词', () => import('./pages/ImageReversePage.vue')],
  ['pet-studio', '/ai/pet', '桌宠工坊', () => import('./pages/PetStudioPage.vue')],
  ['drama-studio', '/ai/drama', '剧本工坊', () => import('./pages/DramaStudioPage.vue')],
  ['notes', '/notes', '每日笔记', () => import('./pages/DailyNotes.vue')],
  ['canvas', '/canvas', '无限画布', () => import('./pages/CanvasListPage.vue')],
  ['canvas-editor', '/canvas/:id', '无限画布', () => import('./pages/CanvasPage.vue'), { meta: { title: '无限画布', nav: 'canvas' } }],
  ['ai-assets', '/ai/assets', '资产库', () => import('./pages/AiAssetsPage.vue')],
  ['library', '/library', '资料库', () => import('./pages/LibraryPage.vue')],
  ['finance', '/finance', '金融看板', () => import('./pages/FinancePage.vue')],
  ['knowledge', '/knowledge', '知识库', () => import('./pages/KnowledgePage.vue')],
  ['bookshelf', '/bookshelf', '小说创作', () => import('./pages/BookshelfPage.vue')],
  ['image-tools', '/toolbox/images', '图片处理', () => import('./pages/FileToolsPage.vue')],
  ['gif-maker', '/toolbox/gif', 'GIF 制作', () => import('./pages/GifMakerPage.vue')],
  ['test-video', '/toolbox/test-video', '测试视频生成', () => import('./pages/TestVideoPage.vue')],
  ['file-tools', '/toolbox/files', '文件转换', () => import('./pages/UniversalConvertPage.vue')],
  ['food', '/toolbox/food', '今天吃什么？', () => import('./pages/ToolboxPage.vue'), { props: { mode: 'food' } }],
  ['logs', '/logs', '运行日志', () => import('./pages/LogsPage.vue')],
].map(([name, path, title, component, options]) => ({ name, path, component, meta: { title }, ...options }))

export const routeTitle = name => pageRoutes.find(route => route.name === name)?.meta.title

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    ...pageRoutes,
    // 旧的账号订阅 / 服务器 / 域名页面合并进了信息管理
    ...['/accounts', '/servers', '/domains'].map(path => ({ path, redirect: { name: 'info' } })),
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})
router.afterEach(to => { document.title = `${to.meta.title} · 磨坊工作台` })
