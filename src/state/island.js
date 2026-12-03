import { computed, ref, shallowRef, watch } from 'vue'
import { currentTheme } from './theme.js'
import { router } from '../router.js'
import { activities, registerActivitySource, runActivityAction } from './activities.js'
import { islandSettings, islandKindEnabled } from './island-settings.js'
import { normalizeDock } from './island-dock.js'
import { buildGlance } from '../utils/island-glance.js'
import { localDay } from '../utils/task-rules.js'
import { taskStore, loadTasks } from './tasks.js'
import { countdownStore, loadCountdowns } from './countdowns.js'
import { trackTranscribeJob } from './transcribe-jobs.js'
import { islandNotices, runIslandNotice } from './island-notices.js'
import { startServerJobSources } from './island-server-jobs.js'
import { dispatchImageDropAction } from './pending-image-drop.js'

const download = shallowRef(null)
const CHAT_NAMES = { wechat: '微信', qq: 'QQ' }
const chatBadges = shallowRef([])
let chatTimer, chatPolling = false

// 每 3 秒读一次角标；设置里关掉“微信”“QQ”两类活动时就不读
async function pollChat() {
  const wanted = ['wechat', 'qq'].some(kind => islandKindEnabled(kind))
  if (!wanted || !islandSettings.enabled) { if (chatBadges.value.length) chatBadges.value = []; return }
  if (chatPolling) return
  chatPolling = true
  try {
    const badges = await window.__TAURI__.core.invoke('chat_unread')
    // 内容没变就不换引用，免得每 3 秒都重新同步一次灵动岛
    if (JSON.stringify(badges) !== JSON.stringify(chatBadges.value)) chatBadges.value = badges
  } catch {} finally { chatPolling = false }
}
let clearDownload

export function trackIslandDownload() {
  let current = { status: 'preparing', bytes: 0 }
  clearTimeout(clearDownload)
  download.value = current
  return (status, bytes = 0) => {
    if (download.value !== current) return
    if (status === 'closed') {
      download.value = null
      return
    }
    current = { status, bytes: Math.max(0, Math.round(bytes || 0)) }
    download.value = current
    if (status !== 'preparing') {
      clearDownload = setTimeout(() => {
        if (download.value === current) download.value = null
      }, 5000)
    }
  }
}

function registerBuiltInSources() {
  // 提醒：到点待办、每日汇总、续费、纪念日、专注结束都会在岛上停留一会儿
  registerActivitySource('notice', {
    describe: () => [...islandNotices.values()].map(notice => ({
      id: notice.id, kind: 'notice', priority: 95,
      title: '提醒', subtitle: notice.title, short: '提醒', detail: notice.body, status: 'done',
      actions: [
        { id: 'open', label: '查看', icon: 'open', reveal: true, primary: true },
        { id: 'dismiss', label: '忽略', icon: 'cancel' },
      ],
    })),
    run: (action, activity) => runIslandNotice(activity.id, action),
  })

  // 微信、QQ 未读：只读 Dock 图标上的角标数字（见 src-tauri/src/chat.rs），不读聊天内容
  registerActivitySource('chat', {
    describe: () => chatBadges.value.filter(badge => badge.label).map(badge => {
      const name = CHAT_NAMES[badge.app], count = /^\d+\+?$/.test(badge.label) ? badge.label : ''
      return {
        id: 'chat-' + badge.app, kind: badge.app, priority: 85,
        title: name, subtitle: count ? `${name} · ${count} 条未读` : `${name} · 有新消息`, short: badge.label,
        detail: '点「打开' + name + '」切过去看，岛上不显示消息内容', status: 'done',
        extra: { badge: badge.label },
        actions: [{ id: 'open', label: '打开' + name, icon: 'open', primary: true }],
      }
    }),
    run: (action, activity) => {
      if (action === 'open') window.__TAURI__?.core.invoke('chat_activate', { app: activity.kind }).catch(error => console.warn('打开失败', error))
    },
  })

  registerActivitySource('download', {
    describe: () => {
      const current = download.value
      if (!current) return null
      const failed = current.status === 'failed', ready = current.status === 'ready'
      return {
        id: 'download', kind: 'download', priority: 70,
        title: '视频下载',
        subtitle: ready ? '已开始下载' : failed ? '下载准备失败' : '准备下载',
        short: ready ? '已开始' : failed ? '失败' : '准备中',
        detail: current.bytes ? (current.bytes / 1048576).toFixed(1) + ' MB' : '',
        status: failed ? 'failed' : ready ? 'done' : 'running',
        actions: [],
      }
    },
  })
}

export async function connectIsland() {
  const bridge = window.__TAURI__
  if (!window.__WORKBENCH_DESKTOP__ || !bridge) return
  registerBuiltInSources()
  startServerJobSources()
  pollChat(); chatTimer = setInterval(pollChat, 3000)
  await bridge.event.listen('island-position', ({ payload }) => {
    if (payload && Number.isFinite(payload.x) && Number.isFinite(payload.y)) {
      islandSettings.position = { x: Math.round(payload.x), y: Math.round(payload.y) }
    }
  })
  await bridge.event.listen('island-action', ({ payload }) => {
    const { activityId, actionId, value } = payload || {}
    if (!activityId) {
      if (actionId === 'reset-position') { islandSettings.position = null; return }
      if (actionId.startsWith('go:') && router.hasRoute(actionId.slice(3))) router.push({ name: actionId.slice(3) })
      if (actionId === 'refresh-tasks') loadTasks(true)
      if (actionId.startsWith('track-transcribe:')) trackTranscribeJob(actionId.slice('track-transcribe:'.length), '', { saveNote: true })
      if (actionId.startsWith('drop-image:')) dispatchImageDropAction(actionId, router)
      return
    }
    runActivityAction(activityId, actionId, value)
  })
  // 今天概览：待办和倒数日来自主窗口已有的数据，每半分钟按当前时间重算一次
  loadTasks(); loadCountdowns()
  const clock = ref(Date.now())
  setInterval(() => { clock.value = Date.now() }, 30000)
  const glance = computed(() => {
    const date = new Date(clock.value)
    return buildGlance({ tasks: taskStore.items, countdowns: countdownStore.items, today: localDay(date), nowTime: date.toTimeString().slice(0, 5) })
  })
  const visible = computed(() => activities.value.filter(item => islandKindEnabled(item.kind)))
  watch(
    () => [currentTheme.value, islandSettings.enabled, islandSettings.pinned, islandSettings.peek, islandSettings.keepAlive, islandSettings.hover, islandSettings.shape, islandSettings.skin, islandSettings.position, normalizeDock(islandSettings.dock), glance.value, visible.value],
    ([theme, enabled, pinned, peek, keepAlive, hover, shape, skin, position, dock, glanceLines, list]) => {
      bridge.core.invoke('island_publish', { state: { theme, enabled, pinned, peek, keepAlive, hover, shape, skin, position, dock, glance: glanceLines, activities: list } })
        .catch(error => console.warn('灵动岛同步失败', error))
    },
    { immediate: true },
  )
}
