<script setup>
import { refreshServerJobs } from '../state/island-server-jobs.js'
import { computed, onMounted, onBeforeUnmount, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox, ElUpload } from 'element-plus'
import {
  IconPlus, IconUpload, IconVideo, IconPhoto, IconFileText, IconSend,
  IconRefresh, IconArrowLeft, IconUsers, IconFolder, IconShieldCheck,
  IconCheck, IconTrash, IconEdit, IconClock, IconSparkles, IconPlugConnected,
  IconCamera, IconPlayerStop, IconChartBar, IconExternalLink,
} from '@tabler/icons-vue'
import PlatformIcon from '../components/PlatformIcon.vue'
import { readStudioConfig, studioConfigured } from '../state/studio-config.js'
import StudioModelPicker from '../components/studio/StudioModelPicker.vue'
import { readModelConfig, isConfigured } from '../state/model-config.js'
import { openSettings } from '../state/ui.js'
import { imageSize } from '../utils/image-size.js'
import { imageModelCaps } from '../utils/image-models.js'
import '../css/publisher.css'

const props = defineProps({ section: { type: String, default: 'works' } })
const router = useRouter()

const state = reactive({
  works: [],
  accounts: [],
  jobs: [],
  assets: [],
  platforms: [],
  engine: { ready: false, installation: {}, chromeFill: { ready: false, platforms: [] } },
})

const loading = ref(true)
const error = ref('')
const busy = ref(false)
const editor = ref(null)
const publishing = ref(null)
const selectedAccounts = ref([])
const uploadProgress = ref('')
const keyword = ref('')
const kindFilter = ref('all')
const jobFilter = ref('all')
const activeOverridePlatform = ref('douyin')
const publishedMode = ref('fill')
const showMaintenance = ref(false)
const tagText = ref('')
const newAccount = reactive({ name: '', platform: 'douyin' })
const metrics = reactive({ totals: { followers: 0, views: 0, likes: 0, comments: 0, favorites: 0, shares: 0 }, accounts: [], items: [] })
const metricsAccountFilter = ref('all')
const metricsSort = ref('views')

const statuses = {
  unchecked: '待检查',
  working: '操作中',
  ready: '已登录',
  expired: '登录失效',
  queued: '等待执行',
  running: '执行中',
  waiting_user: '等待操作',
  submitting: '提交中',
  submitted: '已投稿 · 待审核',
  draft: '已存草稿',
  filled: '已填好 · 待你发布',
  published: '已发布',
  unknown: '需核对',
  failed: '未完成',
  cancelled: '已取消',
  complete: '已完成',
}

const kinds = { video: '视频', note: '图文', article: '公众号文章' }
const active = status => ['queued', 'running', 'waiting_user', 'submitting'].includes(status)
const platform = id => state.platforms.find(p => p.id === id)
const assetById = id => state.assets.find(a => a.id === id)
const assetName = id => assetById(id)?.name || '文件已移除'
const assetTip = id => { const a = assetById(id); return a?.source_path ? `${a.name}（原路径：${a.source_path}）` : (a?.name || '文件已移除') }
const hasDesktopPicker = Boolean(window.__WORKBENCH_DESKTOP__ && window.__TAURI__?.core?.invoke)
const assetUrl = id => `/api/publisher/assets/${encodeURIComponent(id)}`
const canAccountUseChrome = a => Boolean(state.engine.chromeFill?.ready && platform(a.platform)?.safeFillKinds?.length)
const canDistribute = computed(() =>
  publishedMode.value === 'fill' ? Boolean(state.engine.chromeFill?.ready) : Boolean(state.engine.ready)
)

// 作品筛选
const filteredWorks = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return state.works.filter(w => {
    if (kindFilter.value !== 'all' && w.kind !== kindFilter.value) return false
    if (q && !w.title.toLowerCase().includes(q) && !(w.description || '').toLowerCase().includes(q)) return false
    return true
  })
})

// 获取作品在各平台的最新分发状态，用于作品卡片底部展示平台图标徽章
function workPlatformBadges(workId) {
  const seen = new Map()
  for (const j of state.jobs) {
    if (j.action !== 'publish' || j.work_id !== workId) continue
    if (!seen.has(j.platform)) seen.set(j.platform, j)
  }
  return [...seen.values()]
}

const compatibleAccounts = computed(() =>
  state.accounts.filter(a => platform(a.platform)?.kinds.includes(publishing.value?.kind))
)
const activeJobs = computed(() => state.jobs.filter(j => active(j.status)).length)

// 发布中心统计与筛选
const isQuietJob = j => j.action !== 'publish' && j.status === 'complete'
const baseJobs = computed(() => (showMaintenance.value ? state.jobs : state.jobs.filter(j => !isQuietJob(j))))
const hiddenJobs = computed(() => (showMaintenance.value ? 0 : state.jobs.length - baseJobs.value.length))

const jobCounts = computed(() => {
  const list = baseJobs.value
  return {
    all: list.length,
    active: list.filter(j => active(j.status)).length,
    pendingConfirm: list.filter(j => ['filled', 'unknown', 'submitted'].includes(j.status)).length,
    done: list.filter(j => ['published', 'draft', 'complete'].includes(j.status)).length,
    failed: list.filter(j => ['failed', 'cancelled'].includes(j.status)).length,
  }
})

const visibleJobs = computed(() => {
  const list = baseJobs.value
  if (jobFilter.value === 'active') return list.filter(j => active(j.status))
  if (jobFilter.value === 'pendingConfirm') return list.filter(j => ['filled', 'unknown', 'submitted'].includes(j.status))
  if (jobFilter.value === 'done') return list.filter(j => ['published', 'draft', 'complete'].includes(j.status))
  if (jobFilter.value === 'failed') return list.filter(j => ['failed', 'cancelled'].includes(j.status))
  return list
})

const editorCompatiblePlatforms = computed(() =>
  editor.value ? state.platforms.filter(p => p.kinds.includes(editor.value.kind)) : []
)

const pageTitle = computed(() => ({ works: '我的作品', jobs: '发布中心', accounts: '账号管理', metrics: '数据概览' })[props.section])

const filteredMetricItems = computed(() => {
  let list = metrics.items || []
  if (metricsAccountFilter.value !== 'all') list = list.filter(i => i.accountId === metricsAccountFilter.value)
  return [...list].sort((a, b) =>
    metricsSort.value === 'recent'
      ? String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''))
      : (b.views || 0) - (a.views || 0)
  )
})

const fmtNum = n => {
  if (n == null || !Number.isFinite(Number(n))) return '—'
  const v = Number(n)
  if (v >= 1e8) return (v / 1e8).toFixed(1) + '亿'
  if (v >= 1e4) return (v / 1e4).toFixed(1) + '万'
  return v.toLocaleString('zh-CN')
}

function fanBars(history) {
  const list = (history || []).slice(-7)
  if (!list.length) return []
  const vals = list.map(h => h.followers || 0)
  const min = Math.min(...vals), max = Math.max(...vals)
  const span = Math.max(1, max - min)
  return list.map(h => ({
    day: h.day.slice(5),
    followers: h.followers,
    gain: h.gain,
    pct: min === max ? 65 : Math.round(25 + ((h.followers - min) / span) * 75),
  }))
}

let timer
let disposed = false
let polling = false

async function api(path = '', method = 'GET', body) {
  const r = await fetch('/api/publisher' + path, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const data = await r.json()
  if (!r.ok) throw Error(data.error || '请求失败')
  return data
}

async function load() {
  if (polling) return
  polling = true
  try {
    const [data, mData] = await Promise.all([api(), api('/metrics').catch(() => null)])
    if (!disposed) {
      Object.assign(state, data)
      if (mData) Object.assign(metrics, mData)
      error.value = ''
    }
  } catch (e) {
    if (!disposed) error.value = e.message
  } finally {
    polling = false
    loading.value = false
  }
}

const needsPolling = () =>
  !document.hidden && (activeJobs.value > 0 || state.engine.installation?.status === 'running' || state.accounts.some(a => a.status === 'working'))

onMounted(() => {
  load()
  timer = setInterval(() => { if (needsPolling()) load() }, 2500)
})
onBeforeUnmount(() => {
  disposed = true
  clearInterval(timer)
})

async function perform(fn) {
  if (busy.value) return
  busy.value = true
  try {
    await fn()
    await load()
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.value = false
  }
}

function edit(w) {
  editor.value = w
    ? JSON.parse(JSON.stringify(w))
    : {
        kind: 'video',
        title: '',
        description: '',
        tags: [],
        assets: [],
        cover: '',
        covers: {},
        overrides: {},
        bilibiliCategory: '',
        bilibiliCopyright: 'original',
        bilibiliSource: '',
      }
  editor.value.covers ??= {}
  // 兼容旧作品：如果只有单一 cover 而 covers 为空，自动按文件名或默认 3:4 归入对应比例槽位
  if (editor.value.cover && !Object.values(editor.value.covers).some(Boolean)) {
    const fname = assetName(editor.value.cover).toLowerCase()
    const slot = /16[x_-]9/.test(fname) ? '16:9' : /4[x_-]3/.test(fname) ? '4:3' : '3:4'
    editor.value.covers[slot] = editor.value.cover
  }
  for (const p of state.platforms) editor.value.overrides[p.id] ??= { title: '', description: '' }
  const firstPlat = state.platforms.find(p => p.kinds.includes(editor.value.kind))
  activeOverridePlatform.value = firstPlat?.id || 'douyin'
  tagText.value = editor.value.tags.join('，')
}

function changeKind() {
  editor.value.assets = []
  editor.value.cover = ''
  editor.value.covers = {}
  const firstPlat = state.platforms.find(p => p.kinds.includes(editor.value.kind))
  if (firstPlat) activeOverridePlatform.value = firstPlat.id
}

function upload(file) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/publisher/assets?name=' + encodeURIComponent(file.name))
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.upload.onprogress = e => {
      uploadProgress.value = file.name + ' · ' + (e.lengthComputable ? Math.round((e.loaded / e.total) * 100) + '%' : '导入中')
    }
    xhr.onload = () => {
      let data
      try { data = JSON.parse(xhr.responseText) } catch { return reject(Error('文件导入失败')) }
      xhr.status < 300 ? resolve(data) : reject(Error(data.error || '文件导入失败'))
    }
    xhr.onerror = () => reject(Error('文件上传中断，请检查服务'))
    xhr.send(file)
  })
}

function upsertAsset(item) {
  state.assets = [item, ...state.assets.filter(a => a.id !== item.id)]
}

async function importFiles(files, cover = false) {
  if (!files.length) return
  await perform(async () => {
    for (const file of files) {
      const item = await upload(file)
      upsertAsset(item)
      if (cover) editor.value.cover = item.id
      else if (editor.value.kind === 'video') editor.value.assets = [item.id]
      else editor.value.assets.push(item.id)
    }
  })
  uploadProgress.value = ''
}

async function pickDesktopPaths(kind, multiple = false) {
  const invoke = window.__TAURI__?.core?.invoke
  if (!invoke) return []
  const paths = await invoke('pick_media_files', { kind, multiple })
  return Array.isArray(paths) ? paths.filter(Boolean) : []
}

async function pickVideoOrNote() {
  if (!editor.value || busy.value) return
  const isVideo = editor.value.kind === 'video'
  const paths = await pickDesktopPaths(isVideo ? 'video' : 'image', !isVideo)
  if (!paths.length) return
  await perform(async () => {
    for (const filePath of paths) {
      if (!isVideo && editor.value.assets.length >= 18) {
        ElMessage.warning('图文作品最多支持 18 张图片')
        break
      }
      const item = await api('/assets/link', 'POST', { path: filePath })
      upsertAsset(item)
      if (isVideo) editor.value.assets = [item.id]
      else if (!editor.value.assets.includes(item.id)) editor.value.assets.push(item.id)
    }
  })
}

async function pickRatioCover(ratio) {
  if (!editor.value || busy.value || coverGen.running) return
  const paths = await pickDesktopPaths('image', false)
  if (!paths.length) return
  await perform(async () => {
    const item = await api('/assets/link', 'POST', { path: paths[0] })
    upsertAsset(item)
    editor.value.covers ??= {}
    editor.value.covers[ratio] = item.id
    editor.value.cover = editor.value.covers['3:4'] || editor.value.covers['4:3'] || editor.value.covers['16:9'] || item.id
    ElMessage.success(`已关联 ${ratio} 封面（原路径引用）`)
  })
}

async function save() {
  await perform(async () => {
    const data = {
      ...editor.value,
      tags: tagText.value.split(/[,，\n]/).map(t => t.trim().replace(/^#+/, '')).filter(Boolean),
    }
    await api('/works' + (data.id ? '/' + data.id : ''), data.id ? 'PUT' : 'POST', data)
    editor.value = null
    ElMessage.success('作品已保存')
  })
}

async function removeWork(w) {
  try {
    await ElMessageBox.confirm('删除作品记录？本地素材与平台已发布内容会保留。', '删除作品', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
    await perform(() => api('/works/' + w.id, 'DELETE'))
  } catch {}
}

function beginPublish(w) {
  publishing.value = w
  selectedAccounts.value = []
  const hasSafeFill = state.engine.chromeFill?.ready && state.accounts.some(a => platform(a.platform)?.safeFillKinds?.includes(w.kind))
  publishedMode.value = hasSafeFill ? 'fill' : 'publish'
}

function isAccountDisabledInDialog(a) {
  if (busy.value || !publishing.value) return true
  const p = platform(a.platform)
  if (publishedMode.value === 'fill') return !p?.safeFillKinds?.includes(publishing.value.kind)
  if (publishedMode.value === 'draft') return a.status !== 'ready' || !p?.draftKinds?.includes(publishing.value.kind)
  return a.status !== 'ready'
}

function toggleDialogAccount(a) {
  if (isAccountDisabledInDialog(a)) return
  const idx = selectedAccounts.value.indexOf(a.id)
  if (idx >= 0) selectedAccounts.value.splice(idx, 1)
  else selectedAccounts.value.push(a.id)
}

function accountHintInDialog(a) {
  const p = platform(a.platform)
  if (publishedMode.value === 'fill') {
    if (!p?.safeFillKinds?.includes(publishing.value?.kind)) return '暂不支持安全填表'
    return a.status === 'ready' ? '已登录 · 直接填表' : '首次将弹出 Chrome 扫码后继续'
  }
  if (publishedMode.value === 'draft' && !p?.draftKinds?.includes(publishing.value?.kind)) return '暂不支持同步草稿'
  return statuses[a.status] || a.status
}

async function publish() {
  await perform(async () => {
    await api('/works/' + publishing.value.id + '/publish', 'POST', {
      accounts: selectedAccounts.value,
      mode: publishedMode.value,
    })
    refreshServerJobs()
    publishing.value = null
    ElMessage.success(
      publishedMode.value === 'fill'
        ? '已加入安全填表队列，填完后请在 Chrome 核对并亲手点发布'
        : publishedMode.value === 'draft'
          ? '已加入草稿同步队列'
          : '已加入发布队列'
    )
    router.push({ name: 'media-jobs' })
  })
}

async function addAccount() {
  await perform(async () => {
    if (!newAccount.name.trim()) throw Error('请填写账号名称')
    await api('/accounts', 'POST', newAccount)
    newAccount.name = ''
    ElMessage.success('账号已添加')
  })
}

async function accountAction(a, action) {
  await perform(async () => {
    await api('/accounts/' + a.id + '/' + action, 'POST', {})
    ElMessage.success(
      action === 'login'
        ? '已加入登录队列，请留意弹出的浏览器'
        : action === 'sync'
          ? '已开始后台同步粉丝与作品数据'
          : '已加入检查队列'
    )
  })
}

async function syncAllMetrics() {
  await perform(async () => {
    const res = await api('/metrics/sync', 'POST', {})
    ElMessage.success(`已启动 ${res.jobs?.length || 1} 个账号的后台数据同步`)
  })
}

async function removeAccount(a) {
  try {
    await ElMessageBox.confirm('移除账号及本机登录状态？平台账号不会被删除。', '移除账号', {
      confirmButtonText: '移除',
      cancelButtonText: '取消',
    })
    await perform(() => api('/accounts/' + a.id, 'DELETE'))
  } catch {}
}

async function resolveJob(j, status) {
  try {
    await ElMessageBox.confirm(
      status === 'published'
        ? '已在平台确认这条作品发布成功？'
        : status === 'draft'
          ? '已在对应平台的草稿箱确认这份草稿保存成功？'
          : j.mode === 'draft'
            ? '已在平台确认没有保存草稿？确认后可重新同步，请避免重复保存。'
            : '已在平台确认没有发布？确认后可重新分发，请避免重复投稿。',
      '核对发布结果',
      { confirmButtonText: '已核对', cancelButtonText: '返回' }
    )
    await perform(() => api('/jobs/' + j.id + '/resolve', 'POST', { status }))
  } catch {}
}

async function install() {
  await perform(() => api('/engine/install', 'POST', {}))
}

const materialUpload = ref(null)
const coverUpload = ref(null)
const videoPreview = ref(null)
const selectedCoverRatios = ref(['3:4', '4:3'])
const COVER_PREFS_KEY = 'workbench-pub-cover-prefs'
const COVER_STYLE_PRESETS = [
  {
    id: 'history-illust',
    label: '历史手绘大字',
    includeText: true,
    desc: '复古手绘漫画线稿+厚涂插画质感，暖黄与暗青戏剧光影对比，人物与核心历史道具居中特写，画面下方留出醒目排版区：上方白色粗体黑描边副标题，下方超大红金渐变粗体描边主标题，极具历史说书爆款点击欲',
  },
  {
    id: 'portrait-bold',
    label: '人物特写大字',
    includeText: true,
    desc: '高对比度电影级人物半身特写占画面 60%，背景柔和浅景深虚化，强光影轮廓，醒目高辨识度粗体中文大字标题，适合手机端缩略图一眼看清',
  },
  {
    id: 'info-card',
    label: '干货知识卡',
    includeText: true,
    desc: '现代高级杂志与知识博主封面排版，强视觉焦点实物或核心意象，构图干净留白克制，色彩明快高级，标题层级清晰锐利',
  },
  {
    id: 'clean-art',
    label: '纯画面无字',
    includeText: false,
    desc: '纯粹高质量视觉插画或电影镜头底图，构图饱满有叙事张力，严格禁止画面中出现任何文字、数字、字母、印章或水印',
  },
]

function loadCoverPrefs() {
  try { return JSON.parse(localStorage.getItem(COVER_PREFS_KEY) || 'null') || {} }
  catch { return {} }
}
const savedCoverPrefs = loadCoverPrefs()

const coverStyleId = ref(savedCoverPrefs.styleId || 'history-illust')
const coverIncludeText = ref(savedCoverPrefs.includeText ?? true)
const coverChainConsistent = ref(savedCoverPrefs.chainConsistent ?? true)
const coverStyleRef = ref(savedCoverPrefs.styleRef || '')
const coverMainTitle = ref('')
const coverSubTitle = ref('')
const coverPromptExtra = ref('')
const coverUseVideoFrame = ref(false)
const coverPlanning = ref(false)
const aiCoverOpen = ref(false)
const overridesOpen = ref(false)
const coverLightbox = ref(null) // { ratio, label, url }
const coverGen = reactive({ running: false, jobIds: [], done: 0, total: 0, elapsed: 0, status: '' })

function openCoverLightbox(r) {
  const id = editor.value?.covers?.[r.value]
  if (!id) return
  coverLightbox.value = { ratio: r.value, label: r.label, url: assetUrl(id) }
}

function onLightboxKey(e) {
  if (e.key === 'Escape' && coverLightbox.value) coverLightbox.value = null
}

function saveCoverPrefs() {
  try {
    localStorage.setItem(COVER_PREFS_KEY, JSON.stringify({
      styleId: coverStyleId.value,
      includeText: coverIncludeText.value,
      chainConsistent: coverChainConsistent.value,
      styleRef: coverStyleRef.value,
    }))
  } catch {}
}

function selectCoverStyle(preset) {
  coverStyleId.value = preset.id
  coverIncludeText.value = preset.includeText
  saveCoverPrefs()
}

async function onUploadStyleRef(file) {
  const raw = file?.raw || file
  if (!raw) return
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const img = new Image()
      const url = URL.createObjectURL(raw)
      img.onload = () => {
        const maxEdge = 768
        const scale = Math.min(1, maxEdge / Math.max(img.width, img.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(img.width * scale))
        canvas.height = Math.max(1, Math.round(img.height * scale))
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
        URL.revokeObjectURL(url)
        resolve(canvas.toDataURL('image/jpeg', 0.82))
      }
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('读取参考图失败')) }
      img.src = url
    })
    coverStyleRef.value = dataUrl
    saveCoverPrefs()
    ElMessage.success('已设为频道风格参考图（后续作品自动沿用）')
  } catch (e) {
    ElMessage.error(e.message || '参考图处理失败')
  }
}

function clearStyleRef() {
  coverStyleRef.value = ''
  saveCoverPrefs()
}

async function planCoverPrompt() {
  const chatCfg = readModelConfig('chat')
  if (!isConfigured(chatCfg)) {
    ElMessage.warning('请先在「设置 → 模型配置」中配置语言模型')
    openSettings('models', 'chat')
    return
  }
  const title = (editor.value?.title || '').trim()
  const description = (editor.value?.description || '').trim()
  if (!title && !description && !coverPromptExtra.value.trim()) {
    ElMessage.warning('请先填写作品标题或简介')
    return
  }
  const preset = COVER_STYLE_PRESETS.find(p => p.id === coverStyleId.value)
  coverPlanning.value = true
  try {
    const res = await fetch('/api/publisher/cover-plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        config: chatCfg,
        title,
        description,
        tags: tagText.value.trim(),
        styleDesc: preset?.desc || '',
        includeText: coverIncludeText.value,
        extra: coverPromptExtra.value.trim(),
      }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || '策划封面提示词失败')
    if (coverIncludeText.value) {
      if (body.mainTitle) coverMainTitle.value = body.mainTitle
      if (body.subTitle !== undefined) coverSubTitle.value = body.subTitle
    }
    if (body.scenePrompt) coverPromptExtra.value = body.scenePrompt
    ElMessage.success('已生成封面大字与画面提示词，微调后即可出图')
  } catch (e) {
    ElMessage.error(e.message || '策划失败')
  } finally {
    coverPlanning.value = false
  }
}
let coverGenTimer = null
let pendingImports = []
let importScheduled = false

const coverRatios = [
  { value: '3:4', label: '3:4 竖版', platforms: '抖音 · 视频号 · 小红书 · 快手' },
  { value: '4:3', label: '4:3 横版', platforms: '抖音 · 视频号 · B站' },
  { value: '16:9', label: '16:9 宽屏', platforms: '公众号 · B站 · 横屏' },
]

function toggleCoverRatio(value) {
  const list = selectedCoverRatios.value
  const idx = list.indexOf(value)
  if (idx >= 0) {
    if (list.length <= 1) return
    list.splice(idx, 1)
  } else {
    list.push(value)
  }
}

const editorCoverEntries = computed(() => {
  if (!editor.value?.covers) return []
  return coverRatios
    .filter(r => editor.value.covers[r.value])
    .map(r => ({ ratio: r.value, label: r.label, id: editor.value.covers[r.value] }))
})

async function uploadRatioCover(ratio, file) {
  const raw = file?.raw || file
  if (!raw || !editor.value) return
  await perform(async () => {
    const item = await upload(raw)
    state.assets.unshift(item)
    editor.value.covers ??= {}
    editor.value.covers[ratio] = item.id
    editor.value.cover = editor.value.covers['3:4'] || editor.value.covers['4:3'] || editor.value.covers['16:9'] || item.id
    ElMessage.success(`已上传 ${ratio} 封面`)
  })
}

function removeRatioCover(ratio) {
  if (!editor.value?.covers) return
  const removedId = editor.value.covers[ratio]
  delete editor.value.covers[ratio]
  if (editor.value.cover === removedId) {
    editor.value.cover = editor.value.covers['3:4'] || editor.value.covers['4:3'] || editor.value.covers['16:9'] || ''
  }
}

function captureVideoFrameDataUrl() {
  const video = videoPreview.value
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return ''
  const maxEdge = 1280
  const scale = Math.min(1, maxEdge / Math.max(video.videoWidth, video.videoHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
  const ctx = canvas.getContext('2d')
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.92)
}

async function captureFrameAsCover() {
  const dataUrl = captureVideoFrameDataUrl()
  if (!dataUrl) {
    ElMessage.warning('视频画面尚未加载，请先播放或拖动进度条到想要的画面')
    return
  }
  await perform(async () => {
    const blob = await (await fetch(dataUrl)).blob()
    const file = new File([blob], `video-frame-${Date.now()}.jpg`, { type: 'image/jpeg' })
    const item = await upload(file)
    state.assets.unshift(item)
    const vw = videoPreview.value?.videoWidth || 0
    const vh = videoPreview.value?.videoHeight || 0
    const ratio = vh > vw ? '3:4' : vw / Math.max(1, vh) >= 1.55 ? '16:9' : '4:3'
    editor.value.covers ??= {}
    editor.value.covers[ratio] = item.id
    if (!editor.value.cover) editor.value.cover = item.id
    ElMessage.success(`已截取当前视频画面填入 ${ratio} 封面槽位`)
  })
}

function stopCoverGen() {
  for (const jobId of coverGen.jobIds) {
    fetch(`/api/images/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' }).catch(() => {})
  }
  clearInterval(coverGenTimer)
  coverGenTimer = null
  coverGen.running = false
  coverGen.jobIds = []
  coverGen.done = 0
  coverGen.total = 0
  coverGen.status = ''
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result || ''))
    r.onerror = reject
    r.readAsDataURL(blob)
  })
}

async function generateSingleRatioCover(ratio, config, caps, baseInfo, references, { isExpansion = false } = {}) {
  const fallbackRatio = ratio === '3:4' ? '2:3' : '3:2'
  const chosenRatio = caps.ratios.includes(ratio) ? ratio : fallbackRatio
  const sizeStr = imageSize(chosenRatio, '1k')
  const ratioHint = ratio === '3:4' ? '3:4 竖版短视频封面' : ratio === '4:3' ? '4:3 横版封面' : '16:9 宽屏视频封面'
  const preset = COVER_STYLE_PRESETS.find(p => p.id === baseInfo.styleId)

  const textDirective = baseInfo.includeText
    ? [
        '封面文字排版（清晰锐利，杜绝乱码和错别字）：',
        baseInfo.subTitle ? `- 副标题（上方白字黑描边）：${baseInfo.subTitle}` : '',
        baseInfo.mainTitle ? `- 主标题（下方超大醒目粗体字）：${baseInfo.mainTitle}` : baseInfo.title ? `- 主标题（提炼核心词放大排版）：${baseInfo.title.slice(0, 14)}` : '',
      ].filter(Boolean).join('\n')
    : '文字要求：纯画面底图，严格禁止出现任何文字、数字、字母、印章或水印。'

  const promptParts = isExpansion
    ? [
        `请将参考封面图重构图延展为 ${ratioHint}。`,
        '核心一致性要求：严格保持参考封面的人物长相、服饰、核心道具、手绘/画风质感、光影色调与标题文字样式完全一致，仅按新比例自然延展左右或上下背景并微调标题排版位置。',
        textDirective,
      ]
    : [
        `设计一张高点击率中文自媒体${ratioHint}。`,
        preset ? `视觉风格：${preset.desc}` : '',
        baseInfo.extra ? `具体画面与构图：${baseInfo.extra}` : [
          baseInfo.title ? `作品主题：${baseInfo.title}` : '',
          baseInfo.desc ? `内容概要：${baseInfo.desc.slice(0, 220)}` : '',
          baseInfo.tags ? `关键词：${baseInfo.tags}` : '',
        ].filter(Boolean).join('\n'),
        textDirective,
        baseInfo.hasStyleRef ? '请严格延续风格参考图的笔触质感、色彩搭配与字体排版风格，但主体内容与文字完全替换为本期主题。' : '',
        baseInfo.hasVideoFrame ? '可参考视频截图中的真实人物/场景主体，但按封面美学重新构图与强化光影。' : '',
      ].filter(Boolean)

  const res = await fetch('/api/images/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config, prompt: promptParts.join('\n'), n: 1, size: sizeStr, references }),
  })
  const created = await res.json().catch(() => ({}))
  if (!res.ok || !created.id) throw new Error(`${ratio} 提交失败：${created.error || '未知错误'}`)
  coverGen.jobIds.push(created.id)

  let generatedItem = null
  while (coverGen.running) {
    await new Promise(resolve => setTimeout(resolve, 2000))
    if (!coverGen.running) return null
    const pollRes = await fetch(`/api/images/jobs/${encodeURIComponent(created.id)}`)
    const pollData = await pollRes.json().catch(() => ({}))
    if (!pollRes.ok) throw new Error(`${ratio} 查询失败：${pollData.error || '未知错误'}`)
    if (pollData.status === 'running') continue
    if (pollData.status === 'failed') throw new Error(`${ratio} 生成失败：${pollData.error || '未知错误'}`)
    generatedItem = pollData.items?.[0]
    break
  }
  if (!coverGen.running || !generatedItem) return null

  const fileRes = await fetch(`/api/images/${encodeURIComponent(generatedItem.id)}/file`)
  if (!fileRes.ok) throw new Error(`${ratio} 读取图片失败`)
  const blob = await fileRes.blob()
  const ext = blob.type.includes('jpeg') ? 'jpg' : blob.type.includes('webp') ? 'webp' : 'png'
  const file = new File([blob], `ai-cover-${ratio.replace(':', 'x')}-${Date.now()}.${ext}`, { type: blob.type || 'image/png' })
  const uploaded = await upload(file)
  state.assets.unshift(uploaded)
  if (editor.value) {
    editor.value.covers ??= {}
    editor.value.covers[ratio] = uploaded.id
    editor.value.cover = editor.value.covers['3:4'] || editor.value.covers['4:3'] || editor.value.covers['16:9'] || uploaded.id
  }
  coverGen.done += 1
  return { ratio, dataUrl: await blobToDataUrl(blob) }
}

const coverModelId = ref('')
async function generateAiCover() {
  if (!editor.value || coverGen.running) return
  const ratios = [...selectedCoverRatios.value]
  if (!ratios.length) {
    ElMessage.warning('请至少选择一个封面比例')
    return
  }
  const config = readStudioConfig('image', coverModelId.value)
  if (!studioConfigured(config)) {
    ElMessage.warning('还没有配置图片生成模型，请先在「设置 → 模型配置」中填写生图接口')
    openSettings('models', 'image')
    return
  }
  saveCoverPrefs()

  const baseInfo = {
    title: (editor.value.title || '').trim(),
    desc: (editor.value.description || '').trim(),
    tags: tagText.value.trim(),
    extra: coverPromptExtra.value.trim(),
    styleId: coverStyleId.value,
    includeText: coverIncludeText.value,
    mainTitle: coverMainTitle.value.trim(),
    subTitle: coverSubTitle.value.trim(),
    hasStyleRef: Boolean(coverStyleRef.value),
    hasVideoFrame: false,
  }
  if (!baseInfo.title && !baseInfo.desc && !baseInfo.extra && !baseInfo.mainTitle) {
    ElMessage.warning('请先填写作品标题、封面主标或画面描述')
    return
  }

  const caps = imageModelCaps(config.model)
  const references = []
  if (coverStyleRef.value) references.push(coverStyleRef.value)
  if (editor.value.kind === 'video' && coverUseVideoFrame.value) {
    const frameUrl = captureVideoFrameDataUrl()
    if (frameUrl) {
      references.push(frameUrl)
      baseInfo.hasVideoFrame = true
    }
  }

  coverGen.running = true
  coverGen.jobIds = []
  coverGen.done = 0
  coverGen.total = ratios.length
  coverGen.elapsed = 0
  coverGen.status = `准备生成 ${ratios.length} 张`
  const startedAt = Date.now()
  coverGenTimer = setInterval(() => {
    coverGen.elapsed = Math.floor((Date.now() - startedAt) / 1000)
  }, 1000)

  try {
    let ok = 0
    const errs = []

    if (ratios.length > 1 && coverChainConsistent.value) {
      const primaryRatio = ratios.includes('3:4') ? '3:4' : ratios[0]
      const restRatios = ratios.filter(r => r !== primaryRatio)
      coverGen.status = `先出主图 ${primaryRatio}`
      let master = null
      try {
        master = await generateSingleRatioCover(primaryRatio, config, caps, baseInfo, references)
        if (master) ok++
      } catch (err) {
        errs.push(err?.message || '生成失败')
      }

      if (coverGen.running && restRatios.length) {
        coverGen.status = `延展 ${restRatios.join('/')}`
        const expandRefs = master?.dataUrl ? [master.dataUrl] : references
        const settled = await Promise.allSettled(
          restRatios.map(r => generateSingleRatioCover(r, config, caps, baseInfo, expandRefs, { isExpansion: Boolean(master?.dataUrl) })),
        )
        for (const r of settled) {
          if (r.status === 'fulfilled' && r.value) ok++
          else if (r.status === 'rejected') errs.push(r.reason?.message || '生成失败')
        }
      }
    } else {
      const settled = await Promise.allSettled(
        ratios.map(ratio => generateSingleRatioCover(ratio, config, caps, baseInfo, references)),
      )
      for (const r of settled) {
        if (r.status === 'fulfilled' && r.value) ok++
        else if (r.status === 'rejected') errs.push(r.reason?.message || '生成失败')
      }
    }

    if (!coverGen.running) return
    if (ok && !errs.length) {
      ElMessage.success(`已生成 ${ok} 张封面并自动填入对应比例槽位`)
    } else if (ok) {
      ElMessage.warning(`已生成 ${ok} 张封面，${errs.length} 张失败：${errs[0]}`)
    } else if (errs.length) {
      ElMessage.error(errs[0])
    }
  } finally {
    clearInterval(coverGenTimer)
    coverGenTimer = null
    coverGen.running = false
    coverGen.jobIds = []
    coverGen.status = ''
  }
}

onMounted(() => {
  window.addEventListener('keydown', onLightboxKey)
})

onBeforeUnmount(() => {
  if (coverGen.running) stopCoverGen()
  window.removeEventListener('keydown', onLightboxKey)
})

function queueImport(file, cover = false) {
  pendingImports.push(file.raw)
  if (importScheduled) return
  importScheduled = true
  queueMicrotask(async () => {
    const files = pendingImports
    pendingImports = []
    importScheduled = false
    await importFiles(files, cover)
    materialUpload.value?.clearFiles()
    coverUpload.value?.clearFiles()
  })
}

const size = n =>
  n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(1) + ' GB' : n >= 1024 ** 2 ? (n / 1024 ** 2).toFixed(1) + ' MB' : Math.ceil(n / 1024) + ' KB'
const time = n => new Date(n).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
</script>

<template>
  <section class="pub-shell" :aria-label="pageTitle">
    <!-- 数据概览顶部主操作条（发布中心、账号管理、我的作品均将刷新并入各自工具栏，不额外占行） -->
    <div v-if="section === 'metrics'" class="pub-topbar pub-topbar-compact">
      <div class="pub-topbar-actions">
        <span v-if="activeJobs" class="pub-live-pill" role="status">
          <i class="pub-dot-pulse" /> {{ activeJobs }} 项进行中
        </span>
        <el-button
          type="primary"
          :icon="IconRefresh"
          :disabled="busy || !state.engine.chromeFill?.ready"
          @click="syncAllMetrics"
        >
          一键同步账号数据
        </el-button>
        <el-button :icon="IconRefresh" :disabled="busy" @click="load()">刷新</el-button>
      </div>
    </div>

    <div v-if="error" class="pub-banner is-error" role="alert">
      <span>{{ error }}</span>
      <el-button text @click="load()">重试</el-button>
    </div>

    <div v-if="loading" class="pub-empty-card" role="status">正在读取自媒体工作区…</div>

    <template v-else>
      <div v-if="!state.engine.ready && !state.engine.chromeFill?.ready && section !== 'accounts'" class="pub-banner">
        <span>首次使用请先确认已安装 Chrome 浏览器或安装全平台发布引擎。</span>
        <el-button text type="primary" @click="router.push({ name: 'media-accounts' })">前往账号管理</el-button>
      </div>

      <!-- ==================== 1. 我的作品 ==================== -->
      <template v-if="section === 'works'">
        <Transition name="pub-fade" mode="out-in">
          <!-- 编辑器视图 -->
          <el-form v-if="editor" key="editor" class="pub-editor" label-position="top" :disabled="busy" @submit.prevent="save">
            <!-- 吸顶工具栏：返回 + 作品类型切换 + 保存/分发 -->
            <div class="pub-editor-bar">
              <div class="pub-editor-bar-left">
                <el-button text :icon="IconArrowLeft" :disabled="busy" @click="editor = null">返回</el-button>
                <div class="pub-kind-pills">
                  <button
                    v-for="(label, k) in kinds"
                    :key="k"
                    type="button"
                    class="pub-pill"
                    :class="{ 'is-active': editor.kind === k }"
                    :disabled="busy"
                    @click="editor.kind = k; changeKind()"
                  >
                    <component :is="k === 'video' ? IconVideo : k === 'note' ? IconPhoto : IconFileText" :size="14" />
                    <span>{{ label }}</span>
                  </button>
                </div>
              </div>
              <div class="pub-editor-bar-right">
                <el-button
                  v-if="editor.id"
                  plain
                  :icon="IconSend"
                  :disabled="busy"
                  @click="beginPublish(state.works.find(w => w.id === editor.id) || editor)"
                >
                  去分发
                </el-button>
                <el-button type="primary" native-type="submit" :loading="busy">保存作品</el-button>
              </div>
            </div>

            <div class="pub-editor-grid">
              <!-- 左宽栏：基础文案 + 3列横排多比例封面画廊 + 折叠分平台文案 -->
              <div class="pub-editor-main">
                <div class="pub-card">
                  <div class="pub-card-head pub-card-head-tight">
                    <h3>基础文案</h3>
                    <span class="pub-muted">{{ editor.id ? '编辑中' : '新建草稿' }}</span>
                  </div>

                  <el-form-item class="pub-field">
                    <template #label>作品标题</template>
                    <el-input v-model="editor.title" maxlength="1000" required placeholder="输入作品主标题（抖音限 30 字，视频号短标题自动截取前 16 字）" />
                  </el-form-item>

                  <el-form-item class="pub-field">
                    <template #label>{{ editor.kind === 'article' ? '文章正文' : '正文 / 简介' }}</template>
                    <el-input
                      v-model="editor.description"
                      type="textarea"
                      :rows="editor.kind === 'article' ? 12 : 4"
                      maxlength="20000"
                      :required="editor.kind === 'article'"
                      :placeholder="editor.kind === 'article' ? '填写公众号文章正文，保留段落换行' : '填写作品简介，支持多行换行'"
                    />
                  </el-form-item>

                  <el-form-item v-if="editor.kind !== 'article'" class="pub-field pub-field-last">
                    <template #label>话题标签</template>
                    <el-input v-model="tagText" placeholder="用逗号或换行分隔，例如：效率工具，AI，自媒体（抖音最多 5 个）" />
                  </el-form-item>
                </div>

                <!-- 多比例封面画廊（3列横排 + 可展开 AI 批量出图） -->
                <div class="pub-card">
                  <div class="pub-card-head pub-card-head-tight">
                    <div class="pub-head-title-group">
                      <h3>多比例封面</h3>
                      <span class="pub-muted">发布时按平台自动匹配对应比例</span>
                    </div>
                    <el-button
                      size="small"
                      :type="aiCoverOpen || coverGen.running ? 'primary' : 'default'"
                      plain
                      :icon="IconSparkles"
                      @click="aiCoverOpen = !aiCoverOpen"
                    >
                      {{ coverGen.running ? `AI 生成中 ${coverGen.done}/${coverGen.total}` : aiCoverOpen ? '收起 AI 出图' : 'AI 批量出封面' }}
                    </el-button>
                  </div>

                  <!-- 升级版 AI 出封面配置条：频道画风预设 + 风格参考图 + 主副标 + AI 策划提示词 + 先主后扩一致生成 -->
                  <div v-if="aiCoverOpen || coverGen.running" class="pub-ai-cover-drawer">
                    <!-- 1. 频道画风预设 + 风格参考图 -->
                    <div class="pub-ai-drawer-row">
                      <span class="pub-ai-label">画风</span>
                      <div class="pub-ratio-pills">
                        <button
                          v-for="preset in COVER_STYLE_PRESETS"
                          :key="preset.id"
                          type="button"
                          class="pub-pill"
                          :class="{ 'is-active': coverStyleId === preset.id }"
                          :disabled="coverGen.running"
                          @click="selectCoverStyle(preset)"
                        >
                          <span>{{ preset.label }}</span>
                        </button>
                      </div>
                      <div class="pub-style-ref-box">
                        <template v-if="coverStyleRef">
                          <img :src="coverStyleRef" alt="风格参考" class="pub-style-ref-thumb" />
                          <el-button size="small" text type="danger" :disabled="coverGen.running" @click="clearStyleRef">清除参考</el-button>
                        </template>
                        <ElUpload
                          v-else
                          :auto-upload="false"
                          :show-file-list="false"
                          accept=".png,.jpg,.jpeg,.webp"
                          :disabled="coverGen.running"
                          :on-change="onUploadStyleRef"
                        >
                          <el-button size="small" text :icon="IconPhoto" :disabled="coverGen.running">传风格参考图</el-button>
                        </ElUpload>
                      </div>
                    </div>

                    <!-- 2. 封面大字控制（主标 + 副标 + 开关 + AI 一键策划） -->
                    <div class="pub-ai-drawer-row">
                      <el-checkbox v-model="coverIncludeText" size="small" :disabled="coverGen.running" @change="saveCoverPrefs">
                        画面带大字
                      </el-checkbox>
                      <template v-if="coverIncludeText">
                        <el-input v-model="coverSubTitle" size="small" maxlength="24" :disabled="coverGen.running" placeholder="副标题（如：段祺瑞的小扇子）" />
                        <el-input v-model="coverMainTitle" size="small" maxlength="14" :disabled="coverGen.running" placeholder="主标大字（如：徐树铮）" />
                      </template>
                      <el-button size="small" plain :loading="coverPlanning" :disabled="coverGen.running" :icon="IconSparkles" @click="planCoverPrompt">
                        AI 策划提示词
                      </el-button>
                    </div>

                    <!-- 3. 可预览可微调的画面提示词 -->
                    <el-input
                      v-model="coverPromptExtra"
                      type="textarea"
                      :rows="2"
                      maxlength="600"
                      :disabled="coverGen.running"
                      placeholder="具体画面描述（点「AI 策划提示词」自动根据标题和简介提炼人物/道具/构图，也可直接手写）"
                    />

                    <!-- 4. 目标比例 + 一致性开关 + 生成按钮 -->
                    <div class="pub-ai-drawer-row">
                      <StudioModelPicker v-model="coverModelId" kind="image" />
                      <div class="pub-ratio-pills">
                        <button
                          v-for="r in coverRatios"
                          :key="r.value"
                          type="button"
                          class="pub-pill"
                          :class="{ 'is-active': selectedCoverRatios.includes(r.value) }"
                          :disabled="coverGen.running"
                          @click="toggleCoverRatio(r.value)"
                        >
                          <IconCheck v-if="selectedCoverRatios.includes(r.value)" :size="12" />
                          <span>{{ r.label }}</span>
                        </button>
                      </div>
                      <el-checkbox
                        v-if="selectedCoverRatios.length > 1"
                        v-model="coverChainConsistent"
                        size="small"
                        :disabled="coverGen.running"
                        title="先生成主图，再以主图为参考图重构图延展其他比例，保证人物画风完全统一"
                        @change="saveCoverPrefs"
                      >
                        多比例一致（先主后扩）
                      </el-checkbox>
                      <el-checkbox
                        v-if="editor.kind === 'video' && editor.assets.length"
                        v-model="coverUseVideoFrame"
                        size="small"
                        :disabled="coverGen.running"
                      >
                        参考视频帧
                      </el-checkbox>
                      <div style="margin-left: auto; display: flex; gap: 6px">
                        <el-button
                          type="primary"
                          size="small"
                          :icon="IconSparkles"
                          :loading="coverGen.running"
                          :disabled="busy || !selectedCoverRatios.length"
                          @click="generateAiCover"
                        >
                          {{ coverGen.running ? `${coverGen.status} (${coverGen.done}/${coverGen.total} · ${coverGen.elapsed}s)` : `生成 ${selectedCoverRatios.length} 张封面` }}
                        </el-button>
                        <el-button v-if="coverGen.running" size="small" type="danger" text :icon="IconPlayerStop" @click="stopCoverGen">取消</el-button>
                      </div>
                    </div>
                  </div>

                  <!-- 3 列紧凑封面条（无冗余「主封面」概念，按平台自动匹配对应比例） -->
                  <div class="pub-cover-gallery">
                    <div v-for="r in coverRatios" :key="r.value" class="pub-gallery-cell">
                      <div v-if="editor.covers?.[r.value]" class="pub-gallery-thumb" @click="openCoverLightbox(r)">
                        <img :src="assetUrl(editor.covers[r.value])" :alt="r.label" />
                        <span class="pub-cover-ratio-tag">{{ r.label }}</span>
                        <div class="pub-gallery-hover">
                          <div class="pub-gallery-hover-ops" @click.stop>
                            <el-button size="small" plain @click="openCoverLightbox(r)">大图</el-button>
                            <el-button v-if="hasDesktopPicker" size="small" plain :disabled="busy || coverGen.running" @click="pickRatioCover(r.value)">更换</el-button>
                            <ElUpload
                              v-else
                              :auto-upload="false"
                              :show-file-list="false"
                              accept=".png,.jpg,.jpeg,.webp"
                              :disabled="busy || coverGen.running"
                              :on-change="f => uploadRatioCover(r.value, f)"
                            >
                              <el-button size="small" plain :disabled="busy || coverGen.running">更换</el-button>
                            </ElUpload>
                            <el-button size="small" type="danger" plain :disabled="busy" @click="removeRatioCover(r.value)">移除</el-button>
                          </div>
                        </div>
                      </div>
                      <button
                        v-else-if="hasDesktopPicker"
                        type="button"
                        class="pub-gallery-empty"
                        :disabled="busy || coverGen.running"
                        @click="pickRatioCover(r.value)"
                      >
                        <IconUpload :size="15" />
                        <strong>{{ r.label }}</strong>
                      </button>
                      <ElUpload
                        v-else
                        class="pub-gallery-upload"
                        :auto-upload="false"
                        :show-file-list="false"
                        accept=".png,.jpg,.jpeg,.webp"
                        :disabled="busy || coverGen.running"
                        :on-change="f => uploadRatioCover(r.value, f)"
                      >
                        <button type="button" class="pub-gallery-empty" :disabled="busy || coverGen.running">
                          <IconUpload :size="15" />
                          <strong>{{ r.label }}</strong>
                        </button>
                      </ElUpload>
                      <small class="pub-gallery-plat">{{ r.platforms }}</small>
                    </div>
                  </div>
                </div>

                <!-- 分平台差异化文案（默认收起，点击任一平台直接展开） -->
                <div class="pub-card">
                  <div class="pub-card-head pub-card-head-tight">
                    <div class="pub-head-title-group">
                      <h3>按平台定制文案</h3>
                      <span class="pub-muted">可选，留空自动沿用主文案</span>
                    </div>
                    <el-button text size="small" @click="overridesOpen = !overridesOpen">
                      {{ overridesOpen ? '收起' : '展开定制' }}
                    </el-button>
                  </div>

                  <div class="pub-platform-tabs" :class="{ 'is-compact': !overridesOpen }">
                    <button
                      v-for="p in editorCompatiblePlatforms"
                      :key="p.id"
                      type="button"
                      class="pub-plat-tab"
                      :class="{
                        'is-active': overridesOpen && activeOverridePlatform === p.id,
                        'has-custom': Boolean(editor.overrides[p.id]?.title || editor.overrides[p.id]?.description),
                      }"
                      @click="activeOverridePlatform = p.id; overridesOpen = true"
                    >
                      <PlatformIcon :platform="p.id" :size="18" />
                      <span>{{ p.name }}</span>
                      <i v-if="editor.overrides[p.id]?.title || editor.overrides[p.id]?.description" class="pub-custom-dot" />
                    </button>
                  </div>

                  <template v-if="overridesOpen">
                    <template v-for="p in editorCompatiblePlatforms" :key="p.id">
                      <div v-if="activeOverridePlatform === p.id" class="pub-plat-pane">
                        <template v-if="p.id === 'bilibili'">
                          <div class="pub-inline-fields">
                            <el-form-item class="pub-field">
                              <template #label>B站分区</template>
                              <el-input v-model="editor.bilibiliCategory" maxlength="100" placeholder="例如：科技/计算机技术" />
                            </el-form-item>
                            <el-form-item class="pub-field">
                              <template #label>投稿类型</template>
                              <el-select v-model="editor.bilibiliCopyright">
                                <el-option value="original" label="自制" />
                                <el-option value="reprint" label="转载" />
                              </el-select>
                            </el-form-item>
                          </div>
                          <el-form-item v-if="editor.bilibiliCopyright === 'reprint'" class="pub-field">
                            <template #label>转载来源</template>
                            <el-input v-model="editor.bilibiliSource" maxlength="1000" placeholder="原作品链接或来源" />
                          </el-form-item>
                        </template>
                        <el-form-item class="pub-field">
                          <template #label>{{ p.name }}专属标题 · 最多 {{ p.titleLimit }} 字</template>
                          <el-input v-model="editor.overrides[p.id].title" :maxlength="p.titleLimit" placeholder="留空使用作品主标题" />
                        </el-form-item>
                        <el-form-item class="pub-field pub-field-last">
                          <template #label>{{ editor.kind === 'article' ? p.name + '专属正文' : p.name + '专属简介' }}</template>
                          <el-input v-model="editor.overrides[p.id].description" type="textarea" :rows="3" maxlength="20000" placeholder="留空使用作品主简介" />
                        </el-form-item>
                      </div>
                    </template>
                  </template>
                </div>
              </div>

              <!-- 右栏：吸顶媒体预览台（仅放视频/图片素材预览与紧凑操作条，滚动写文案时始终伴随） -->
              <aside class="pub-editor-side is-sticky">
                <div class="pub-card">
                  <div class="pub-card-head pub-card-head-tight">
                    <h3>{{ editor.kind === 'video' ? '视频预览' : editor.kind === 'article' ? '文章配图' : '图片素材' }}</h3>
                    <span v-if="editor.kind === 'video' && editor.assets.length && assetById(editor.assets[0])" class="pub-muted">
                      {{ size(assetById(editor.assets[0]).size) }}
                    </span>
                  </div>

                  <!-- 视频播放器 -->
                  <div v-if="editor.kind === 'video' && editor.assets.length" class="pub-video-preview">
                    <video
                      ref="videoPreview"
                      :key="editor.assets[0]"
                      :src="assetUrl(editor.assets[0])"
                      controls
                      playsinline
                      preload="metadata"
                      crossorigin="anonymous"
                    />
                    <div class="pub-video-meta">
                      <span class="pub-asset-name" :title="assetTip(editor.assets[0])">{{ assetName(editor.assets[0]) }}</span>
                      <div class="pub-video-actions">
                        <el-button size="small" plain :icon="IconCamera" :disabled="busy" @click="captureFrameAsCover">截帧做封面</el-button>
                        <el-button v-if="hasDesktopPicker" size="small" plain :disabled="busy" :icon="IconUpload" @click="pickVideoOrNote">更换</el-button>
                        <ElUpload
                          v-else
                          ref="materialUpload"
                          :auto-upload="false"
                          :show-file-list="false"
                          :disabled="busy"
                          accept=".mp4,.mov,.webm,.m4v"
                          :on-change="file => queueImport(file)"
                        >
                          <el-button size="small" plain :disabled="busy" :icon="IconUpload">更换</el-button>
                        </ElUpload>
                        <el-button text size="small" type="danger" :disabled="busy" @click="editor.assets = []">移除</el-button>
                      </div>
                    </div>
                  </div>

                  <!-- 未上传素材 / 图文多图上传区 -->
                  <div
                    v-else-if="hasDesktopPicker"
                    class="pub-upload-box"
                    role="button"
                    tabindex="0"
                    @click="pickVideoOrNote"
                    @keydown.enter.prevent="pickVideoOrNote"
                  >
                    <div class="pub-dropzone" :class="{ 'is-disabled': busy }">
                      <IconUpload :size="24" />
                      <strong>{{ busy ? '正在关联本地文件…' : '点击选择本地素材（直接引用原路径）' }}</strong>
                      <span>{{ editor.kind === 'video' ? 'MP4 / MOV / WebM / M4V，最大 2GB，不重复占用磁盘' : 'PNG / JPG / WebP，最多 18 张，不重复占用磁盘' }}</span>
                    </div>
                  </div>
                  <ElUpload
                    v-else
                    ref="materialUpload"
                    class="pub-upload-box"
                    drag
                    :auto-upload="false"
                    :show-file-list="false"
                    :disabled="busy"
                    :multiple="editor.kind !== 'video'"
                    :accept="editor.kind === 'video' ? '.mp4,.mov,.webm,.m4v' : '.png,.jpg,.jpeg,.webp'"
                    :on-change="file => queueImport(file)"
                  >
                    <div class="pub-dropzone" :class="{ 'is-disabled': busy }">
                      <IconUpload :size="24" />
                      <strong>{{ busy && uploadProgress ? uploadProgress : '拖入或点击导入本地素材' }}</strong>
                      <span>{{ editor.kind === 'video' ? 'MP4 / MOV / WebM / M4V，最大 2GB' : 'PNG / JPG / WebP，最多 18 张' }}</span>
                    </div>
                  </ElUpload>

                  <!-- 图文缩略图预览 -->
                  <div v-if="editor.kind !== 'video' && editor.assets.length" class="pub-note-thumbs">
                    <div v-for="(id, i) in editor.assets" :key="id" class="pub-note-thumb">
                      <img :src="assetUrl(id)" :alt="assetName(id)" />
                      <button type="button" class="pub-note-thumb-del" title="移除" @click="editor.assets.splice(i, 1)">×</button>
                    </div>
                  </div>

                  <!-- 紧凑素材库复用 -->
                  <div class="pub-reuse-bar">
                    <el-select
                      :model-value="''"
                      size="small"
                      placeholder="或从本地素材库复用…"
                      :disabled="busy"
                      @change="id => { if (id && !editor.assets.includes(id)) { if (editor.kind === 'video') editor.assets = [id]; else editor.assets.push(id) } }"
                    >
                      <el-option
                        v-for="a in state.assets.filter(a => a.type === (editor.kind === 'video' ? 'video' : 'image'))"
                        :key="a.id"
                        :value="a.id"
                        :label="a.name + ' · ' + size(a.size)"
                      />
                    </el-select>
                  </div>
                </div>
              </aside>
            </div>
          </el-form>

          <!-- 作品卡片网格视图 -->
          <div v-else key="listing">
            <div class="pub-filter-bar">
              <div class="pub-filter-left">
                <div v-if="state.works.length" class="pub-search-wrap">
                  <el-input v-model="keyword" clearable placeholder="搜索作品标题或简介…" type="search" />
                </div>
                <div v-if="state.works.length" class="pub-kind-pills">
                  <button type="button" class="pub-pill" :class="{ 'is-active': kindFilter === 'all' }" @click="kindFilter = 'all'">
                    全部 ({{ state.works.length }})
                  </button>
                  <button
                    v-for="(label, k) in kinds"
                    :key="k"
                    type="button"
                    class="pub-pill"
                    :class="{ 'is-active': kindFilter === k }"
                    @click="kindFilter = k"
                  >
                    {{ label }}
                  </button>
                </div>
              </div>
              <div class="pub-filter-actions">
                <span v-if="activeJobs" class="pub-live-pill" role="status">
                  <i class="pub-dot-pulse" /> {{ activeJobs }} 项进行中
                </span>
                <el-button type="primary" :icon="IconPlus" @click="edit()">新建作品</el-button>
                <el-button :icon="IconRefresh" :disabled="busy" @click="load()">刷新</el-button>
              </div>
            </div>

            <div v-if="!filteredWorks.length" class="pub-empty-card">
              <IconFolder :size="44" stroke-width="1.3" />
              <h2>{{ state.works.length ? '没有匹配的作品' : '还没有作品，开始创作第一条吧' }}</h2>
              <p>{{ state.works.length ? '试试换个关键词或切换作品类型筛选。' : '导入视频、图文或文章，写好一份文案即可安全分发到抖音、视频号等多个平台。' }}</p>
              <el-button v-if="!state.works.length" type="primary" :icon="IconPlus" @click="edit()">创建第一份作品</el-button>
            </div>

            <div v-else class="pub-work-grid">
              <article v-for="w in filteredWorks" :key="w.id" class="pub-work-card">
                <!-- 封面视觉区 -->
                <div class="pub-work-thumb" :class="`is-${w.kind}`" @click="edit(w)">
                  <img v-if="w.cover" :src="assetUrl(w.cover)" :alt="w.title" loading="lazy" />
                  <video
                    v-else-if="w.kind === 'video' && w.assets.length"
                    class="pub-work-video-thumb"
                    :src="assetUrl(w.assets[0]) + '#t=0.5'"
                    muted
                    playsinline
                    preload="metadata"
                  />
                  <div v-else class="pub-work-placeholder">
                    <component :is="w.kind === 'video' ? IconVideo : w.kind === 'note' ? IconPhoto : IconFileText" :size="36" stroke-width="1.4" />
                    <span v-if="w.assets.length">{{ assetName(w.assets[0]) }}</span>
                  </div>
                  <span class="pub-thumb-badge">{{ kinds[w.kind] }}</span>
                  <span v-if="w.assets.length && assetById(w.assets[0])" class="pub-thumb-meta">
                    {{ w.kind === 'video' ? size(assetById(w.assets[0]).size) : `${w.assets.length} 张图` }}
                  </span>
                </div>

                <!-- 文本与话题 -->
                <div class="pub-work-body">
                  <h2 :title="w.title">{{ w.title }}</h2>
                  <p class="pub-work-desc">{{ w.description || '暂无简介' }}</p>
                  <div v-if="w.tags?.length" class="pub-tag-row">
                    <span v-for="t in w.tags.slice(0, 3)" :key="t" class="pub-topic-chip">#{{ t }}</span>
                    <span v-if="w.tags.length > 3" class="pub-topic-more">+{{ w.tags.length - 3 }}</span>
                  </div>
                </div>

                <!-- 已分发平台图标轨迹 -->
                <div class="pub-work-tracks">
                  <template v-if="workPlatformBadges(w.id).length">
                    <span class="pub-tracks-label">分发记录</span>
                    <div class="pub-tracks-icons">
                      <span
                        v-for="j in workPlatformBadges(w.id)"
                        :key="j.id"
                        class="pub-track-badge"
                        :title="`${platform(j.platform)?.name || j.platform} · ${statuses[j.status] || j.status}`"
                      >
                        <PlatformIcon :platform="j.platform" :size="20" />
                        <i class="pub-track-dot" :data-status="j.status" />
                      </span>
                    </div>
                  </template>
                  <span v-else class="pub-tracks-empty">尚未分发</span>
                  <time class="pub-work-time">{{ time(w.updated) }}</time>
                </div>

                <!-- 底部操作栏 -->
                <div class="pub-work-footer">
                  <div class="pub-work-footer-left">
                    <el-button text size="small" :icon="IconEdit" :disabled="busy" @click="edit(w)">编辑</el-button>
                    <el-button text size="small" type="danger" :icon="IconTrash" :disabled="busy" @click="removeWork(w)">删除</el-button>
                  </div>
                  <el-button type="primary" size="small" :icon="IconSend" :disabled="busy" @click="beginPublish(w)">分发作品</el-button>
                </div>
              </article>
            </div>
          </div>
        </Transition>
      </template>

      <!-- ==================== 2. 账号管理 ==================== -->
      <template v-else-if="section === 'accounts'">
        <!-- 双通道引擎状态卡片 -->
        <section class="pub-engine-grid" aria-label="发布通道状态">
          <div class="pub-engine-card is-highlight">
            <div class="pub-engine-card-top">
              <div class="pub-engine-title">
                <IconShieldCheck :size="20" class="pub-icon-success" />
                <strong>Chrome 安全填表</strong>
                <span class="pub-badge-rec">防风控推荐</span>
              </div>
              <el-tag size="small" :type="state.engine.chromeFill?.ready ? 'success' : 'danger'" effect="light">
                {{ state.engine.chromeFill?.ready ? '已就绪' : '未检测到 Chrome' }}
              </el-tag>
            </div>
            <p class="pub-engine-desc">直连本机正式版 Chrome，免安装 Python；自动上传视频并填好表单，最后由你亲手点击发布。</p>
            <div class="pub-engine-platforms">
              <span class="pub-muted">支持平台：</span>
              <span class="pub-plat-chip"><PlatformIcon platform="douyin" :size="18" /> 抖音</span>
              <span class="pub-plat-chip"><PlatformIcon platform="tencent" :size="18" /> 微信视频号</span>
            </div>
          </div>

          <div class="pub-engine-card">
            <div class="pub-engine-card-top">
              <div class="pub-engine-title">
                <IconPlugConnected :size="20" />
                <strong>全平台自动化引擎</strong>
              </div>
              <el-tag
                size="small"
                effect="light"
                :type="state.engine.installation.status === 'failed' ? 'danger' : state.engine.installation.status === 'running' ? 'warning' : state.engine.ready ? 'success' : 'info'"
              >
                {{ state.engine.installation.status === 'running' ? '安装中' : state.engine.installation.status === 'failed' ? '安装失败' : state.engine.ready ? '已就绪' : '按需安装' }}
              </el-tag>
            </div>
            <p class="pub-engine-desc">用于小红书、快手、B站、公众号及自动投稿/草稿同步（需 Python 3.10–3.12）。</p>
            <div class="pub-engine-bottom">
              <div class="pub-mini-icons">
                <PlatformIcon v-for="pid in ['xiaohongshu', 'kuaishou', 'bilibili', 'wechat']" :key="pid" :platform="pid" :size="20" />
              </div>
              <el-button
                size="small"
                :type="state.engine.ready ? '' : 'primary'"
                plain
                :loading="state.engine.installation.status === 'running'"
                :disabled="busy || !!activeJobs"
                @click="install"
              >
                {{ state.engine.ready ? '检查安装' : '安装全平台引擎' }}
              </el-button>
            </div>
            <p
              v-if="['running', 'failed'].includes(state.engine.installation.status) && state.engine.installation.message"
              class="pub-engine-msg"
              :class="{ 'is-error': state.engine.installation.status === 'failed' }"
            >
              {{ state.engine.installation.message }}
            </p>
          </div>
        </section>

        <!-- 可视化添加账号栏 -->
        <section class="pub-card pub-add-account-card" aria-label="添加创作账号">
          <div class="pub-card-head">
            <div class="pub-head-title-group">
              <h3>添加创作账号</h3>
              <span class="pub-muted">先点选平台图标，再起一个便于区分的账号备注名</span>
            </div>
            <el-button size="small" :icon="IconRefresh" :disabled="busy" @click="load()">刷新</el-button>
          </div>
          <div class="pub-platform-picker">
            <button
              v-for="p in state.platforms"
              :key="p.id"
              type="button"
              class="pub-platform-option"
              :class="{ 'is-selected': newAccount.platform === p.id }"
              @click="newAccount.platform = p.id"
            >
              <PlatformIcon :platform="p.id" :size="30" />
              <div class="pub-platform-option-copy">
                <strong>{{ p.name }}</strong>
                <small>{{ p.safeFillKinds?.length ? '支持安全填表' : p.kinds.map(k => kinds[k]).join('/') }}</small>
              </div>
              <i v-if="newAccount.platform === p.id" class="pub-check-mark"><IconCheck :size="12" /></i>
            </button>
          </div>
          <form class="pub-add-account-row" @submit.prevent="addAccount">
            <el-input v-model="newAccount.name" maxlength="60" required placeholder="输入账号名称，例如：我的主号 / 科技号" :disabled="busy" />
            <el-button type="primary" native-type="submit" :loading="busy" :icon="IconPlus">添加账号</el-button>
          </form>
        </section>

        <!-- 账号卡片墙 -->
        <div v-if="!state.accounts.length" class="pub-empty-card">
          <IconUsers :size="42" stroke-width="1.3" />
          <h2>连接你的第一个创作账号</h2>
          <p>在上方选择抖音或微信视频号并添加账号，随后点击「扫码登录」在真实 Chrome 中完成登录。</p>
        </div>

        <div v-else class="pub-account-grid">
          <article v-for="a in state.accounts" :key="a.id" class="pub-account-card">
            <div class="pub-account-card-head">
              <PlatformIcon :platform="a.platform" :size="42" />
              <div class="pub-account-meta">
                <strong :title="a.name">{{ a.name }}</strong>
                <span>{{ platform(a.platform)?.name || a.platform }}</span>
              </div>
              <span class="pub-status-chip" :data-status="a.status">
                <i class="pub-status-dot" />
                {{ statuses[a.status] || a.status }}
              </span>
            </div>

            <div class="pub-account-caps">
              <span v-if="a.followers != null" class="pub-cap-tag is-fans">
                {{ fmtNum(a.followers) }} 粉丝
              </span>
              <span v-if="platform(a.platform)?.safeFillKinds?.length" class="pub-cap-tag is-safe">
                <IconShieldCheck :size="13" /> Chrome 安全填表
              </span>
              <span v-if="platform(a.platform)?.draftKinds?.length" class="pub-cap-tag">支持草稿箱</span>
              <span class="pub-cap-tag">{{ (platform(a.platform)?.kinds || []).map(k => kinds[k]).join(' / ') }}</span>
            </div>

            <div class="pub-account-actions">
              <el-button
                size="small"
                type="primary"
                plain
                :disabled="busy || (!state.engine.ready && !canAccountUseChrome(a)) || a.status === 'working'"
                @click="accountAction(a, 'login')"
              >
                扫码登录
              </el-button>
              <el-button
                v-if="canAccountUseChrome(a)"
                size="small"
                :disabled="busy || a.status === 'working'"
                @click="accountAction(a, 'sync')"
              >
                同步数据
              </el-button>
              <el-button
                v-else
                size="small"
                :disabled="busy || !state.engine.ready || a.status === 'working'"
                @click="accountAction(a, 'check')"
              >
                检查登录
              </el-button>
              <el-button
                size="small"
                text
                type="danger"
                :disabled="busy || a.status === 'working'"
                @click="removeAccount(a)"
              >
                移除
              </el-button>
            </div>
          </article>
        </div>

        <p class="pub-footnote">账号会话按独立目录保存在本机，不上传云端。登录过期或需要扫码验证时，直接在弹出的浏览器中完成即可。</p>
      </template>

      <!-- ==================== 3. 数据概览 ==================== -->
      <template v-else-if="section === 'metrics'">
        <!-- 4 格核心 KPI -->
        <div class="pub-metrics-kpis">
          <div class="pub-metric-kpi">
            <span>总粉丝数</span>
            <strong>{{ fmtNum(metrics.totals.followers) }}</strong>
            <small>来自已同步账号</small>
          </div>
          <div class="pub-metric-kpi">
            <span>累计播放</span>
            <strong>{{ fmtNum(metrics.totals.views) }}</strong>
            <small>{{ metrics.items.length }} 条已采作品</small>
          </div>
          <div class="pub-metric-kpi">
            <span>累计点赞</span>
            <strong>{{ fmtNum(metrics.totals.likes) }}</strong>
            <small>全平台汇总</small>
          </div>
          <div class="pub-metric-kpi">
            <span>互动总量</span>
            <strong>{{ fmtNum((metrics.totals.comments || 0) + (metrics.totals.favorites || 0) + (metrics.totals.shares || 0)) }}</strong>
            <small>评论 {{ fmtNum(metrics.totals.comments) }} · 收藏 {{ fmtNum(metrics.totals.favorites) }} · 分享 {{ fmtNum(metrics.totals.shares) }}</small>
          </div>
        </div>

        <!-- 账号粉丝与趋势卡片 -->
        <section v-if="metrics.accounts.length" class="pub-metrics-accounts">
          <article v-for="a in metrics.accounts" :key="a.id" class="pub-metric-account-card">
            <div class="pub-metric-account-head">
              <PlatformIcon :platform="a.platform" :size="38" />
              <div class="pub-account-meta">
                <strong>{{ a.name }}</strong>
                <span>{{ platform(a.platform)?.name || a.platform }}{{ a.metricsUpdated ? ` · 更新于 ${time(a.metricsUpdated)}` : ' · 尚未同步' }}</span>
              </div>
              <el-button
                v-if="canAccountUseChrome(a)"
                size="small"
                plain
                :disabled="busy || a.status === 'working'"
                @click="accountAction(a, 'sync')"
              >
                同步
              </el-button>
            </div>
            <div class="pub-metric-account-nums">
              <div><small>粉丝</small><strong>{{ fmtNum(a.followers) }}</strong></div>
              <div><small>作品</small><strong>{{ a.stats?.count || 0 }}</strong></div>
              <div><small>总播放</small><strong>{{ fmtNum(a.stats?.views || 0) }}</strong></div>
              <div><small>总点赞</small><strong>{{ fmtNum(a.stats?.likes || 0) }}</strong></div>
            </div>
            <div v-if="fanBars(a.history).length" class="pub-fan-bars" aria-label="近期粉丝趋势">
              <div v-for="b in fanBars(a.history)" :key="b.day" class="pub-fan-bar-col" :title="`${b.day}：${b.followers} 粉丝${b.gain != null ? `（+${b.gain}）` : ''}`">
                <span class="pub-fan-bar" :style="{ height: b.pct + '%' }" />
                <small>{{ b.day }}</small>
              </div>
            </div>
          </article>
        </section>

        <!-- 作品数据表现榜 -->
        <section class="pub-card">
          <div class="pub-card-head">
            <h3>作品数据表现</h3>
            <div class="pub-metrics-toolbar">
              <el-select v-model="metricsAccountFilter" size="small" style="width: 160px">
                <el-option value="all" label="全部账号" />
                <el-option v-for="a in metrics.accounts" :key="a.id" :value="a.id" :label="`${platform(a.platform)?.name || a.platform} · ${a.name}`" />
              </el-select>
              <el-select v-model="metricsSort" size="small" style="width: 130px">
                <el-option value="views" label="按播放量排序" />
                <el-option value="recent" label="按发布时间排序" />
              </el-select>
            </div>
          </div>

          <div v-if="!filteredMetricItems.length" class="pub-empty-card">
            <IconChartBar :size="40" stroke-width="1.3" />
            <h2>还没有作品数据</h2>
            <p>点击右上角「一键同步账号数据」，工作台会在后台通过已登录的 Chrome 静默拉取抖音与微信视频号的粉丝与作品表现。</p>
          </div>

          <div v-else class="pub-metrics-table">
            <div class="pub-metrics-row is-head">
              <span>作品</span>
              <span>播放</span>
              <span>点赞</span>
              <span>评论</span>
              <span>收藏</span>
              <span>分享</span>
            </div>
            <div v-for="it in filteredMetricItems" :key="`${it.accountId}-${it.itemId}`" class="pub-metrics-row">
              <div class="pub-metrics-item-info">
                <PlatformIcon :platform="it.platform" :size="26" />
                <div class="pub-metrics-item-text">
                  <a v-if="it.url" :href="it.url" target="_blank" rel="noopener noreferrer" class="pub-metrics-link">
                    {{ it.title }} <IconExternalLink :size="13" />
                  </a>
                  <strong v-else>{{ it.title }}</strong>
                  <small>{{ it.accountName }}{{ it.publishedAt ? ` · ${it.publishedAt.slice(0, 10)}` : '' }}</small>
                </div>
              </div>
              <strong>{{ fmtNum(it.views) }}</strong>
              <span>{{ fmtNum(it.likes) }}</span>
              <span>{{ fmtNum(it.comments) }}</span>
              <span>{{ fmtNum(it.favorites) }}</span>
              <span>{{ fmtNum(it.shares) }}</span>
            </div>
          </div>
        </section>

        <p class="pub-footnote">数据采集直接复用本机已登录的 Chrome 创作者后台，仅读取你自己的账号与作品数据，建议每天同步 1–2 次。</p>
      </template>

      <!-- ==================== 4. 发布中心 ==================== -->
      <template v-else>
        <!-- 顶部状态 KPI 筛选条 -->
        <div v-if="state.jobs.length" class="pub-kpi-grid">
          <button type="button" class="pub-kpi-card" :class="{ 'is-active': jobFilter === 'all' }" @click="jobFilter = 'all'">
            <span>全部记录</span>
            <strong>{{ jobCounts.all }}</strong>
          </button>
          <button type="button" class="pub-kpi-card is-live" :class="{ 'is-active': jobFilter === 'active' }" @click="jobFilter = 'active'">
            <span>进行中</span>
            <strong>{{ jobCounts.active }}</strong>
          </button>
          <button type="button" class="pub-kpi-card is-warn" :class="{ 'is-active': jobFilter === 'pendingConfirm' }" @click="jobFilter = 'pendingConfirm'">
            <span>待你发布 / 需核对</span>
            <strong>{{ jobCounts.pendingConfirm }}</strong>
          </button>
          <button type="button" class="pub-kpi-card is-ok" :class="{ 'is-active': jobFilter === 'done' }" @click="jobFilter = 'done'">
            <span>已完成</span>
            <strong>{{ jobCounts.done }}</strong>
          </button>
          <button type="button" class="pub-kpi-card is-bad" :class="{ 'is-active': jobFilter === 'failed' }" @click="jobFilter = 'failed'">
            <span>未完成 / 已取消</span>
            <strong>{{ jobCounts.failed }}</strong>
          </button>
        </div>

        <div class="pub-jobs-toggle">
          <el-checkbox v-if="hiddenJobs || showMaintenance" v-model="showMaintenance">
            显示已完成的账号登录与检查记录{{ hiddenJobs ? `（已折叠 ${hiddenJobs} 条）` : '' }}
          </el-checkbox>
          <span v-else />
          <div class="pub-topbar-actions">
            <span v-if="activeJobs" class="pub-live-pill" role="status">
              <i class="pub-dot-pulse" /> {{ activeJobs }} 项进行中
            </span>
            <el-button size="small" :icon="IconRefresh" :disabled="busy" @click="load()">刷新</el-button>
          </div>
        </div>

        <div v-if="!state.jobs.length" class="pub-empty-card">
          <IconSend :size="42" stroke-width="1.3" />
          <h2>还没有发布任务</h2>
          <p>去「我的作品」挑一条视频，选择抖音或微信视频号发起「Chrome 安全填表」试试。</p>
          <el-button type="primary" @click="router.push({ name: 'media-works' })">前往我的作品</el-button>
        </div>

        <div v-else-if="!visibleJobs.length" class="pub-empty-card">
          <p>当前筛选状态下暂无任务记录。</p>
        </div>

        <ol v-else class="pub-job-list">
          <li v-for="j in visibleJobs" :key="j.id" class="pub-job-card" :data-status="j.status">
            <PlatformIcon :platform="j.platform" :size="44" />
            <div class="pub-job-main">
              <div class="pub-job-head">
                <h2>{{ j.title || ({ login: '账号扫码登录', check: '检查登录状态', sync: '同步账号与作品数据' })[j.action] }}</h2>
                <span class="pub-status-chip" :data-status="j.status">
                  <i class="pub-status-dot" />
                  {{ statuses[j.status] || j.status }}
                </span>
              </div>
              <div class="pub-job-sub">
                <span>{{ platform(j.platform)?.name || j.platform }} · {{ j.accountName }}</span>
                <span v-if="j.mode === 'fill'" class="pub-mode-badge is-fill">Chrome 安全填表</span>
                <span v-else-if="j.mode === 'draft'" class="pub-mode-badge is-draft">同步草稿</span>
                <span v-else-if="j.action === 'publish'" class="pub-mode-badge">自动发布</span>
                <time><IconClock :size="12" /> {{ time(j.created) }}</time>
              </div>
              <p v-if="j.message" class="pub-job-msg" role="status">{{ j.message }}</p>
              <div v-if="active(j.status) || ['unknown', 'submitted', 'filled'].includes(j.status)" class="pub-job-ops">
                <el-button
                  v-if="active(j.status)"
                  size="small"
                  plain
                  type="danger"
                  :disabled="busy"
                  @click="perform(() => api('/jobs/' + j.id + '/cancel', 'POST', {}))"
                >
                  {{ j.status === 'queued' ? '取消任务' : '停止执行' }}
                </el-button>
                <template v-else>
                  <el-button
                    size="small"
                    type="primary"
                    :disabled="busy"
                    @click="resolveJob(j, j.mode === 'draft' ? 'draft' : 'published')"
                  >
                    {{ j.mode === 'draft' ? '已在平台确认草稿' : '已在平台确认发布' }}
                  </el-button>
                  <el-button size="small" plain :disabled="busy" @click="resolveJob(j, 'failed')">
                    {{ j.mode === 'draft' ? '确认未保存' : '确认未发布' }}
                  </el-button>
                </template>
              </div>
            </div>
          </li>
        </ol>

        <p class="pub-footnote">“已填好 · 待你发布”表示表单和视频已在 Chrome 就绪，去浏览器核对并亲手点发布即可，回来点击「已在平台确认发布」完成归档。</p>
      </template>
    </template>

    <!-- ==================== 分发作品弹窗 ==================== -->
    <el-dialog
      class="pub-dialog"
      :model-value="!!publishing"
      title="分发作品"
      width="min(680px, 94vw)"
      :close-on-click-modal="false"
      :before-close="done => { if (!busy) done() }"
      @update:model-value="value => { if (!value && !busy) publishing = null }"
    >
      <template v-if="publishing">
        <!-- 作品预览条 -->
        <div class="pub-dialog-work">
          <div class="pub-dialog-thumb">
            <img v-if="publishing.cover" :src="assetUrl(publishing.cover)" :alt="publishing.title" />
            <component :is="publishing.kind === 'video' ? IconVideo : publishing.kind === 'note' ? IconPhoto : IconFileText" v-else :size="22" />
          </div>
          <div class="pub-dialog-work-copy">
            <strong>{{ publishing.title }}</strong>
            <span>{{ kinds[publishing.kind] }} · {{ publishing.assets.map(assetName).join('、') }}</span>
          </div>
        </div>

        <!-- 可视化分发模式卡片 -->
        <div class="pub-dialog-section">
          <label class="pub-dialog-label">1. 选择分发方式</label>
          <div class="pub-mode-grid">
            <button
              type="button"
              class="pub-mode-card"
              :class="{ 'is-selected': publishedMode === 'fill' }"
              @click="publishedMode = 'fill'; selectedAccounts = []"
            >
              <div class="pub-mode-card-top">
                <IconShieldCheck :size="18" class="pub-icon-success" />
                <strong>安全填表</strong>
                <span class="pub-badge-rec">推荐</span>
              </div>
              <small>真实 Chrome 填好表单，你亲手点发布（抖音/视频号）</small>
            </button>
            <button
              type="button"
              class="pub-mode-card"
              :class="{ 'is-selected': publishedMode === 'publish' }"
              @click="publishedMode = 'publish'; selectedAccounts = []"
            >
              <div class="pub-mode-card-top">
                <IconSparkles :size="18" />
                <strong>自动发布</strong>
              </div>
              <small>由全平台引擎自动完成投稿</small>
            </button>
            <button
              type="button"
              class="pub-mode-card"
              :class="{ 'is-selected': publishedMode === 'draft' }"
              @click="publishedMode = 'draft'; selectedAccounts = []"
            >
              <div class="pub-mode-card-top">
                <IconFileText :size="18" />
                <strong>同步草稿</strong>
              </div>
              <small>存入平台草稿箱（视频号/公众号）</small>
            </button>
          </div>
        </div>

        <!-- 带平台图标的账号选择网格 -->
        <div class="pub-dialog-section">
          <label class="pub-dialog-label">2. 选择目标账号</label>
          <div v-if="!compatibleAccounts.length" class="pub-banner">
            <span>还没有支持此作品类型的账号。</span>
            <el-button text type="primary" @click="publishing = null; router.push({ name: 'media-accounts' })">前往添加账号</el-button>
          </div>
          <div v-else class="pub-dialog-accounts">
            <button
              v-for="a in compatibleAccounts"
              :key="a.id"
              type="button"
              class="pub-dialog-account"
              :class="{
                'is-selected': selectedAccounts.includes(a.id),
                'is-disabled': isAccountDisabledInDialog(a),
              }"
              :disabled="isAccountDisabledInDialog(a)"
              @click="toggleDialogAccount(a)"
            >
              <PlatformIcon :platform="a.platform" :size="34" />
              <div class="pub-dialog-account-copy">
                <strong>{{ a.name }}</strong>
                <small>{{ platform(a.platform)?.name }} · {{ accountHintInDialog(a) }}</small>
              </div>
              <i class="pub-dialog-check" :class="{ 'is-checked': selectedAccounts.includes(a.id) }">
                <IconCheck v-if="selectedAccounts.includes(a.id)" :size="12" />
              </i>
            </button>
          </div>
        </div>
      </template>

      <template #footer>
        <el-button :disabled="busy" @click="publishing = null">取消</el-button>
        <el-button type="primary" :loading="busy" :disabled="!canDistribute || !selectedAccounts.length" @click="publish">
          {{ publishedMode === 'fill' ? '开始安全填表' : publishedMode === 'draft' ? '同步草稿' : '开始分发' }}
          {{ selectedAccounts.length ? `(${selectedAccounts.length})` : '' }}
        </el-button>
      </template>
    </el-dialog>
  </section>

  <!-- 封面大图灯箱预览 -->
  <Teleport to="body">
    <div v-if="coverLightbox" class="pub-lightbox" role="dialog" aria-modal="true" @click.self="coverLightbox = null">
      <div class="pub-lightbox-head">
        <div class="pub-lightbox-tabs">
          <button
            v-for="item in editorCoverEntries"
            :key="item.ratio"
            type="button"
            class="pub-lightbox-tab"
            :class="{ 'is-active': coverLightbox.ratio === item.ratio }"
            @click="coverLightbox = { ratio: item.ratio, label: item.label, url: assetUrl(item.id) }"
          >
            {{ item.label }}
          </button>
        </div>
        <button type="button" class="pub-lightbox-close" aria-label="关闭预览" @click="coverLightbox = null">✕</button>
      </div>
      <img :src="coverLightbox.url" :alt="coverLightbox.label" class="pub-lightbox-img" @click.stop />
    </div>
  </Teleport>
</template>
