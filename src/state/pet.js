import { reactive, ref, watch } from 'vue'
import { currentTheme } from './theme.js'
import { activities, runActivityAction } from './activities.js'
import { islandNotices, runIslandNotice } from './island-notices.js'
import { PET_SPEEDS, clampSize, finishedJobs, jobBubble } from '../utils/pet-brain.js'
import { router } from '../router.js'
import { dispatchImageDropAction } from './pending-image-drop.js'

// 桌宠偏好：存在浏览器里，随客户端设置一起备份。素材图片存在服务端（/api/pet），不进备份。
const KEY = 'workbench-pet-settings'
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) ?? {} } catch { return {} } }
const saved = read()

export const petSettings = reactive({
  enabled: saved.enabled !== false,
  size: clampSize(saved.size),
  walk: saved.walk !== false,
  speed: PET_SPEEDS[saved.speed] ? saved.speed : 'normal',
  // 自己的素材画的是朝右还是朝左；往反方向走时会左右翻转
  facing: saved.facing === 'left' ? 'left' : 'right',
  react: {
    reminders: saved.react?.reminders !== false,
    jobs: saved.react?.jobs !== false,
  },
})
watch(petSettings, value => { try { localStorage.setItem(KEY, JSON.stringify(value)) } catch {} }, { deep: true })

/** 换了素材后加一，桌宠窗口看到变化就重新读取素材 */
export const petAssetsVersion = ref(Date.now())
export const bumpPetAssets = () => { petAssetsVersion.value = Date.now() }

const handlers = new Map()
let counter = 0

function say(bridge, bubble, onClick) {
  const id = `pet:${Date.now().toString(36)}:${counter++}`
  handlers.set(id, onClick)
  // 气泡最多停留几十秒，处理函数留久一点就丢掉
  setTimeout(() => handlers.delete(id), 10 * 60_000)
  bridge.core.invoke('pet_say', { bubble: { id, ...bubble } }).catch(() => {})
}

export async function connectPet() {
  const bridge = window.__TAURI__
  if (!window.__WORKBENCH_DESKTOP__ || !bridge) return

  await bridge.event.listen('pet-action', ({ payload }) => {
    if (payload?.action === 'hide') petSettings.enabled = false
    if (payload?.action === 'bubble') {
      if (dispatchImageDropAction(payload.id, router)) return
      handlers.get(payload.id)?.()
    }
  })

  watch(
    () => [petSettings.enabled, petSettings.size, petSettings.walk, petSettings.speed, petSettings.facing, petAssetsVersion.value, currentTheme.value],
    ([enabled, size, walk, speed, facing, assets, theme]) => {
      bridge.core.invoke('pet_publish', { state: { enabled, size, walk, speed, facing, assets, theme } })
        .catch(error => console.warn('桌宠同步失败', error))
    },
    { immediate: true },
  )

  // 提醒（到点待办、倒数日、每日汇总……）和带跳转的任务完成通知
  const seenNotices = new Set(islandNotices.keys())
  let lastJobNotice = 0
  watch(() => [...islandNotices.keys()], ids => {
    for (const id of ids) {
      if (seenNotices.has(id)) continue
      seenNotices.add(id)
      const notice = islandNotices.get(id)
      if (!notice) continue
      const isJob = notice.kind === 'job'
      if (isJob) lastJobNotice = Date.now()
      if (!(isJob ? petSettings.react.jobs : petSettings.react.reminders)) continue
      say(bridge, { title: notice.title, body: notice.body, mood: isJob ? 'happy' : 'notice' }, () => runIslandNotice(id, 'open'))
    }
  })

  // 后台任务结束
  let statuses = new Map(activities.value.map(item => [item.id, item.status]))
  watch(activities, list => {
    const done = finishedJobs(statuses, list)
    statuses = new Map(list.map(item => [item.id, item.status]))
    if (!petSettings.react.jobs) return
    for (const activity of done) {
      const open = activity.actions?.find(action => action.id === 'open' || action.icon === 'open')
      const show = () => say(bridge, jobBubble(activity), open ? () => runActivityAction(activity.id, open.id) : null)
      // 语音转写存成笔记后会自己发一条带跳转的通知，那条更有用：稍等一下，有了就不重复冒泡
      if (activity.kind === 'transcribe') { const at = Date.now(); setTimeout(() => { if (lastJobNotice < at) show() }, 3000) } else show()
    }
  })
}
