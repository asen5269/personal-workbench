<script setup>
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRouter, useRoute, onBeforeRouteLeave } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  IconArrowLeft, IconPlus, IconSparkles, IconTrash, IconDownload,
  IconMovie, IconSearch, IconSettings, IconChevronRight,
  IconLoader2, IconPencil, IconAlertTriangle, IconCircleCheck, IconInfoCircle
} from '@tabler/icons-vue'
import AppDialog from '../components/AppDialog.vue'
import DramaProjectHub from '../components/drama/DramaProjectHub.vue'
import DramaScriptView from '../components/drama/DramaScriptView.vue'
import DramaCreateDialog from '../components/drama/DramaCreateDialog.vue'
import DramaAssetsView from '../components/drama/DramaAssetsView.vue'
import DramaStoryboardsView from '../components/drama/DramaStoryboardsView.vue'
import DramaFeedView from '../components/drama/DramaFeedView.vue'
import { readModelConfig, isConfigured } from '../state/model-config.js'
import { openSettings } from '../state/ui.js'
import { generateDramaImage } from '../utils/drama-image.js'
import { bookshelfStorage, listBooks } from '../utils/bookshelf-storage.js'
import { decodeNovelFile, splitTxtChapters } from '../utils/novel-txt.js'
import { createDirtyTracker, EPISODE_FIELDS, PROJECT_FIELDS } from '../utils/drama-dirty.js'
import { episodeAssetIds } from '../utils/drama-episode-assets.js'

const router = useRouter()
const route = useRoute()

const VISUAL_FORMS = ['风格化三维', '国漫二次元', '二维动态漫', '实拍写实', '水墨笔触', 'Q版表达']
const ASPECT_RATIOS = [
  { value: '16:9', label: '16:9 横屏' },
  { value: '9:16', label: '9:16 竖屏' },
  { value: '21:9', label: '21:9 电影宽银幕' },
]
const PROMPT_LANGS = [
  { value: 'zh-CN', label: '中文提示词' },
  { value: 'en', label: '英文提示词' },
]
const DEFAULT_VIDEO_MODELS = [
  { value: '2.5', name: 'Seedance 2.5', label: 'Seedance 2.5（单段≤30s·自配音）', maxSec: 30 },
  { value: '2.0', name: 'Seedance 2.0', label: 'Seedance 2.0（单段≤15s·分段门）', maxSec: 15 },
  { value: 'muse', name: 'Muse 视频', label: 'Muse 视频（单段≤10s·首帧生视频）', maxSec: 10 },
]
const videoModels = ref(DEFAULT_VIDEO_MODELS)
function videoModelName(value) {
  const found = videoModels.value.find(m => m.value === value)
  return found?.name || (value ? `Seedance ${value}` : 'Seedance 2.5')
}
const SEGMENT_TRANSITIONS = ['换机位硬切', '末帧定格', '空镜过渡', '技巧型转场']
const CHAR_LAYOUTS = ['16:9四格纯图板', '3:2八格拼版']
const SCENE_SCHEMES = ['二合一方案C++', '双图方案C+']
const VISUAL_BASES = ['3D CG动画', '2D手绘动画', '真人实拍质感', '水墨二维']
const COMBAT_TIERS = [
  { value: 'auto', label: '按剧情判定' },
  { value: 'none', label: '无打戏' },
  { value: 'R1', label: 'R1 写实克制' },
  { value: 'R2', label: 'R2 商业高燃' },
  { value: 'R3', label: 'R3 玄幻大招' },
]

// ---------- 预设与项目列表 ----------
const directorCards = ref([])
const projects = ref([])
const projQuery = ref('')
const loadingList = ref(true)
const currentId = ref('')
const previewBusyIds = ref([])
const batchPreview = reactive({
  running: false,
  cancelled: false,
  total: 0,
  done: 0,
  failed: 0,
  currentName: '',
})

// 三层视图：'list'（项目列表）| 'project'（项目主页：分集列表/全剧规划/项目设置）| 'episode'（单集四步工作台）
const viewStage = ref('list')
const projectTab = ref('episodes') // 'episodes' | 'plan' | 'style'
const activePlanEntry = computed(() => (
  project.value?.series_plan?.episodes?.find(e => e.ep_no === activeEpisode.value?.ep_no) || null
))
const episodeTab = ref('script') // 'script' | 'assets' | 'storyboards' | 'feed'
const assetFilter = ref('all') // 'all' | 'character' | 'scene' | 'prop' | 'wiring'
const EPISODE_STEPS = [
  { key: 'script', label: '剧本', hint: '剧本写好后，整理这一集出场的角色和场景' },
  { key: 'assets', label: '角色与场景', hint: '角色和场景有了参考图，分镜首帧会更稳定' },
  { key: 'storyboards', label: '分镜首帧', hint: '分镜和首帧齐了，就可以封装投喂稿' },
  { key: 'feed', label: '投喂与交付', hint: '' },
]

const project = ref(null)
const episodes = ref([])
const activeEpisodeId = ref('')
const assets = ref([])
const shots = ref([])

const activeEpisode = computed(() => episodes.value.find(e => e.id === activeEpisodeId.value) || null)
// 本集出场的资产（角色与场景步骤默认只看这些，步骤上的数字也按本集算）
const activeEpisodeAssetIds = computed(() => episodeAssetIds({ assets: assets.value, episode: activeEpisode.value, shots: shots.value }))
const activeEpisodeCode = computed(() => (activeEpisode.value ? `EP${String(activeEpisode.value.ep_no).padStart(3, '0')}` : '本集'))
const activeStepDone = computed(() => {
  const ep = activeEpisode.value
  return {
    script: Boolean(ep?.script_md?.trim()),
    assets: assets.value.length > 0,
    storyboards: shots.value.length > 0,
    feed: Boolean(ep?.feed_md?.trim()),
  }
})
const nextStep = computed(() => {
  const idx = EPISODE_STEPS.findIndex(s => s.key === episodeTab.value)
  const next = EPISODE_STEPS[idx + 1]
  return next ? { key: next.key, label: next.label, hint: EPISODE_STEPS[idx].hint } : null
})

/** 左栏分集进度：四步完成情况 + 一句“下一件要做的事”。当前集用本地数据，其余用服务器统计。 */
function episodeProgress(ep) {
  const isActive = ep.id === activeEpisodeId.value
  const shotCount = isActive ? shots.value.length : Number(ep.shot_count) || 0
  const frameCount = isActive ? shots.value.filter(s => s.image_url).length : Number(ep.frame_count) || 0
  const hasScript = Boolean(ep.script_md?.trim())
  const hasAssets = assets.value.length > 0
  const hasFeed = Boolean(ep.feed_md?.trim())
  const steps = [hasScript, hasAssets, shotCount > 0, hasFeed]
  let label = '已完成'
  if (!hasScript) label = '待写剧本'
  else if (!hasAssets) label = '待整理角色'
  else if (!shotCount) label = '待拆分镜'
  else if (frameCount < shotCount) label = `首帧 ${frameCount}/${shotCount}`
  else if (!hasFeed) label = '待投喂'
  const names = ['剧本', '角色与场景', '分镜', '投喂']
  const summary = `进度：${names.map((n, i) => `${n}${steps[i] ? '已完成' : '未完成'}`).join('，')}`
  return { steps, label, summary, done: steps.every(Boolean) && frameCount >= shotCount }
}
const activeDirectorCard = computed(() => {
  const id = project.value?.locks?.directorCardId
  return directorCards.value.find(c => c.id === id) || directorCards.value[0] || null
})
const filteredProjects = computed(() => {
  const q = projQuery.value.trim().toLowerCase()
  return q ? projects.value.filter(p => p.title.toLowerCase().includes(q)) : projects.value
})
const boardUrl = computed(() => (
  project.value && activeEpisode.value
    ? `/api/drama/projects/${encodeURIComponent(project.value.id)}/episodes/${encodeURIComponent(activeEpisode.value.id)}/board`
    : ''
))

const busy = reactive({
  script: false,
  style: false,
  assets: false,
  storyboards: false,
  feed: false,
  check: false,
  fix: false,
  plan: false,
  planApply: false,
  sheets: false,
  canvas: false,
  batchAssets: false,
  batchShots: false,
  recommend: false,
})
const recommendResult = ref(null)
// 出图状态按「哪张图」分别记，多张图可以同时生成；后端满载时会自动排队重试
const imageBusy = reactive(new Set())
const busyImageKeys = computed(() => [...imageBusy])
function beginImage(key) {
  if (imageBusy.has(key)) return false
  imageBusy.add(key)
  return true
}
// ---------- 自动保存 ----------
// 记住每个分集、镜头、资产、项目设置最后一次保存时的样子；有差异就在停手 1.5 秒后自动保存，
// 切换分集、回到列表、离开页面前也会先保存，避免重新加载时把没保存的改动冲掉。
const episodeTracker = createDirtyTracker(EPISODE_FIELDS)
const shotTracker = createDirtyTracker()
const assetTracker = createDirtyTracker()
const projectTracker = createDirtyTracker(PROJECT_FIELDS)
const saveState = ref('saved') // 'saved' | 'dirty' | 'saving' | 'error'
const AUTOSAVE_DELAY = 1500
let autosaveTimer = null
let savingPromise = null

const assetsError = ref('')
const previewUrl = ref('')
const previewOpen = ref(false)
const checkResult = ref(null)
const boardDialogOpen = ref(false)

// ---------- 新建项目向导 ----------
const createOpen = ref(false)
const createTab = ref('novel')
const novels = ref([])
const localBooks = ref([])
const novelChapters = ref([])
const lastAutoTitle = ref('')
const uploadingTxt = ref(false)
const createForm = reactive({
  title: '',
  source_key: '',
  chapter_ids: [],
  idea_text: '',
  visual_form: '风格化三维',
  aspect_ratio: '16:9',
  prompt_language: 'zh-CN',
  target_seconds: null,
  locks: {
    videoModel: '2.5',
    segmentTransition: '换机位硬切',
    charLayout: '16:9四格纯图板',
    sceneScheme: '二合一方案C++',
    visualBase: '3D CG动画',
    directorCardId: 'guoman-3d-real',
    combatTier: 'auto',
  },
})
const creating = ref(false)

// ---------- 新增分集 / 资产弹窗 ----------
const epDialogOpen = ref(false)
const epChapters = ref([])
const epForm = reactive({ chapter_id: '', title: '', source_text: '', target_seconds: null })
const assetDialogOpen = ref(false)
const assetForm = reactive({ kind: 'character', name: '', appearance: '', outfit_or_layout: '', lock_phrase: '', voice_desc: '', image_prompt: '' })

async function request(url, options) {
  const res = await fetch(url, options)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || '请求失败')
  return data
}
const jsonPost = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const jsonPut = body => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

function requireChatConfig() {
  const cfg = readModelConfig('chat')
  if (!isConfigured(cfg)) {
    ElMessage.warning('请先在「设置 → 模型配置」中配置语言模型')
    openSettings('models', 'chat')
    return null
  }
  return cfg
}

function requireImageConfig() {
  const cfg = readModelConfig('image')
  if (!isConfigured(cfg)) {
    ElMessage.warning('请先在「设置 → 模型配置」中配置图片模型')
    openSettings('models', 'image')
    return null
  }
  return cfg
}

async function copyText(text, label = '内容') {
  const content = String(text || '').trim()
  if (!content) return ElMessage.warning(`没有可复制的${label}`)
  try {
    await navigator.clipboard.writeText(content)
    ElMessage.success(`已复制${label}`)
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

function openPreview(url) {
  if (!url) return
  previewUrl.value = url
  previewOpen.value = true
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}

async function uploadLocalImage(file) {
  if (!/^image\/(png|jpeg|webp)$/i.test(file.type) || file.size > 10 * 1024 * 1024) {
    throw new Error('仅支持 10MB 以内的 PNG、JPG、WebP 图片')
  }
  const dataUrl = await readFileAsDataUrl(file)
  const res = await request('/api/canvases/assets', jsonPost({ dataUrl }))
  return res.url
}

function normalizeUiAssets(list) {
  return (list || []).map((a, idx) => ({
    ...a,
    extra: {
      assetNo: `图${idx + 1}`,
      ageAnchor: '',
      bodyAnchor: '',
      identityTriplet: '',
      antiDrift: '',
      voiceLabel: '',
      wiringControl: '',
      wiringNotControl: '',
      ...(a.extra || {}),
    },
  }))
}

function emptySeriesPlan() {
  return { logline: '', arcs: '', payoff: '', episodes: [] }
}

function normalizeUiProject(p) {
  return {
    ...p,
    locks: { ...createForm.locks, ...(p?.locks || {}) },
    series_plan: { ...emptySeriesPlan(), ...(p?.series_plan || {}) },
  }
}

function hydrateUiState(data) {
  project.value = normalizeUiProject(data.project)
  episodes.value = (data.episodes || []).map(ep => ({
    ...ep,
    target_seconds: Number(ep.target_seconds) > 0 ? Number(ep.target_seconds) : null,
    world_anchor: { era: '', must_elements: '', forbidden_elements: '', causality: '', ...(ep.world_anchor || {}) },
    sheets: Array.isArray(ep.sheets) ? ep.sheets : [],
  }))
  activeEpisodeId.value = data.activeEpisodeId || episodes.value[0]?.id || ''
  assets.value = normalizeUiAssets(data.assets)
  shots.value = data.shots || []
  checkResult.value = null
  assetsError.value = ''
  resetTrackers()
}

function resetTrackers() {
  clearTimeout(autosaveTimer)
  episodeTracker.reset(episodes.value)
  shotTracker.reset(shots.value)
  assetTracker.reset(assets.value)
  projectTracker.reset(project.value ? [project.value] : [])
  saveState.value = 'saved'
}

function pendingChanges() {
  if (!project.value) return null
  return {
    episode: activeEpisode.value && episodeTracker.isDirty(activeEpisode.value) ? activeEpisode.value : null,
    shots: shotTracker.changed(shots.value),
    assets: assetTracker.changed(assets.value),
    project: projectTracker.isDirty(project.value),
  }
}

function hasPending(p = pendingChanges()) {
  return Boolean(p && (p.episode || p.shots.length || p.assets.length || p.project))
}

function refreshSaveState() {
  if (savingPromise) return
  saveState.value = hasPending() ? 'dirty' : 'saved'
}

function scheduleAutosave() {
  clearTimeout(autosaveTimer)
  if (!hasPending()) {
    if (saveState.value === 'dirty') saveState.value = 'saved'
    return
  }
  if (!savingPromise) saveState.value = 'dirty'
  autosaveTimer = setTimeout(() => { flushSaves() }, AUTOSAVE_DELAY)
}

/** 把所有没保存的改动存到服务器；全部成功返回 true。 */
async function flushSaves() {
  clearTimeout(autosaveTimer)
  if (savingPromise) await savingPromise
  const pending = pendingChanges()
  if (!hasPending(pending)) {
    if (saveState.value !== 'error') saveState.value = 'saved'
    return saveState.value !== 'error'
  }
  saveState.value = 'saving'
  savingPromise = Promise.all([
    pending.episode ? saveEpisode(true) : true,
    ...pending.shots.map(shot => saveShot(shot, true)),
    ...pending.assets.map(asset => saveAsset(asset, true)),
    pending.project ? saveStyle(true) : true,
  ]).then(results => results.every(Boolean))
  const ok = await savingPromise
  savingPromise = null
  if (!ok) {
    saveState.value = 'error'
    return false
  }
  // 保存途中又有输入，就再排一次
  if (hasPending()) scheduleAutosave()
  else saveState.value = 'saved'
  return true
}

/** 离开当前内容前先保存；保存失败时让用户决定是否放弃这些改动。 */
async function saveBeforeLeaving() {
  if (!project.value) return true
  if (await flushSaves()) return true
  // 主按钮是“留在这里”；只有明确点“放弃改动并离开”才离开，关闭或按 Esc 都算留下
  try {
    await ElMessageBox.confirm(
      '有改动没能保存，可能是网络或服务出了问题。现在离开，这些改动会丢失。',
      '改动还没保存',
      { type: 'warning', confirmButtonText: '留在这里', cancelButtonText: '放弃改动并离开', distinguishCancelAndClose: true },
    )
    return false
  } catch (action) {
    return action === 'cancel'
  }
}

function syncRouteQuery() {
  if (!currentId.value) {
    if (route.query.project || route.query.stage || route.query.ep || route.query.tab) {
      router.replace({ query: {} }).catch(() => {})
    }
    return
  }
  const query = { project: currentId.value, stage: viewStage.value }
  if (viewStage.value === 'project' && projectTab.value !== 'episodes') query.tab = projectTab.value
  if (viewStage.value === 'episode') {
    if (activeEpisodeId.value) query.ep = activeEpisodeId.value
    if (episodeTab.value !== 'script') query.tab = episodeTab.value
  }
  router.replace({ query }).catch(() => {})
}

async function leaveProject() {
  if (!(await saveBeforeLeaving())) return
  clearTimeout(autosaveTimer)
  currentId.value = ''
  project.value = null
  viewStage.value = 'list'
  syncRouteQuery()
  loadProjects()
}

async function backToProjectHub(tab = 'episodes') {
  if (!(await saveBeforeLeaving())) return
  await openProject(currentId.value, { epId: activeEpisodeId.value, stage: 'project', tab })
}

function retrySave() {
  flushSaves().then(ok => { if (!ok) ElMessage.error('保存失败，请检查网络或服务后再试') })
}

watch([activeEpisode, shots, assets, project], () => {
  if (project.value) scheduleAutosave()
}, { deep: true })

function onBeforeUnload() {
  if (hasPending()) flushSaves()
}

onBeforeRouteLeave(() => saveBeforeLeaving())

// ---------- 加载数据 ----------
async function loadPresets() {
  try {
    const res = await request('/api/drama/presets')
    directorCards.value = res.directorCards || []
    if (Array.isArray(res.videoModels) && res.videoModels.length) videoModels.value = res.videoModels
    if (res.defaultLocks) Object.assign(createForm.locks, res.defaultLocks)
  } catch {}
}

async function loadProjects() {
  loadingList.value = true
  try {
    projects.value = await request('/api/drama/projects')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    loadingList.value = false
  }
}

async function openProject(id, { epId = '', stage = 'project', tab = '' } = {}) {
  try {
    const query = epId ? `?episodeId=${encodeURIComponent(epId)}` : ''
    const data = await request(`/api/drama/projects/${encodeURIComponent(id)}${query}`)
    currentId.value = id
    hydrateUiState(data)
    viewStage.value = stage === 'episode' ? 'episode' : 'project'
    if (viewStage.value === 'project') {
      projectTab.value = ['episodes', 'plan', 'style'].includes(tab) ? tab : 'episodes'
    } else if (['script', 'assets', 'storyboards', 'feed'].includes(tab)) {
      episodeTab.value = tab
    } else if (!epId) {
      episodeTab.value = 'script'
    }
    syncRouteQuery()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function enterEpisode(epId, tab = '') {
  if (!currentId.value || !epId) return
  if (!(await saveBeforeLeaving())) return
  const resolvedTab = tab || (viewStage.value === 'episode' ? episodeTab.value : 'script')
  await openProject(currentId.value, { epId, stage: 'episode', tab: resolvedTab })
  if (!tab && activeEpisode.value && !activeEpisode.value.script_md?.trim()) {
    episodeTab.value = 'script'
    syncRouteQuery()
  }
}

watch([viewStage, projectTab, episodeTab], () => {
  if (currentId.value && project.value) syncRouteQuery()
})

// ---------- 新建项目向导 ----------
function applyAutoTitle(bookTitle) {
  if (!bookTitle) return
  if (!createForm.title.trim() || createForm.title === lastAutoTitle.value) {
    lastAutoTitle.value = `${bookTitle} · 漫剧`
    createForm.title = lastAutoTitle.value
  }
}

async function openCreateModal(preselectLocalId = '') {
  createOpen.value = true
  createTab.value = 'novel'
  createForm.title = ''
  lastAutoTitle.value = ''
  createForm.idea_text = ''
  createForm.source_key = ''
  createForm.chapter_ids = []
  createForm.target_seconds = null
  novelChapters.value = []

  const [srvRes, locRes] = await Promise.allSettled([request('/api/novels'), listBooks()])
  novels.value = srvRes.status === 'fulfilled' && Array.isArray(srvRes.value) ? srvRes.value : []
  localBooks.value = locRes.status === 'fulfilled' && Array.isArray(locRes.value) ? locRes.value : []

  if (preselectLocalId && localBooks.value.some(b => b.id === preselectLocalId)) {
    createForm.source_key = `local:${preselectLocalId}`
    await onPickSource(createForm.source_key)
    return
  }
  const latestLocal = localBooks.value[0]
  const latestServer = novels.value[0]
  if (latestLocal && (!latestServer || (latestLocal.created || 0) >= (latestServer.updated_at || 0))) {
    createForm.source_key = `local:${latestLocal.id}`
    await onPickSource(createForm.source_key)
  } else if (latestServer) {
    createForm.source_key = `novel:${latestServer.id}`
    await onPickSource(createForm.source_key)
  } else if (latestLocal) {
    createForm.source_key = `local:${latestLocal.id}`
    await onPickSource(createForm.source_key)
  } else {
    createTab.value = 'idea'
  }
}

async function onPickSource(sourceKey) {
  if (!sourceKey) { novelChapters.value = []; createForm.chapter_ids = []; return }
  const [kind, id] = String(sourceKey).split(':')
  try {
    if (kind === 'local') {
      const book = await bookshelfStorage('readonly', s => s.get(id))
      if (!book?.text) throw new Error('本地小说正文不存在')
      novelChapters.value = splitTxtChapters(book.text, book.title)
      applyAutoTitle(book.title)
    } else {
      const detail = await request(`/api/novels/${encodeURIComponent(id)}`)
      novelChapters.value = (detail.chapters || []).map(ch => ({ ...ch, word_count: ch.word_count || 0 }))
      applyAutoTitle(detail.novel?.title)
    }
    createForm.chapter_ids = novelChapters.value.length ? [novelChapters.value[0].id] : []
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function uploadTxtToDrama(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  if (!/\.(txt|md)$/i.test(file.name) || !file.size || file.size > 20 * 1024 ** 2) {
    return ElMessage.warning('仅支持 20MB 以内的非空 TXT / MD 小说文件')
  }
  uploadingTxt.value = true
  try {
    const text = await decodeNovelFile(file)
    if (!text) return ElMessage.warning('文件内容为空')
    const id = crypto.randomUUID()
    const title = file.name.replace(/\.(txt|md)$/i, '')
    await bookshelfStorage('readwrite', s => s.put({ id, title, text, created: Date.now(), length: text.length }))
    localBooks.value = await listBooks()
    createTab.value = 'novel'
    createForm.source_key = `local:${id}`
    await onPickSource(createForm.source_key)
    ElMessage.success(`已导入「${title}」（共识别 ${novelChapters.value.length} 章）`)
  } catch (e) {
    ElMessage.error(e.message || '导入失败')
  } finally {
    uploadingTxt.value = false
  }
}

async function submitCreateProject() {
  if (createTab.value === 'novel' && !createForm.source_key) {
    return ElMessage.warning('请选择要改编的小说，或点击上传 TXT，或切换到「灵感写剧本」')
  }
  if (createTab.value === 'idea' && !createForm.title.trim()) {
    return ElMessage.warning('请填写剧本名称')
  }
  creating.value = true
  try {
    let sourcePayload
    if (createTab.value === 'novel') {
      const [kind, id] = String(createForm.source_key).split(':')
      if (kind === 'local') {
        const pickedSet = new Set(createForm.chapter_ids)
        const chosen = pickedSet.size ? novelChapters.value.filter(c => pickedSet.has(c.id)) : novelChapters.value.slice(0, 1)
        sourcePayload = {
          local_book_id: id,
          source_chapters: chosen.map(c => ({ id: c.id, title: c.title, source_text: c.content })),
        }
      } else {
        sourcePayload = { source_novel_id: id, chapter_ids: createForm.chapter_ids }
      }
    } else {
      sourcePayload = { idea_text: createForm.idea_text.trim(), source_text: createForm.idea_text.trim() }
    }

    const created = await request('/api/drama/projects', jsonPost({
      source_type: createTab.value,
      title: createForm.title.trim(),
      visual_form: createForm.visual_form,
      aspect_ratio: createForm.aspect_ratio,
      prompt_language: createForm.prompt_language,
      target_seconds: createForm.target_seconds,
      locks: { ...createForm.locks },
      ...sourcePayload,
    }))
    createOpen.value = false
    await loadProjects()
    currentId.value = created.project.id
    hydrateUiState(created)
    viewStage.value = 'episode'
    episodeTab.value = 'script'
    syncRouteQuery()
    ElMessage.success('已创建剧本项目')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    creating.value = false
  }
}

async function removeProject(item) {
  try {
    await ElMessageBox.confirm(`确定删除剧本项目《${item.title}》吗？`, '删除剧本', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
    await request(`/api/drama/projects/${encodeURIComponent(item.id)}`, { method: 'DELETE' })
    projects.value = projects.value.filter(p => p.id !== item.id)
    if (currentId.value === item.id) currentId.value = ''
    ElMessage.success('已删除')
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message)
  }
}

// ---------- 分集与剧本 ----------
async function saveEpisode(quiet = false) {
  const ep = activeEpisode.value
  if (!ep || !project.value) return false
  const sent = episodeTracker.snapshot(ep)
  try {
    const updated = await request(
      `/api/drama/projects/${project.value.id}/episodes/${ep.id}`,
      jsonPut({
        title: ep.title,
        source_text: ep.source_text,
        script_md: ep.script_md,
        summary: ep.summary,
        target_seconds: ep.target_seconds,
        world_anchor: ep.world_anchor,
        feed_md: ep.feed_md,
        previs_md: ep.previs_md,
        continuity_md: ep.continuity_md,
        sheets: ep.sheets,
      }),
    )
    episodeTracker.mark(ep, sent)
    // 请求途中用户又改了内容，就保留本地输入，不用服务器返回值覆盖
    if (episodeTracker.snapshot(ep) === sent) {
      Object.assign(ep, {
        ...updated,
        world_anchor: { era: '', must_elements: '', forbidden_elements: '', causality: '', ...(updated.world_anchor || {}) },
      })
      episodeTracker.mark(ep)
    }
    if (!quiet) {
      ElMessage.success('已保存本集内容')
      refreshSaveState()
    }
    return true
  } catch (e) {
    if (!quiet) ElMessage.error(e.message)
    return false
  }
}

async function generateScript(instruction = '') {
  const config = requireChatConfig()
  if (!config || !activeEpisode.value) return
  busy.script = true
  try {
    const updated = await request(
      `/api/drama/projects/${project.value.id}/episodes/${activeEpisode.value.id}/ai/script`,
      jsonPost({ config, source_text: activeEpisode.value.source_text, instruction: String(instruction || '').trim() }),
    )
    Object.assign(activeEpisode.value, {
      ...updated,
      world_anchor: { era: '', must_elements: '', forbidden_elements: '', causality: '', ...(updated.world_anchor || {}) },
    })
    ElMessage.success('剧本与世界锚已生成')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.script = false
  }
}

async function loadSourceNovelChapters() {
  const novelId = project.value?.source_novel_id
  if (!novelId) { epChapters.value = []; return }
  try {
    const localBook = await bookshelfStorage('readonly', s => s.get(novelId))
    if (localBook?.text) {
      epChapters.value = splitTxtChapters(localBook.text, localBook.title)
      return
    }
  } catch {}
  try {
    const detail = await request(`/api/novels/${encodeURIComponent(novelId)}`)
    epChapters.value = (detail.chapters || []).map(ch => ({ ...ch, _serverNovelId: novelId }))
  } catch {
    epChapters.value = []
  }
}

async function onPickEpChapter(chId, targetEpisode = null) {
  const ch = epChapters.value.find(c => c.id === chId)
  if (!ch) return
  let text = ch.content || ''
  if (!text && ch._serverNovelId) {
    try {
      const fullCh = await request(`/api/novels/${encodeURIComponent(ch._serverNovelId)}/chapters/${encodeURIComponent(ch.id)}`)
      text = fullCh.content || fullCh.outline || fullCh.summary || ''
    } catch {}
  }
  if (targetEpisode) {
    targetEpisode.title = ch.title || targetEpisode.title
    targetEpisode.source_text = text
    return
  }
  epForm.chapter_id = ch.id
  epForm.title = ch.title || `第 ${episodes.value.length + 1} 集`
  epForm.source_text = text
}

async function autoFillActiveEpisode() {
  if (!activeEpisode.value) return
  await loadSourceNovelChapters()
  const ch = epChapters.value[Math.max(0, (activeEpisode.value.ep_no || 1) - 1)]
  if (ch) await onPickEpChapter(ch.id, activeEpisode.value)
}

async function openAddEpisodeModal() {
  epDialogOpen.value = true
  epForm.chapter_id = ''
  epForm.title = `第 ${episodes.value.length + 1} 集`
  epForm.source_text = ''
  epForm.target_seconds = null
  await loadSourceNovelChapters()
  if (epChapters.value.length) {
    const usedIds = new Set(episodes.value.map(e => e.source_chapter_id).filter(Boolean))
    const usedTitles = new Set(episodes.value.map(e => e.title))
    const nextCh = epChapters.value.find(c => !usedIds.has(c.id) && !usedTitles.has(c.title))
      || epChapters.value[Math.min(episodes.value.length, epChapters.value.length - 1)]
    if (nextCh) await onPickEpChapter(nextCh.id)
  }
}

async function addEpisode() {
  if (!(await saveBeforeLeaving())) return
  try {
    const ep = await request(`/api/drama/projects/${project.value.id}/episodes`, jsonPost({
      source_chapter_id: epForm.chapter_id,
      title: epForm.title.trim(),
      source_text: epForm.source_text.trim(),
      target_seconds: epForm.target_seconds,
    }))
    epDialogOpen.value = false
    epForm.chapter_id = ''
    epForm.title = ''
    epForm.source_text = ''
    await openProject(project.value.id, { epId: ep.id, stage: 'episode', tab: 'script' })
    ElMessage.success(`已新增 EP${String(ep.ep_no).padStart(3, '0')} ${ep.title}`)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function removeEpisode(ep = activeEpisode.value) {
  if (!ep || episodes.value.length <= 1) return
  try {
    await ElMessageBox.confirm(`确定删除分集「EP${String(ep.ep_no).padStart(3, '0')} ${ep.title}」及其分镜吗？`, '删除分集', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
    // 先保存资产、项目设置等其他改动，再删除；被删的这集不再自动保存
    episodeTracker.forget(ep.id)
    if (ep.id === activeEpisodeId.value) {
      for (const shot of shots.value) shotTracker.forget(shot.id)
    }
    if (!(await saveBeforeLeaving())) return
    await request(`/api/drama/projects/${project.value.id}/episodes/${ep.id}`, { method: 'DELETE' })
    const remaining = episodes.value.filter(e => e.id !== ep.id)
    const nextEpId = ep.id === activeEpisodeId.value ? (remaining[0]?.id || '') : activeEpisodeId.value
    await openProject(project.value.id, { epId: nextEpId, stage: viewStage.value, tab: viewStage.value === 'project' ? projectTab.value : 'script' })
    ElMessage.success('已删除该分集')
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message)
  }
}

// ---------- 导演锁与画风 ----------
function buildLocalLookdevPrompt() {
  const p = project.value
  if (!p) return ''
  const sb = p.style_bible || {}
  const card = activeDirectorCard.value
  const parts = [p.locks?.visualBase, card?.phrase, sb.era, sb.artDirection, sb.lighting, sb.palette].filter(Boolean)
  if (p.prompt_language === 'en') {
    return `${p.aspect_ratio || '16:9'} widescreen Lookdev frame, empty core scene (no characters, no text, no watermark). Style: ${parts.join('; ')}.`
  }
  return `${p.aspect_ratio || '16:9'}横屏，全剧风格定调测试空镜（无人物、无文字、无水印）。画风定调：${parts.join('；')}。`
}

function onSelectDirectorCard(cardId, targetLocks, applyStyle = false) {
  const card = directorCards.value.find(c => c.id === cardId)
  if (!card) return
  if (targetLocks) {
    targetLocks.directorCardId = card.id
    targetLocks.visualBase = card.base
  }
  if (applyStyle && project.value?.style_bible) {
    project.value.style_bible.era = project.value.style_bible.era || card.eraHint
    project.value.style_bible.artDirection = card.artDirection
    project.value.style_bible.lighting = card.lighting
    project.value.style_bible.palette = card.palette
    project.value.style_bible.cameraRules = card.cameraRules
    project.value.style_bible.fixedRules = card.fixedRules
    project.value.style_bible.lookdevPrompt = buildLocalLookdevPrompt()
    ElMessage.success(`已套用导演卡「${card.name}」细则与定调提示词`)
  }
}

async function saveStyle(quiet = false) {
  const p = project.value
  if (!p) return false
  const sent = projectTracker.snapshot(p)
  try {
    const updated = await request(`/api/drama/projects/${p.id}`, jsonPut({
      title: p.title,
      visual_form: p.visual_form,
      aspect_ratio: p.aspect_ratio,
      prompt_language: p.prompt_language,
      style_bible: p.style_bible,
      locks: p.locks,
      series_plan: p.series_plan,
    }))
    projectTracker.mark(p, sent)
    if (project.value === p && projectTracker.snapshot(p) === sent) {
      project.value = normalizeUiProject(updated)
      projectTracker.mark(project.value)
    }
    if (quiet !== true) {
      ElMessage.success('已保存前置锁与整体风格定调')
      refreshSaveState()
    }
    return true
  } catch (e) {
    if (quiet !== true) ElMessage.error(e.message)
    return false
  }
}

async function generateSeriesPlan({ total, instruction } = {}) {
  const config = requireChatConfig()
  if (!config || !project.value) return
  if (project.value.series_plan?.episodes?.length) {
    try {
      await ElMessageBox.confirm('重新规划会替换当前的全剧规划（已写好的分集内容不受影响），继续吗？', '重新规划全剧', {
        confirmButtonText: '重新规划',
        cancelButtonText: '取消',
        type: 'warning',
      })
    } catch {
      return
    }
  }
  busy.plan = true
  try {
    await flushSaves()
    const updated = await request(`/api/drama/projects/${project.value.id}/ai/series-plan`, jsonPost({
      config,
      total_episodes: total,
      instruction: String(instruction || '').trim(),
    }))
    project.value = normalizeUiProject(updated)
    projectTracker.mark(project.value)
    refreshSaveState()
    ElMessage.success(`已规划 ${project.value.series_plan.episodes.length} 集`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.plan = false
  }
}

async function applySeriesPlan() {
  if (!project.value) return
  busy.planApply = true
  try {
    if (!(await flushSaves())) throw new Error('有改动没保存成功，先重试保存')
    const res = await request(`/api/drama/projects/${project.value.id}/series-plan/apply`, jsonPost({}))
    await openProject(currentId.value, { epId: activeEpisodeId.value, stage: 'project', tab: 'plan' })
    ElMessage.success(res.created || res.updated ? `新建 ${res.created} 集，更新 ${res.updated} 集` : '分集已和规划一致')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.planApply = false
  }
}

async function generateStyle(instruction = '') {
  const config = requireChatConfig()
  if (!config || !project.value) return
  busy.style = true
  try {
    const updated = await request(`/api/drama/projects/${project.value.id}/ai/style`, jsonPost({
      config,
      visual_form: project.value.visual_form,
      aspect_ratio: project.value.aspect_ratio,
      prompt_language: project.value.prompt_language,
      locks: project.value.locks,
      instruction: String(instruction || '').trim(),
    }))
    project.value = normalizeUiProject(updated)
    ElMessage.success('整体风格定调已生成')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.style = false
  }
}

async function generateLookdevImage() {
  const config = requireImageConfig()
  if (!config || !project.value) return
  if (!String(project.value.style_bible.lookdevPrompt || '').trim()) {
    project.value.style_bible.lookdevPrompt = buildLocalLookdevPrompt()
  }
  if (!beginImage('lookdev')) return
  try {
    const url = await generateDramaImage({
      config,
      prompt: project.value.style_bible.lookdevPrompt,
      aspectRatio: project.value.aspect_ratio,
    })
    project.value.style_bible.lookdevImageUrl = url
    await saveStyle()
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    imageBusy.delete('lookdev')
  }
}

async function handleUploadLookdev(file) {
  try {
    const url = await uploadLocalImage(file)
    project.value.style_bible.lookdevImageUrl = url
    await saveStyle()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function recommendStyles({ query, visual_base } = {}) {
  busy.recommend = true
  try {
    recommendResult.value = await request('/api/drama/styles/recommend', jsonPost({
      query: String(query || '').trim(),
      visual_base: visual_base || '',
      top: 6,
    }))
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.recommend = false
  }
}

async function saveCustomStyleCard(form) {
  try {
    const saved = await request('/api/drama/styles', jsonPost(form))
    directorCards.value = [saved, ...directorCards.value.filter(c => c.id !== saved.id)]
    if (project.value?.locks) {
      onSelectDirectorCard(saved.id, project.value.locks, true)
    }
    ElMessage.success(`已保存自定义风格卡「${saved.name}」`)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function deleteCustomStyleCard(card) {
  try {
    await ElMessageBox.confirm(`确定删除自定义风格卡「${card.name}」吗？`, '删除风格卡', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning',
    })
    await request(`/api/drama/styles/${encodeURIComponent(card.id)}`, { method: 'DELETE' })
    directorCards.value = directorCards.value.filter(c => c.id !== card.id)
    if (project.value?.locks?.directorCardId === card.id && directorCards.value[0]) {
      project.value.locks.directorCardId = directorCards.value[0].id
    }
    ElMessage.success('已删除自定义风格卡')
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message)
  }
}

function setPreviewBusy(cardId, on) {
  const next = new Set(previewBusyIds.value)
  if (on) next.add(cardId)
  else next.delete(cardId)
  previewBusyIds.value = [...next]
}

function applyCardPreview(cardId, saved) {
  directorCards.value = directorCards.value.map(c => (
    c.id === cardId
      ? {
          ...c,
          previewImageUrl: saved.previewImageUrl ?? c.previewImageUrl,
          previewPrompt: saved.previewPrompt || c.previewPrompt,
          defaultPreviewPrompt: saved.defaultPreviewPrompt || c.defaultPreviewPrompt,
        }
      : c
  ))
}

async function generateStylePreview({ card, prompt } = {}, { config: preConfig = null, silent = false } = {}) {
  const target = card?.id ? card : null
  if (!target) return false
  const config = preConfig || requireImageConfig()
  if (!config) return false
  if (previewBusyIds.value.includes(target.id)) return false

  const usedPrompt = String(prompt || target.previewPrompt || target.defaultPreviewPrompt || '').trim()
  if (!usedPrompt) {
    if (!silent) ElMessage.warning(`「${target.name}」缺少样张提示词`)
    return false
  }
  setPreviewBusy(target.id, true)
  try {
    const imageUrl = await generateDramaImage({
      config,
      prompt: usedPrompt,
      aspectRatio: '16:9',
    })
    const saved = await request(`/api/drama/styles/${encodeURIComponent(target.id)}/preview`, jsonPut({
      image_url: imageUrl,
      prompt: usedPrompt,
    }))
    applyCardPreview(target.id, saved)
    if (!silent) ElMessage.success(`已生成「${target.name}」风格样张`)
    return true
  } catch (e) {
    if (!silent) ElMessage.error(`「${target.name}」生图失败：${e.message}`)
    return false
  } finally {
    setPreviewBusy(target.id, false)
  }
}

async function uploadStylePreview({ card, file } = {}) {
  if (!card?.id || !file) return
  try {
    const imageUrl = await uploadLocalImage(file)
    const saved = await request(`/api/drama/styles/${encodeURIComponent(card.id)}/preview`, jsonPut({
      image_url: imageUrl,
      prompt: card.previewPrompt || card.defaultPreviewPrompt || '',
    }))
    applyCardPreview(card.id, saved)
    ElMessage.success(`已更新「${card.name}」风格样张`)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function startBatchStylePreviews(list = null) {
  if (batchPreview.running) return
  const pool = Array.isArray(list) && list.length ? list : directorCards.value
  const queue = pool.filter(c => !c.previewImageUrl)
  if (!queue.length) {
    ElMessage.info('所有风格卡都已经生成样张了')
    return
  }
  const config = requireImageConfig()
  if (!config) return

  batchPreview.running = true
  batchPreview.cancelled = false
  batchPreview.total = queue.length
  batchPreview.done = 0
  batchPreview.failed = 0
  batchPreview.currentName = ''

  let cursor = 0
  const workers = Array.from({ length: Math.min(2, queue.length) }, async () => {
    while (cursor < queue.length && !batchPreview.cancelled) {
      const card = queue[cursor++]
      if (!card) break
      batchPreview.currentName = card.name
      const ok = await generateStylePreview({ card }, { config, silent: true })
      if (!ok) batchPreview.failed += 1
      batchPreview.done += 1
    }
  })

  try {
    await Promise.all(workers)
  } finally {
    const okCount = batchPreview.done - batchPreview.failed
    const wasCancelled = batchPreview.cancelled
    batchPreview.running = false
    batchPreview.cancelled = false
    batchPreview.currentName = ''
    if (wasCancelled) ElMessage.info(`已停止批量生图，本次已完成 ${okCount} 张`)
    else if (batchPreview.failed) ElMessage.warning(`批量生样张结束：成功 ${okCount} 张，失败 ${batchPreview.failed} 张`)
    else ElMessage.success(`全部 ${okCount} 张风格样张生成完成`)
  }
}

function stopBatchStylePreviews() {
  if (batchPreview.running) batchPreview.cancelled = true
}

// ---------- 资产管理 ----------
async function generateAssets(rebuild = false) {
  const config = requireChatConfig()
  if (!config || !activeEpisode.value) return
  if (rebuild && assets.value.length) {
    try {
      await ElMessageBox.confirm(
        `「全量重拆」会清空全剧现有的 ${assets.value.length} 个资产，并仅按当前分集剧本重新提取，其他分集的角色/场景/道具会丢失且分镜图号绑定可能断开。如果只是切换了场景方案，请改用「按当前方案原地重写场景提示词」。确认继续全量重拆吗？`,
        '确认全量重拆',
        { type: 'warning', confirmButtonText: '仍要全量重拆', cancelButtonText: '取消' },
      )
    } catch { return }
  }
  busy.assets = true
  assetsError.value = ''
  try {
    const res = await request(
      `/api/drama/projects/${project.value.id}/episodes/${activeEpisode.value.id}/ai/assets`,
      jsonPost({ config, script_md: activeEpisode.value.script_md, rebuild }),
    )
    assets.value = normalizeUiAssets(res.assets)
    assetTracker.reset(assets.value)
    if (res.incremental) {
      ElMessage.success(res.added
        ? `已保留原有资产，并增量补充 ${res.added} 个新资产`
        : `本集角色与场景均已在全剧资产中覆盖，已沿用现有 ${res.assets.length} 个资产`)
    } else {
      ElMessage.success(`已按「${project.value.locks?.charLayout} / ${project.value.locks?.sceneScheme}」拆解 ${res.assets.length} 个资产`)
    }
  } catch (e) {
    assetsError.value = e.message || '资产拆解失败'
    ElMessage.error(assetsError.value)
  } finally {
    busy.assets = false
  }
}

async function rewriteSceneSchemePrompts() {
  const config = requireChatConfig()
  if (!config || !project.value) return
  busy.assets = true
  assetsError.value = ''
  try {
    const res = await request(
      `/api/drama/projects/${project.value.id}/assets/rewrite-scheme`,
      jsonPost({ config }),
    )
    assets.value = normalizeUiAssets(res.assets)
    assetTracker.reset(assets.value)
    ElMessage.success(`已按「${res.sceneScheme}」原地重写 ${res.rewritten} 个场景提示词，原有图号与角色/道具均已保留`)
  } catch (e) {
    assetsError.value = e.message || '重写场景提示词失败'
    ElMessage.error(assetsError.value)
  } finally {
    busy.assets = false
  }
}

async function saveAsset(asset, quiet = false) {
  const sent = assetTracker.snapshot(asset)
  try {
    const updated = await request(`/api/drama/projects/${project.value.id}/assets/${asset.id}`, jsonPut(asset))
    assetTracker.mark(asset, sent)
    if (assetTracker.snapshot(asset) === sent) {
      // 保留界面里的图号顺序（extra.assetNo），其余以服务器为准
      Object.assign(asset, { ...normalizeUiAssets([updated])[0], extra: { ...asset.extra, ...(updated.extra || {}) } })
      assetTracker.mark(asset)
    }
    if (quiet !== true) {
      ElMessage.success(`已保存「${asset.name}」`)
      refreshSaveState()
    }
    return true
  } catch (e) {
    if (quiet !== true) ElMessage.error(e.message)
    return false
  }
}

async function addAsset() {
  if (!assetForm.name.trim()) return ElMessage.warning('请填写资产名称')
  try {
    const created = await request(`/api/drama/projects/${project.value.id}/assets`, jsonPost({ ...assetForm, episode_id: activeEpisode.value?.id || '' }))
    assets.value.push(...normalizeUiAssets([created]))
    assetDialogOpen.value = false
    Object.assign(assetForm, { kind: 'character', name: '', appearance: '', outfit_or_layout: '', lock_phrase: '', voice_desc: '', image_prompt: '' })
    ElMessage.success('已添加资产')
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function deleteAsset(asset) {
  try {
    await request(`/api/drama/projects/${project.value.id}/assets/${asset.id}`, { method: 'DELETE' })
    assets.value = assets.value.filter(a => a.id !== asset.id)
    ElMessage.success('已删除资产')
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function generateAssetImage(asset, configOverride) {
  const config = configOverride || requireImageConfig()
  if (!config) return false
  const key = `asset:${asset.id}`
  if (!beginImage(key)) return false
  try {
    const refs = project.value?.style_bible?.lookdevImageUrl ? [project.value.style_bible.lookdevImageUrl] : []
    const url = await generateDramaImage({
      config,
      prompt: asset.image_prompt,
      aspectRatio: asset.kind === 'character' ? '16:9' : project.value.aspect_ratio,
      referenceUrls: refs,
    })
    asset.image_url = url
    await request(`/api/drama/projects/${project.value.id}/assets/${asset.id}`, jsonPut({ image_url: url, image_prompt: asset.image_prompt }))
    if (!configOverride) ElMessage.success(`已生成「${asset.name}」参考图`)
    return true
  } catch (e) {
    ElMessage.error(`${asset.name} 出图失败：${e.message}`)
    return false
  } finally {
    imageBusy.delete(key)
  }
}

async function saveAndRegenerateAsset(asset) {
  const saved = await saveAsset(asset, true)
  if (!saved) return ElMessage.error('保存资产失败，请稍后重试')
  await generateAssetImage(asset)
}

async function handleUploadAssetImage({ asset, file }) {
  try {
    const url = await uploadLocalImage(file)
    asset.image_url = url
    await request(`/api/drama/projects/${project.value.id}/assets/${asset.id}`, jsonPut({ image_url: url }))
    ElMessage.success(`已为「${asset.name}」挂载本地参考图`)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

function copyWiringMarkdown() {
  const rows = [
    '| 图号 | 资产名称 | 类型 | 只控制什么 | 你该挂哪张 | 不控制什么 |',
    '|---|---|---|---|---|---|',
    ...assets.value.map((a, idx) => `| @${a.extra?.assetNo || `图${idx + 1}`} | ${a.name} | ${a.kind} | ${a.extra?.wiringControl || a.lock_phrase || ''} | ${a.image_url ? '已绑定参考图' : '待生成外部参考图'} | ${a.extra?.wiringNotControl || ''} |`),
  ].join('\n')
  copyText(rows, '素材接线单')
}

// ---------- 分镜 ----------
async function generateStoryboards(instruction = '') {
  const config = requireChatConfig()
  if (!config || !activeEpisode.value) return
  busy.storyboards = true
  try {
    const res = await request(
      `/api/drama/projects/${project.value.id}/episodes/${activeEpisode.value.id}/ai/storyboards`,
      jsonPost({ config, script_md: activeEpisode.value.script_md, instruction: String(instruction || '').trim() }),
    )
    shots.value = res.shots
    shotTracker.reset(shots.value)
    ElMessage.success(`已拆解 ${res.shots.length} 个分镜`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.storyboards = false
  }
}

async function generateStoryboardSheets() {
  const config = requireChatConfig()
  if (!config || !activeEpisode.value) return
  busy.sheets = true
  try {
    if (!(await flushSaves())) throw new Error('有改动没保存成功，先重试保存')
    const ep = activeEpisode.value
    const updated = await request(
      `/api/drama/projects/${project.value.id}/episodes/${ep.id}/ai/storyboard-sheets`,
      jsonPost({ config }),
    )
    if (activeEpisode.value?.id === ep.id) {
      ep.sheets = Array.isArray(updated.sheets) ? updated.sheets : []
      episodeTracker.mark(ep)
      refreshSaveState()
    }
    ElMessage.success(`已生成 ${ep.sheets.length} 张故事板图提示词`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.sheets = false
  }
}

async function generateSheetImage(sheet) {
  const config = requireImageConfig()
  if (!config || !sheet?.prompt?.trim()) return
  const key = `sheet:${sheet.seg_no}`
  if (!beginImage(key)) return
  try {
    const assetById = new Map(assets.value.map(a => [a.id, a]))
    const ids = new Set(shots.value.filter(s => sheet.shot_ids.includes(s.id)).flatMap(s => s.asset_ids || []))
    const refs = [...ids].map(id => assetById.get(id)?.image_url).filter(Boolean).slice(0, 6)
    if (!refs.length && project.value?.style_bible?.lookdevImageUrl) refs.push(project.value.style_bible.lookdevImageUrl)
    sheet.image_url = await generateDramaImage({
      config,
      prompt: sheet.prompt,
      aspectRatio: project.value.aspect_ratio,
      referenceUrls: refs,
    })
    await saveEpisode(true)
    refreshSaveState()
  } catch (e) {
    ElMessage.error(`段${sheet.seg_no} 故事板图生成失败：${e.message}`)
  } finally {
    imageBusy.delete(key)
  }
}

async function saveShot(shot, quiet = false) {
  const sent = shotTracker.snapshot(shot)
  try {
    const updated = await request(
      `/api/drama/projects/${project.value.id}/episodes/${activeEpisode.value.id}/shots/${shot.id}`,
      jsonPut(shot),
    )
    shotTracker.mark(shot, sent)
    if (shotTracker.snapshot(shot) === sent) {
      Object.assign(shot, updated)
      shotTracker.mark(shot)
    }
    if (quiet !== true) {
      ElMessage.success(`已保存 ${shot.shot_code}`)
      refreshSaveState()
    }
    return true
  } catch (e) {
    if (quiet !== true) ElMessage.error(e.message)
    return false
  }
}

async function addShot() {
  try {
    const created = await request(
      `/api/drama/projects/${project.value.id}/episodes/${activeEpisode.value.id}/shots`,
      jsonPost({ title: `新镜头 ${shots.value.length + 1}`, duration_sec: 5 }),
    )
    shots.value.push(created)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function deleteShot(shot) {
  try {
    await request(`/api/drama/projects/${project.value.id}/episodes/${activeEpisode.value.id}/shots/${shot.id}`, { method: 'DELETE' })
    shots.value = shots.value.filter(s => s.id !== shot.id)
    ElMessage.success('已删除分镜')
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function generateShotImage(shot, configOverride) {
  const config = configOverride || requireImageConfig()
  if (!config) return false
  const key = `shot:${shot.id}`
  if (!beginImage(key)) return false
  try {
    const assetById = new Map(assets.value.map(a => [a.id, a]))
    const refs = (shot.asset_ids || []).map(id => assetById.get(id)?.image_url).filter(Boolean)
    if (!refs.length && project.value?.style_bible?.lookdevImageUrl) {
      refs.push(project.value.style_bible.lookdevImageUrl)
    }
    const url = await generateDramaImage({
      config,
      prompt: shot.first_frame_prompt,
      aspectRatio: project.value.aspect_ratio,
      referenceUrls: refs,
    })
    shot.image_url = url
    await request(
      `/api/drama/projects/${project.value.id}/episodes/${activeEpisode.value.id}/shots/${shot.id}`,
      jsonPut({ image_url: url, first_frame_prompt: shot.first_frame_prompt }),
    )
    return true
  } catch (e) {
    ElMessage.error(`${shot.shot_code} 生图失败：${e.message}`)
    return false
  } finally {
    imageBusy.delete(key)
  }
}

async function handleUploadShotImage({ shot, file }) {
  try {
    const url = await uploadLocalImage(file)
    shot.image_url = url
    await request(`/api/drama/projects/${project.value.id}/episodes/${activeEpisode.value.id}/shots/${shot.id}`, jsonPut({ image_url: url }))
    ElMessage.success(`已为 ${shot.shot_code} 绑定首帧图`)
  } catch (e) {
    ElMessage.error(e.message)
  }
}

// 3 路并行生图队列，与后端并发上限保持一致
async function runConcurrentQueue(items, isActive, workerFn, concurrency = 3) {
  let ok = 0
  const queue = [...items]
  const worker = async () => {
    while (queue.length && isActive()) {
      if (await workerFn(queue.shift())) ok++
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker))
  return ok
}

async function batchGenerateMissingAssets(list = assets.value) {
  const config = requireImageConfig()
  if (!config) return
  const pending = list.filter(a => !a.image_url && (a.image_prompt || a.appearance))
  if (!pending.length) return ElMessage.info('当前范围资产均已有参考图')
  busy.batchAssets = true
  try {
    const ok = await runConcurrentQueue(pending, () => busy.batchAssets, a => generateAssetImage(a, config))
    ElMessage.success(`批量出图完成：成功生成 ${ok} / ${pending.length} 张参考图`)
  } finally {
    busy.batchAssets = false
  }
}

function stopBatchAssets() {
  busy.batchAssets = false
}

async function batchGenerateMissingShots() {
  const config = requireImageConfig()
  if (!config) return
  const pending = shots.value.filter(s => !s.image_url && s.first_frame_prompt)
  if (!pending.length) return ElMessage.info('所有分镜均已生成首帧图')
  busy.batchShots = true
  try {
    const ok = await runConcurrentQueue(pending, () => busy.batchShots, s => generateShotImage(s, config))
    ElMessage.success(`批量完成：成功生成 ${ok} / ${pending.length} 张首帧图`)
  } finally {
    busy.batchShots = false
  }
}

// ---------- 七段式投喂、机检与看板 ----------
async function generateFeed() {
  const config = requireChatConfig()
  if (!config || !activeEpisode.value) return
  busy.feed = true
  try {
    const updated = await request(
      `/api/drama/projects/${project.value.id}/episodes/${activeEpisode.value.id}/ai/feed`,
      jsonPost({ config }),
    )
    Object.assign(activeEpisode.value, updated)
    ElMessage.success('已封装七段式投喂稿、P4.5 预演与 P5 台账')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.feed = false
  }
}

async function runLaoliCheck() {
  if (!project.value || !activeEpisode.value) return
  busy.check = true
  try {
    // 机检读的是服务器上的数据，先把没保存的改动落盘
    await flushSaves()
    checkResult.value = await request(
      `/api/drama/projects/${project.value.id}/episodes/${activeEpisode.value.id}/check`,
      jsonPost({}),
    )
    ElMessage[checkResult.value.passed ? 'success' : 'warning'](checkResult.value.passed ? '机检全部通过' : '机检发现待修改项，请查看机检报告')
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.check = false
  }
}

async function autofixFeed() {
  if (!project.value || !activeEpisode.value) return
  busy.fix = true
  try {
    await flushSaves()
    const ep = activeEpisode.value
    const res = await request(
      `/api/drama/projects/${project.value.id}/episodes/${ep.id}/feed/autofix`,
      jsonPost({}),
    )
    if (!res.changed) {
      ElMessage.info('投喂稿的栏位和禁止项位置已经合规，没有需要修正的地方')
      return
    }
    if (activeEpisode.value?.id === ep.id) {
      ep.feed_md = res.episode.feed_md
      episodeTracker.mark(ep)
      refreshSaveState()
    }
    ElMessage.success('已修正投喂稿，正在重新机检')
    await runLaoliCheck()
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.fix = false
  }
}

function downloadBoardHtml() {
  if (!boardUrl.value) return
  window.open(`${boardUrl.value}?download=1`, '_blank')
}

function exportMarkdown() {
  if (!project.value || !activeEpisode.value) return
  window.open(`/api/drama/projects/${encodeURIComponent(project.value.id)}/episodes/${encodeURIComponent(activeEpisode.value.id)}/export?format=md`, '_blank')
}

async function sendToCanvas() {
  if (!project.value || !activeEpisode.value) return
  busy.canvas = true
  try {
    const res = await request(
      `/api/drama/projects/${project.value.id}/episodes/${activeEpisode.value.id}/to-canvas`,
      jsonPost({}),
    )
    ElMessage.success(`已生成无限画布「${res.title}」（${res.nodeCount} 张卡片，${res.edgeCount} 条连线）`)
    router.push({ name: 'canvas-editor', params: { id: res.canvasId } })
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    busy.canvas = false
  }
}

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload)
  clearTimeout(autosaveTimer)
})

onMounted(() => {
  window.addEventListener('beforeunload', onBeforeUnload)
  loadPresets()
  loadProjects()
  if (route.query.localBook) openCreateModal(String(route.query.localBook))
  else if (route.query.project) {
    openProject(String(route.query.project), {
      epId: String(route.query.ep || ''),
      stage: route.query.stage === 'episode' ? 'episode' : 'project',
      tab: String(route.query.tab || ''),
    })
  }
})
</script>

<template>
  <section class="drama-page">
    <!-- ========== 列表视图 ========== -->
    <template v-if="!currentId || !project">
      <div class="drama-head">
        <div class="drama-head-title">
          <h2>剧本工坊</h2>
          <p>把小说或灵感改成分集剧本、分镜首帧和视频投喂稿</p>
        </div>
        <div class="drama-head-actions">
          <el-input v-model="projQuery" placeholder="搜索剧本项目" clearable style="width:200px">
            <template #prefix><IconSearch :size="15" /></template>
          </el-input>
          <el-button type="primary" @click="openCreateModal()">
            <IconPlus :size="16" />新建剧本项目
          </el-button>
        </div>
      </div>

      <div v-if="!loadingList && !projects.length" class="drama-empty">
        <IconMovie :size="36" />
        <p>还没有剧本项目。导入一本小说，或从一句灵感开始。</p>
        <el-button type="primary" @click="openCreateModal()"><IconPlus :size="16" />开始第一个剧本</el-button>
      </div>

      <div v-else class="drama-grid">
        <article v-for="item in filteredProjects" :key="item.id" class="drama-proj-card" @click="openProject(item.id)">
          <div class="ds-proj-cover">
            <img v-if="item.style_bible?.lookdevImageUrl" :src="item.style_bible.lookdevImageUrl" :alt="item.title" />
            <div v-else class="ds-proj-poster" aria-hidden="true">
              <IconMovie :size="26" />
              <small>{{ item.locks?.visualBase || item.visual_form }}</small>
            </div>
            <el-button link type="danger" class="ds-proj-del" aria-label="删除项目" @click.stop="removeProject(item)">
              <IconTrash :size="15" />
            </el-button>
          </div>
          <div class="drama-proj-body">
            <h3 class="drama-proj-title">{{ item.title }}</h3>
            <p class="drama-proj-desc">{{ item.idea_text || item.style_bible?.artDirection || (item.source_type === 'novel' ? '小说改编' : '灵感创作') }}</p>
          </div>
          <div class="drama-proj-meta">
            <span class="drama-proj-stats">
              <span>{{ item.episode_count || 1 }} 集</span>
              <span>{{ item.shot_count || 0 }} 镜</span>
              <span>{{ item.aspect_ratio }}</span>
            </span>
            <span>{{ new Date(item.updated_at).toLocaleDateString('zh-CN') }}</span>
          </div>
        </article>
      </div>
    </template>

    <!-- ========== 第 2 层：项目主页（分集列表 / 全剧规划 / 项目设置） ========== -->
    <DramaProjectHub
      v-else-if="viewStage === 'project'"
      v-model:active-tab="projectTab"
      :project="project"
      :episodes="episodes"
      :assets="assets"
      :episode-progress="episodeProgress"
      :active-director-card="activeDirectorCard"
      :director-cards="directorCards"
      :preview-busy-ids="previewBusyIds"
      :batch-preview="batchPreview"
      :busy-plan="busy.plan"
      :busy-plan-apply="busy.planApply"
      :busy-style="busy.style"
      :busy-lookdev="imageBusy.has('lookdev')"
      :busy-recommend="busy.recommend"
      :recommend-result="recommendResult"
      :visual-forms="VISUAL_FORMS"
      :aspect-ratios="ASPECT_RATIOS"
      :prompt-langs="PROMPT_LANGS"
      :video-models="videoModels"
      :segment-transitions="SEGMENT_TRANSITIONS"
      :char-layouts="CHAR_LAYOUTS"
      :scene-schemes="SCENE_SCHEMES"
      :visual-bases="VISUAL_BASES"
      :combat-tiers="COMBAT_TIERS"
      :save-state="saveState"
      @back="leaveProject"
      @open-episode="id => enterEpisode(id)"
      @add-episode="openAddEpisodeModal"
      @delete-episode="ep => removeEpisode(ep)"
      @generate-plan="generateSeriesPlan"
      @apply-plan="applySeriesPlan"
      @generate-style="generateStyle"
      @save-style="saveStyle"
      @select-card="(id, apply) => onSelectDirectorCard(id, project.locks, apply)"
      @generate-lookdev="generateLookdevImage"
      @upload-lookdev="handleUploadLookdev"
      @recommend="recommendStyles"
      @save-custom-card="saveCustomStyleCard"
      @delete-custom-card="deleteCustomStyleCard"
      @generate-card-preview="generateStylePreview"
      @batch-generate-previews="startBatchStylePreviews"
      @stop-batch-previews="stopBatchStylePreviews"
      @upload-card-preview="uploadStylePreview"
      @copy="copyText"
      @preview="openPreview"
    >
      <template #save-status>
        <span class="ds-save-state" :class="`is-${saveState}`" role="status" aria-live="polite">
          <template v-if="saveState === 'saving'"><IconLoader2 :size="14" class="ds-spin" />保存中…</template>
          <template v-else-if="saveState === 'dirty'"><IconPencil :size="14" />有改动，稍后自动保存</template>
          <template v-else-if="saveState === 'error'">
            <IconAlertTriangle :size="14" />保存失败
            <el-button link type="danger" size="small" @click="retrySave">重试</el-button>
          </template>
          <template v-else><IconCircleCheck :size="14" />已自动保存</template>
        </span>
      </template>
    </DramaProjectHub>

    <!-- ========== 第 3 层：单集制片工作台（无左栏 + 顶栏融合四步） ========== -->
    <template v-else-if="activeEpisode">
      <header class="ds-topbar ds-topbar-ep">
        <div class="ds-topbar-left">
          <button type="button" class="ds-back" title="返回项目主页" aria-label="返回项目主页" @click="backToProjectHub('episodes')">
            <IconArrowLeft :size="17" />
          </button>
          <div class="ds-topbar-brand">
            <div class="ds-topbar-title-row">
              <h2 class="ds-topbar-title">{{ project.title }}</h2>
              <button type="button" class="ds-info-btn" title="查看项目设置与导演锁" aria-label="查看项目设置" @click="backToProjectHub('style')">
                <IconInfoCircle :size="15" />
              </button>
            </div>
            <small class="ds-topbar-sub">
              {{ videoModelName(project.locks?.videoModel) }} · {{ project.aspect_ratio }} · {{ project.locks?.visualBase || project.visual_form }}
              <template v-if="/^R[123]$/.test(project.locks?.combatTier || '')"> · 打戏 {{ project.locks.combatTier }}</template>
            </small>
          </div>
        </div>

        <nav class="ds-ep-pipeline-tabs ds-topbar-steps" aria-label="本集制作步骤">
          <template v-for="(step, idx) in EPISODE_STEPS" :key="step.key">
            <IconChevronRight v-if="idx" :size="14" class="ds-step-arrow" aria-hidden="true" />
            <button
              type="button"
              class="drama-step-btn"
              :class="{ 'is-active': episodeTab === step.key, 'is-done': activeStepDone[step.key] }"
              :aria-current="episodeTab === step.key ? 'step' : undefined"
              @click="episodeTab = step.key"
            >
              <span class="drama-step-num">{{ idx + 1 }}</span>{{ step.label }}
              <small v-if="step.key === 'assets' && assets.length" class="drama-step-count" :title="`本集出场 ${activeEpisodeAssetIds.size} 个，全剧共 ${assets.length} 个`">{{ activeEpisodeAssetIds.size }}</small>
              <small v-if="step.key === 'storyboards' && shots.length" class="drama-step-count">{{ shots.length }}</small>
            </button>
          </template>
        </nav>

        <div class="drama-head-actions">
          <span class="ds-save-state" :class="`is-${saveState}`" role="status" aria-live="polite">
            <template v-if="saveState === 'saving'"><IconLoader2 :size="14" class="ds-spin" />保存中…</template>
            <template v-else-if="saveState === 'dirty'"><IconPencil :size="14" />有改动，稍后自动保存</template>
            <template v-else-if="saveState === 'error'">
              <IconAlertTriangle :size="14" />保存失败
              <el-button link type="danger" size="small" @click="retrySave">重试</el-button>
            </template>
            <template v-else><IconCircleCheck :size="14" />已自动保存</template>
          </span>
          <el-button @click="backToProjectHub('style')">
            <IconSettings :size="15" />项目设置
          </el-button>
        </div>
      </header>

      <div class="ds-ep-stage">
        <!-- 非资产页多集时提供轻量分集切换条 -->
        <div v-if="episodeTab !== 'assets' && episodes.length > 1" class="ds-ep-quick-bar">
          <el-select :model-value="activeEpisodeId" size="small" class="ds-ep-select" @change="id => enterEpisode(id)">
            <el-option
              v-for="ep in episodes"
              :key="ep.id"
              :value="ep.id"
              :label="`EP${String(ep.ep_no).padStart(3, '0')}: ${ep.title || `第 ${ep.ep_no} 集`}`"
            />
          </el-select>
        </div>

        <DramaScriptView
          v-if="episodeTab === 'script'"
          :project="project"
          :episode="activeEpisode"
          :can-delete-episode="episodes.length > 1"
          :busy="busy.script"
          :plan-entry="activePlanEntry"
          @open-plan="backToProjectHub('plan')"
          @generate="generateScript"
          @save="saveEpisode(false)"
          @auto-fill="autoFillActiveEpisode"
          @delete-episode="removeEpisode(activeEpisode)"
        />

        <DramaAssetsView
          v-else-if="episodeTab === 'assets'"
          :project="project"
          :assets="assets"
          :episodes="episodes"
          :active-episode-id="activeEpisodeId"
          :busy-assets="busy.assets"
          :busy-batch-assets="busy.batchAssets"
          :busy-image-keys="busyImageKeys"
          :assets-error="assetsError"
          :initial-filter="assetFilter"
          :episode-asset-ids="activeEpisodeAssetIds"
          :episode-label="activeEpisodeCode"
          @switch-episode="id => enterEpisode(id)"
          @generate-assets="generateAssets"
          @rewrite-scene-scheme="rewriteSceneSchemePrompts"
          @save-asset="saveAsset"
          @save-and-regenerate="saveAndRegenerateAsset"
          @delete-asset="deleteAsset"
          @open-add="kind => { assetForm.kind = kind; assetDialogOpen = true }"
          @generate-image="generateAssetImage"
          @batch-images="batchGenerateMissingAssets"
          @stop-batch-images="stopBatchAssets"
          @upload-image="handleUploadAssetImage"
          @copy="copyText"
          @copy-wiring="copyWiringMarkdown"
          @preview="openPreview"
        />

        <DramaStoryboardsView
          v-else-if="episodeTab === 'storyboards'"
          :project="project"
          :episode="activeEpisode"
          :shots="shots"
          :assets="assets"
          :busy-storyboards="busy.storyboards"
          :busy-batch-shots="busy.batchShots"
          :busy-image-keys="busyImageKeys"
          :busy-sheets="busy.sheets"
          @generate-sheets="generateStoryboardSheets"
          @generate-sheet-image="generateSheetImage"
          @generate-storyboards="generateStoryboards"
          @save-shot="saveShot"
          @add-shot="addShot"
          @delete-shot="deleteShot"
          @generate-shot-image="generateShotImage"
          @upload-shot-image="handleUploadShotImage"
          @batch-shots="batchGenerateMissingShots"
          @copy="copyText"
          @preview="openPreview"
        />

        <DramaFeedView
          v-else-if="episodeTab === 'feed'"
          :project="project"
          :episode="activeEpisode"
          :video-models="videoModels"
          :check-result="checkResult"
          :busy-feed="busy.feed"
          :busy-check="busy.check"
          :busy-canvas="busy.canvas"
          :busy-fix="busy.fix"
          @autofix-feed="autofixFeed"
          @generate-feed="generateFeed"
          @save-episode="saveEpisode(false)"
          @run-check="runLaoliCheck"
          @open-board="boardDialogOpen = true"
          @download-board="downloadBoardHtml"
          @export-docs="exportMarkdown"
          @send-canvas="sendToCanvas"
          @copy="copyText"
        />

        <div v-if="nextStep" class="ds-next-step">
          <span>{{ nextStep.hint }}</span>
          <el-button type="primary" plain @click="episodeTab = nextStep.key">
            下一步：{{ nextStep.label }}<IconChevronRight :size="15" />
          </el-button>
        </div>
      </div>
    </template>

    <!-- ========== 弹窗：新建剧本项目（两步向导） ========== -->
    <DramaCreateDialog
      v-model="createOpen"
      v-model:create-tab="createTab"
      :create-form="createForm"
      :novels="novels"
      :local-books="localBooks"
      :novel-chapters="novelChapters"
      :director-cards="directorCards"
      :visual-bases="VISUAL_BASES"
      :aspect-ratios="ASPECT_RATIOS"
      :video-models="videoModels"
      :char-layouts="CHAR_LAYOUTS"
      :preview-busy-ids="previewBusyIds"
      :batch-preview="batchPreview"
      :creating="creating"
      :uploading-txt="uploadingTxt"
      @pick-source="onPickSource"
      @upload-txt="uploadTxtToDrama"
      @select-card="id => onSelectDirectorCard(id, createForm.locks, false)"
      @generate-preview="generateStylePreview"
      @batch-generate="startBatchStylePreviews"
      @stop-batch="stopBatchStylePreviews"
      @upload-preview="uploadStylePreview"
      @preview-image="openPreview"
      @delete-custom="deleteCustomStyleCard"
      @submit="submitCreateProject"
    />

    <!-- ========== 弹窗：新增分集 ========== -->
    <AppDialog v-model="epDialogOpen" title="新增分集" :width="560">
      <div class="drama-form-grid">
        <div v-if="epChapters.length" class="drama-field is-full">
          <label>从关联小说快速导入章节（已自动定位下一章）</label>
          <el-select v-model="epForm.chapter_id" filterable clearable placeholder="选择原著章节（可选）" @change="id => onPickEpChapter(id)">
            <el-option v-for="c in epChapters" :key="c.id" :value="c.id" :label="`第 ${c.idx} 章 · ${c.title}${c.word_count ? `（${c.word_count}字）` : ''}`" />
          </el-select>
        </div>
        <div class="drama-field">
          <label>分集标题</label>
          <el-input v-model="epForm.title" placeholder="如：第 2 集" />
        </div>
        <div class="drama-field">
          <label>目标时长（秒，可选）</label>
          <el-input-number v-model="epForm.target_seconds" :min="15" :max="600" :step="15" :value-on-clear="null" placeholder="留空按剧情自然展开" style="width:100%" />
        </div>
        <div class="drama-field is-full">
          <label>剧情来源 / 原文片段</label>
          <el-input v-model="epForm.source_text" type="textarea" :rows="6" placeholder="粘贴本集要改编的小说章节正文或大纲片段…" />
        </div>
      </div>
      <template #footer>
        <el-button @click="epDialogOpen = false">取消</el-button>
        <el-button type="primary" @click="addEpisode">添加并开始编写</el-button>
      </template>
    </AppDialog>

    <!-- ========== 弹窗：新增资产 ========== -->
    <AppDialog v-model="assetDialogOpen" title="新增资产条目" :width="520">
      <div class="drama-form-grid">
        <div class="drama-field">
          <label>类型</label>
          <el-select v-model="assetForm.kind">
            <el-option value="character" label="角色" />
            <el-option value="scene" label="场景空镜" />
            <el-option value="prop" label="道具" />
          </el-select>
        </div>
        <div class="drama-field">
          <label>名称</label>
          <el-input v-model="assetForm.name" />
        </div>
        <div class="drama-field is-full">
          <label>外观 / 环境特征</label>
          <el-input v-model="assetForm.appearance" type="textarea" :rows="2" />
        </div>
        <div class="drama-field is-full">
          <label>造型 / 空间布局</label>
          <el-input v-model="assetForm.outfit_or_layout" />
        </div>
        <div v-if="assetForm.kind === 'character'" class="drama-field is-full">
          <label>跨镜连戏锁定词</label>
          <el-input v-model="assetForm.lock_phrase" />
        </div>
        <div class="drama-field is-full">
          <label>生图提示词</label>
          <el-input v-model="assetForm.image_prompt" type="textarea" :rows="4" />
        </div>
      </div>
      <template #footer>
        <el-button @click="assetDialogOpen = false">取消</el-button>
        <el-button type="primary" @click="addAsset">添加</el-button>
      </template>
    </AppDialog>

    <!-- ========== 弹窗：大图预览 & 离线看板 ========== -->
    <AppDialog v-model="previewOpen" title="查看图片" width="min(1280px, calc(100vw - 48px))" expandable class="ds-preview-dialog">
      <img :src="previewUrl" alt="预览图" class="ds-preview-img" />
    </AppDialog>

    <AppDialog v-model="boardDialogOpen" title="漫剧老李 · 离线 HTML 分镜看板" width="min(1480px, calc(100vw - 48px))" expandable class="ds-board-dialog">
      <iframe v-if="boardDialogOpen && boardUrl" :src="boardUrl" class="drama-board-frame" title="离线分镜看板" />
      <template #footer>
        <el-button @click="downloadBoardHtml"><IconDownload :size="15" />下载离线 HTML</el-button>
        <el-button type="primary" @click="boardDialogOpen = false">关闭</el-button>
      </template>
    </AppDialog>
  </section>
</template>
