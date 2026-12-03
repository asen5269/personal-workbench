import { createApp, h } from 'vue'
import './desktop-context-menu.js'
import './css/style.css'
import { ElConfigProvider, ElButton, ElDialog, ElInput, ElInputNumber, ElForm, ElFormItem, ElDatePicker, ElCheckbox, ElSelect, ElOption, ElAlert, ElMenu, ElMenuItem, ElTable, ElTableColumn, ElTag, ElEmpty, ElLink, ElDescriptions, ElDescriptionsItem, ElSlider, ElMessage } from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import './css/theme.css'
import './state/theme.js'
import './state/wallpaper.js'
import './state/glass.js'
import App from './App.vue'
import { connectIsland } from './state/island.js'
import { connectPet } from './state/pet.js'
import { installClientLogger, reportClientLog } from './state/client-logs.js'
import { router } from './router.js'
import './css/element-theme.css'
import './css/workspace-header.css'
import './css/design-tokens.css'
import './css/layout.css'
import './css/widgets.css'
import './css/weather-reference.css'
import AppCard from './components/AppCard.vue'
import './css/cards.css'
import './css/sidebar.css'
import './css/settings.css'
import './css/player-theme.css'
import './css/borderless.css'
import './css/test-video-reference.css'
import './css/tools-studio.css'
import './css/tool-selects.css'
import './css/bookmark-form.css'
import './css/input-borders.css'
import './css/features.css'
import './css/glass.css'
import './css/canvas.css'

installClientLogger()
const app = createApp({ render: () => h(ElConfigProvider, { locale: zhCn }, () => h(App)) })
let lastGlobalErrorAt = 0
function reportUnexpectedError(source, error) {
  console.error(`[workbench:${source}]`, error)
  reportClientLog({
    level: 'error',
    source: 'frontend',
    message: `[${source}] ${error instanceof Error ? error.message : String(error || '未知错误')}`,
    detail: {
      route: location.pathname,
      stack: error instanceof Error && error.stack ? error.stack.split('\n').slice(0, 12).join('\n') : undefined,
    },
  })
  const now = Date.now()
  if (now - lastGlobalErrorAt < 3000) return
  lastGlobalErrorAt = now
  const message = error instanceof Error && error.message ? error.message : '页面发生意外错误，请稍后重试'
  ElMessage.error({ message, showClose: true })
}
app.config.errorHandler = (error, instance, info) => {
  reportUnexpectedError(`vue:${info || 'render'}`, error)
}
window.addEventListener('unhandledrejection', event => {
  if (!event.reason || event.reason?.name === 'AbortError') return
  reportUnexpectedError('promise', event.reason)
})
document.addEventListener('keydown', event => {
  if (['Tab','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key)) document.documentElement.dataset.keyboardFocus = 'true'
}, true)
document.addEventListener('pointerdown', () => { delete document.documentElement.dataset.keyboardFocus }, true)
// 文件拖到页面上没有落点的地方时，浏览器（尤其桌面端的 WebKit）会把整个窗口跳到这个文件，回不来。
// 各页面的上传区自己处理 drop 并 preventDefault；这里在冒泡到 window 时兜底，把没人接收的文件拖放拦掉，鼠标显示“不能放”。
const isFileDrag = event => [...(event.dataTransfer?.types || [])].includes('Files')
window.addEventListener('dragover', event => {
  if (!isFileDrag(event) || event.defaultPrevented) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'none'
})
window.addEventListener('drop', event => { if (isFileDrag(event) && !event.defaultPrevented) event.preventDefault() })
for (const component of [ElButton, ElDialog, ElInput, ElInputNumber, ElForm, ElFormItem, ElDatePicker, ElCheckbox, ElSelect, ElOption, ElAlert, ElMenu, ElMenuItem, ElTable, ElTableColumn, ElTag, ElEmpty, ElLink, ElDescriptions, ElDescriptionsItem, ElSlider]) app.component(component.name, component)
app.component('AppCard', AppCard)
app.use(router)
router.isReady().then(() => {
  app.mount('#app')
  connectIsland().catch(error => console.warn('灵动岛连接失败', error))
  connectPet().catch(error => console.warn('桌宠连接失败', error))
})

