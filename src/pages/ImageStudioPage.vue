<script setup>
// 图片生成工作台：写提示词（可附参考图）→ 调用 OpenAI 协议的图片接口 → 结果存在本机，随时回看、下载、复用。
// 生成在后台跑（可能一两分钟），这里轮询任务；刷新页面会接上还在跑的任务，已经生成好的图片都在历史里。
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { ElImageViewer, ElMessage, ElMessageBox, ElPopover, ElTooltip } from 'element-plus'
import { IconSparkles, IconSettings, IconPhotoPlus, IconX, IconDownload, IconCopy, IconTrash, IconPlayerStop, IconInfoCircle, IconPhotoEdit, IconRefresh, IconPhoto, IconChevronRight, IconWand, IconArrowBackUp, IconChevronDown, IconAlertTriangle, IconFolderOpen, IconFolderPlus, IconMaximize } from '@tabler/icons-vue'
import AppDialog from '../components/AppDialog.vue'
import StudioSegmented from '../components/studio/StudioSegmented.vue'
import StudioStepper from '../components/studio/StudioStepper.vue'
import StudioPromptEditor from '../components/studio/StudioPromptEditor.vue'
import StudioModelPicker from '../components/studio/StudioModelPicker.vue'
import { ASSET_CATEGORIES, assetToDataUrl, uploadAiAsset } from '../state/ai-assets.js'
import { imageReferences, restoreImageAssetRefs } from '../state/studio-refs.js'
import { readAiConfig, aiConfigured } from '../state/ai-config.js'
import { openSettings } from '../state/ui.js'
import { RATIOS, imageSize, matchSize, ratioShape, sizeLabel } from '../utils/image-size.js'
import { imageModelCaps } from '../utils/image-models.js'
import { refreshServerJobs } from '../state/island-server-jobs.js'
import { modelConfigRevision } from '../state/model-config.js'
import { readStudioConfig, studioConfigured, fileToDataUrl, blobToDataUrl, MAX_REFERENCE_BYTES, REFERENCE_TYPES, formatSeconds, formatTime } from '../state/studio-config.js'
import { pendingImageDrop, consumePendingImageDrop } from '../state/pending-image-drop.js'

// 桌面端点下载会弹出系统的「存储为」对话框，所以按钮叫“另存为”；浏览器里按浏览器的下载设置走，仍叫“下载”
const isDesktop = Boolean(window.__WORKBENCH_DESKTOP__)
const FORM_KEY = 'workbench-image-studio', JOBS_KEY = 'workbench-image-jobs'
const MAX_REFERENCES = 5, MAX_PROMPT = 32000
// 质量：超高（xhigh）、最高（max）只有 gpt-image-2.5 及以上的模型支持
const QUALITIES = ['auto', 'low', 'medium', 'high', 'xhigh', 'max']
const qualityOptions = [{ value: 'auto', label: '自动' }, { value: 'low', label: '低' }, { value: 'medium', label: '中' }, { value: 'high', label: '高' }, { value: 'xhigh', label: '超高' }, { value: 'max', label: '最高' }]
const tierOptions = [{ value: '1k', label: '1K' }, { value: '2k', label: '2K' }, { value: '4k', label: '4K' }]
const backgrounds = [{ value: '', label: '自动' }, { value: 'transparent', label: '透明（JPEG 除外）' }, { value: 'opaque', label: '不透明' }]
const formats = [{ value: '', label: '自动' }, { value: 'png', label: 'PNG' }, { value: 'jpeg', label: 'JPEG' }, { value: 'webp', label: 'WebP' }, { value: 'gif', label: 'GIF 动图' }, { value: 'svg', label: 'SVG 矢量图' }]
const complexities = [{ value: '', label: '自动' }, { value: 'low', label: '低' }, { value: 'medium', label: '中' }, { value: 'high', label: '高' }]
const frameDurations = [100, 200, 300, 500, 1000, 2000].map(ms => ({ value: ms, label: `${ms} 毫秒` }))
const REFERENCE_MIMES = ['image/png', 'image/jpeg', 'image/webp']
const shape = ratio => { const { width, height } = ratioShape(ratio); return { width: width + 'px', height: height + 'px' } }

const restore = () => { try { return JSON.parse(localStorage.getItem(FORM_KEY)) || {} } catch { return {} } }
const saved = restore()
// 旧版本存的是 size：能对应上比例和分辨率的转成新的选择
const oldMatch = typeof saved.size === 'string' && saved.size ? matchSize(saved.size) : null
const inRange = (value, min, max, fallback) => Number.isInteger(value) && value >= min && value <= max ? value : fallback
const form = reactive({
  modelId: typeof saved.modelId === 'string' ? saved.modelId : '',
  prompt: saved.prompt || '',
  n: inRange(saved.n, 1, 10, 1),
  ratio: RATIOS.includes(saved.ratio) ? saved.ratio : oldMatch?.ratio ?? 'auto',
  tier: ['1k', '2k', '4k'].includes(saved.tier) ? saved.tier : oldMatch?.tier ?? '1k',
  quality: QUALITIES.includes(saved.quality) ? saved.quality : 'auto',
  background: ['transparent', 'opaque'].includes(saved.background) ? saved.background : '',
  outputFormat: ['png', 'jpeg', 'webp', 'gif', 'svg'].includes(saved.outputFormat) ? saved.outputFormat : '',
  complexity: ['low', 'medium', 'high'].includes(saved.complexity) ? saved.complexity : '',
  frameCount: inRange(saved.frameCount, 2, 16, 9),
  frameDuration: inRange(saved.frameDuration, 20, 2000, 200),
  svgModel: typeof saved.svgModel === 'string' ? saved.svgModel : '',
})
const isGif = computed(() => form.outputFormat === 'gif')
const isSvg = computed(() => form.outputFormat === 'svg')
// 矢量图一次只能出 1 张
const effectiveN = computed(() => isSvg.value ? 1 : form.n)
// 实际发给服务商的尺寸和质量：比例 + 分辨率换算出来的；“自适应 / 自动”不发
const effectiveSize = computed(() => imageSize(form.ratio, form.tier))
const effectiveQuality = computed(() => form.quality === 'auto' ? '' : form.quality)
// 设置行右侧的一句话摘要：比例 · 分辨率 · 质量
const summary = computed(() => {
  const parts = [form.ratio === 'auto' ? '自适应' : form.ratio]
  if (form.ratio !== 'auto') parts.push(form.tier.toUpperCase())
  parts.push(`质量${qualityOptions.find(q => q.value === form.quality).label}`)
  return parts.join(' · ')
})
// 分辨率、质量旁边的说明（鼠标放到小图标上才显示）
const resolutionNote = computed(() => {
  if (!caps.value.flexibleSize) return `${caps.value.label}只支持 1024×1024、1536×1024、1024×1536 三种固定尺寸，所以只能选 1:1、3:2、2:3（1K）。`
  return form.ratio === 'auto' ? '自适应：不指定尺寸，由模型决定画面比例和大小。'
    : `将发送尺寸 ${sizeLabel(effectiveSize.value)}。比例按总像素换算，1K 约 100 万像素，2K 约 400 万，4K 约 800 万；需要模型支持任意尺寸，不支持的服务商会报错。`
})
const refNote = `加了参考图就会改用图片编辑接口，按提示词修改或合成。最多 ${MAX_REFERENCES} 张，单张 ≤ 20MB，PNG / JPG / WebP，也可以把图片拖进来。`
const qualityNote = computed(() => caps.value.qualities.includes('xhigh')
  ? '质量越高越慢、越贵。超高（xhigh）、最高（max）只有 gpt-image-2.5 及以上的模型支持。输出 SVG 时，质量控制的是生成矢量图之前的内部参考图。'
  : `${caps.value.label}的质量只有低、中、高；超高、最高需要 gpt-image-2.5 及以上的模型。质量越高越慢、越贵。`)
const configTip = computed(() => configured.value
  ? `模型配置 · ${caps.value.label}`
  : '还没有配置图片接口。点这里填写 OpenAI 协议的接口地址、API Key 和模型名称（如 gpt-image-2），Key 只保存在这台设备的浏览器里。')
const historyNote = '最多保留最近 200 张。图片保存在数据目录的 generated/images 里，不包含在数据备份中。'
const gifSeconds = computed(() => (form.frameCount * form.frameDuration / 1000).toFixed(form.frameCount * form.frameDuration % 1000 ? 1 : 0))
const settingsNote = computed(() => [
  caps.value.known ? `当前模型识别为 ${caps.value.label}，页面只显示它支持的参数。` : '没能从模型名里识别出版本，按完整能力显示全部参数，不支持的参数服务商会报错。',
  '选“自动 / 自适应”的参数不会发给服务商，由模型用自己的默认值。',
  caps.value.complexity && '复杂度是 gpt-image-2.6 系列的规划力度，越高越慢，也可能多改动画面。',
  '不同模型支持的取值不同，选了不支持的值服务商会报错。',
  isGif.value && `动图：${form.frameCount} 帧 × ${form.frameDuration} 毫秒，循环一次约 ${gifSeconds.value} 秒。GIF 需要 gpt-image-2.6 系列模型，服务商可能要求开通 GIF 预览权限。`,
  isSvg.value && '矢量图只能用文字生成，一次出 1 张，需要 gpt-image-2.6 系列模型；服务商开了“SVG 模型选择”时，在“SVG 编写模型”里填写。',
].filter(Boolean).join('\n'))
watch(form, value => { try { localStorage.setItem(FORM_KEY, JSON.stringify(value)) } catch {} }, { deep: true })

const config = computed(() => (modelConfigRevision.value, readStudioConfig('image', form.modelId))) // 在“设置 → 模型配置”或页面下拉里切换，这里马上更新
const configured = computed(() => studioConfigured(config.value))
// 按用户填的模型名判断支持哪些参数：不支持的选项不显示，已选的值不再适用时回到“自动”
const caps = computed(() => imageModelCaps(config.value.model))
watch(caps, c => {
  if (!c.qualities.includes(form.quality)) form.quality = 'auto'
  if (form.outputFormat && !c.formats.includes(form.outputFormat)) form.outputFormat = ''
  if (form.complexity && !c.complexity) form.complexity = ''
  if (form.background === 'transparent' && !c.transparent) form.background = ''
  if (!c.ratios.includes(form.ratio)) form.ratio = 'auto'
  if (!c.tiers.includes(form.tier)) form.tier = '1k'
}, { immediate: true })
const qualityChoices = computed(() => qualityOptions.filter(o => caps.value.qualities.includes(o.value)))
const tierChoices = computed(() => tierOptions.filter(o => caps.value.tiers.includes(o.value)))
const formatChoices = computed(() => formats.filter(f => caps.value.formats.includes(f.value)))
const backgroundChoices = computed(() => backgrounds.filter(b => b.value !== 'transparent' || caps.value.transparent))
const references = imageReferences // { id, name, dataUrl, assetId? }，跨页面切换保留
const jobs = ref([])         // 正在生成的任务：{ id, prompt, n, started, error }
const items = ref([])        // 历史里的图片
const loading = ref(true)
const preview = ref(null)
const fullscreen = ref(false)
watch(preview, value => { if (!value) fullscreen.value = false })
const now = ref(Date.now())
const fileInput = ref(null)
const moreOpen = ref(false)
const dragging = ref(false)
let clock = 0
const pollers = new Map()

async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(Error(data.error || '操作失败'), { status: response.status })
  return data
}

// 矢量图只能用文字生成，带了参考图就不能提交
const svgConflict = computed(() => isSvg.value && references.value.length > 0)
const submitTip = computed(() => svgConflict.value ? '矢量图（SVG）只能用文字生成，请先移除参考图。'
  : !configured.value ? '还没有配置图片接口，先点“设置”右边的“配置接口”。'
  : 'Ctrl / ⌘ + Enter 也可以提交')
const canSubmit = computed(() => form.prompt.trim() && form.prompt.length <= MAX_PROMPT && !svgConflict.value)
const editing = computed(() => references.value.length > 0)

// ───── 优化提示词 ─────
// 用“设置 → 模型配置”里的对话模型把想法改写成更具体的图片提示词；改写前的原文留着，可以一键还原
const optimizing = ref(false)
const undo = ref(null) // { before, after }
let optimizeAbort = null
async function optimize() {
  const prompt = form.prompt.trim()
  if (!prompt || optimizing.value) return
  const chat = readAiConfig()
  if (!aiConfigured(chat)) { ElMessage.warning('优化提示词要用对话模型，请先在“设置 → 模型配置”里填写接口地址、API Key 和模型名称'); openSettings('models', 'chat'); return }
  optimizing.value = true
  optimizeAbort = new AbortController()
  try {
    const data = await api('/api/images/optimize-prompt', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: optimizeAbort.signal,
      body: JSON.stringify({ config: chat, prompt, size: effectiveSize.value, edit: references.value.length > 0 }),
    })
    undo.value = { before: form.prompt, after: data.prompt }
    form.prompt = data.prompt
    ElMessage.success('已优化提示词，不满意可以点旁边的还原')
  } catch (e) { if (e.name !== 'AbortError') ElMessage.error(e.message) } finally { optimizing.value = false }
}
const optimizeTip = computed(() => optimizing.value ? '正在优化…' : !form.prompt.trim() ? '先写下想法，再点这里优化提示词' : '优化提示词：用对话模型把想法改写得更具体')
function restorePrompt() { if (undo.value) { form.prompt = undo.value.before; undo.value = null } }

// ───── 参考图 ─────
async function addFiles(list) {
  for (const file of list) {
    if (references.value.length >= MAX_REFERENCES) { ElMessage.warning(`参考图最多 ${MAX_REFERENCES} 张`); break }
    if (!REFERENCE_TYPES.includes(file.type)) { ElMessage.warning(`${file.name} 不是 PNG、JPG 或 WebP`); continue }
    if (file.size > MAX_REFERENCE_BYTES) { ElMessage.warning(`${file.name} 超过 20MB`); continue }
    try { references.value.push({ id: crypto.randomUUID(), name: file.name, dataUrl: await fileToDataUrl(file) }) } catch (e) { ElMessage.error(e.message) }
  }
}
function pick(event) { addFiles([...event.target.files]); event.target.value = '' }
function drop(event) { dragging.value = false; addFiles([...event.dataTransfer.files]) }
async function attachAssetRef(asset) {
  let idx = references.value.findIndex(r => r.assetId === asset.id)
  if (idx < 0) {
    if (references.value.length >= MAX_REFERENCES) {
      ElMessage.warning(`参考图最多 ${MAX_REFERENCES} 张`)
      return 0
    }
    try {
      const dataUrl = await assetToDataUrl(asset)
      references.value.push({ id: crypto.randomUUID(), assetId: asset.id, name: asset.name, dataUrl })
      idx = references.value.length - 1
    } catch (e) {
      ElMessage.error(e.message)
      return 0
    }
  }
  return idx + 1
}
const plainPrompt = text => String(text || '').replace(/[@＠](图\d+)/g, '$1')
async function useAsReference(item) {
  if (references.value.length >= MAX_REFERENCES) { ElMessage.warning(`参考图最多 ${MAX_REFERENCES} 张`); return }
  try {
    const blob = await (await fetch(`/api/images/${item.id}/file`)).blob()
    references.value.push({ id: crypto.randomUUID(), name: '生成的图片', dataUrl: await blobToDataUrl(blob) })
    preview.value = null
    ElMessage.success('已加入参考图，接着写要怎么改')
  } catch { ElMessage.error('读取图片失败') }
}

const assetCategoryOptions = ASSET_CATEGORIES.filter(c => c.value !== 'all')
const assetDialog = reactive({ open: false, saving: false, item: null, name: '', category: 'other', tags: '' })
const defaultAssetName = prompt => String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 24) || '生成图片'
function openSaveAsset(item) {
  assetDialog.item = item
  assetDialog.name = defaultAssetName(item.prompt)
  assetDialog.category = 'other'
  assetDialog.tags = ''
  assetDialog.open = true
}
async function confirmSaveAsset() {
  if (assetDialog.saving || !assetDialog.item) return
  const name = assetDialog.name.trim()
  if (!name) { ElMessage.warning('资产名称不能为空'); return }
  assetDialog.saving = true
  try {
    const res = await fetch(fileUrl(assetDialog.item))
    if (!res.ok) throw Error('读取图片失败')
    const blob = await res.blob()
    if (blob.size > 20 * 1024 * 1024) throw Error('图片超过 20MB，无法存入资产库')
    const dataUrl = await blobToDataUrl(blob)
    await uploadAiAsset({ name, category: assetDialog.category, tags: assetDialog.tags.trim(), dataUrl })
    assetDialog.open = false
    ElMessage.success('已存入资产库，输入 @ 可直接引用')
  } catch (e) {
    ElMessage.error('存入资产库失败：' + (e.message || '请稍后重试'))
  } finally {
    assetDialog.saving = false
  }
}

// ───── 任务 ─────
const persistJobs = () => { try { sessionStorage.setItem(JOBS_KEY, JSON.stringify(jobs.value.filter(j => !j.error).map(({ id, prompt, n, started }) => ({ id, prompt, n, started })))) } catch {} }
function startClock() { if (!clock) clock = setInterval(() => { now.value = Date.now(); if (!jobs.value.length) { clearInterval(clock); clock = 0 } }, 1000) }

async function loadHistory() {
  try { items.value = (await api('/api/images')).items } catch (e) { ElMessage.error(e.message) } finally { loading.value = false }
}

function poll(job) {
  pollers.get(job.id)?.()
  let stopped = false
  pollers.set(job.id, () => { stopped = true })
  ;(async () => {
    while (!stopped) {
      await new Promise(resolve => setTimeout(resolve, 2000))
      if (stopped) return
      try {
        const data = await api('/api/images/jobs/' + job.id)
        if (data.status === 'running') continue
        pollers.delete(job.id)
        if (data.status === 'done') {
          jobs.value = jobs.value.filter(j => j.id !== job.id)
          const known = new Set(items.value.map(i => i.id))
          items.value = [...data.items.filter(i => !known.has(i.id)), ...items.value]
          ElMessage.success(`已生成 ${data.items.length} 张图片`)
        } else {
          job.error = data.error || '生成失败'
        }
        persistJobs()
        return
      } catch (e) {
        // 网络暂时不通就下一轮再查；404 是后端不认识这个任务了（后端重启过，进行中的请求随进程一起中断）
        if (e.status !== 404) continue
        pollers.delete(job.id)
        await lost(job)
        return
      }
    }
  })()
}

// 任务在后端找不到了：先看历史里有没有这次生成的图片（可能重启前已经生成完了），有就当成功；没有就明确告诉用户任务中断了
async function lost(job) {
  await loadHistory()
  const head = job.prompt.slice(0, 200)
  const done = items.value.some(item => item.created >= job.started - 2000 && item.prompt.trim().startsWith(head))
  if (done) {
    jobs.value = jobs.value.filter(j => j.id !== job.id)
    ElMessage.success('图片已生成，在最近生成里')
  } else {
    job.error = '后端服务重启过，这次生成中断了，请重新生成。服务商那边可能已经开始计费，可以去服务商后台确认。'
  }
  persistJobs()
}

async function submit() {
  if (!configured.value) { openSettings('models', 'image'); return }
  if (!canSubmit.value) return
  try {
    const { id } = await api('/api/images/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: config.value, prompt: plainPrompt(form.prompt), n: effectiveN.value, size: effectiveSize.value, quality: effectiveQuality.value, background: form.background, outputFormat: form.outputFormat, complexity: form.complexity, frameCount: form.frameCount, frameDurationMs: form.frameDuration, svgModel: form.svgModel.trim(), references: references.value.map(r => r.dataUrl) }),
    })
    const job = reactive({ id, prompt: form.prompt.trim(), n: effectiveN.value, started: Date.now(), error: '' })
    jobs.value.unshift(job)
    persistJobs(); startClock(); poll(job)
    refreshServerJobs()
  } catch (e) { ElMessage.error(e.message) }
}

async function cancel(job) {
  pollers.get(job.id)?.(); pollers.delete(job.id)
  await fetch('/api/images/jobs/' + job.id, { method: 'DELETE' }).catch(() => {})
  jobs.value = jobs.value.filter(j => j.id !== job.id)
  persistJobs()
}
function dismiss(job) {
  fetch('/api/images/jobs/' + job.id, { method: 'DELETE' }).catch(() => {})
  jobs.value = jobs.value.filter(j => j.id !== job.id)
  persistJobs()
}

// ───── 历史 ─────
const fileUrl = item => `/api/images/${item.id}/file`
async function remove(item) {
  try { await ElMessageBox.confirm('删除这张图片？本机上的文件也会一起删除。', '删除图片', { confirmButtonText: '删除', cancelButtonText: '取消' }) } catch { return }
  try { await api('/api/images/' + item.id, { method: 'DELETE' }); items.value = items.value.filter(i => i.id !== item.id); if (preview.value?.id === item.id) preview.value = null } catch (e) { ElMessage.error(e.message) }
}
// 在访达 / 资源管理器里打开图片原始文件所在的文件夹（数据目录的 generated/images），并选中这张图
const revealing = ref(false)
async function reveal(item) {
  if (revealing.value) return
  revealing.value = true
  try { await api(`/api/images/${item.id}/reveal`, { method: 'POST' }) } catch (e) { ElMessage.error(e.message) } finally { revealing.value = false }
}
async function copy(text, what) { try { await navigator.clipboard.writeText(text); ElMessage.success(`已复制${what}`) } catch { ElMessage.error('复制失败') } }
function reuse(item) {
  form.prompt = item.prompt
  const match = item.size ? matchSize(item.size) : null
  if (match) Object.assign(form, { ratio: match.ratio, tier: match.tier })
  if (QUALITIES.includes(item.quality)) form.quality = item.quality
  preview.value = null
  ElMessage.success('提示词和参数已填回左侧')
}
// 点选择器行的任意位置（包括左边的文字）都展开选项
function openSelect(event) {
  const wrapper = event.currentTarget.querySelector('.el-select__wrapper')
  if (wrapper && !wrapper.contains(event.target)) wrapper.click()
}
const referenceable = item => REFERENCE_MIMES.includes(item.mime)
const metaOf = item => [item.model, item.size, item.quality, item.mode === 'edit' ? `参考图 ${item.referencesCount} 张` : '', `${(item.bytes / 1024 / 1024).toFixed(2)} MB`].filter(Boolean).join(' · ')

// 恢复“生成中”的卡片：以后端的任务列表为准（任何标签页、重启应用后打开都能看到），再补上这个标签页自己记下、后端已经不认识的任务（后端重启过）
async function restoreJobs() {
  let remote = []
  try { remote = (await api('/api/images/jobs')).items } catch {}
  let stored = []
  try { stored = JSON.parse(sessionStorage.getItem(JOBS_KEY)) || [] } catch {}
  const known = new Set(remote.map(job => job.id))
  for (const job of [...remote, ...stored.filter(job => !known.has(job.id))]) {
    if (jobs.value.some(existing => existing.id === job.id)) continue
    const card = reactive({ id: job.id, prompt: job.prompt, n: job.n, started: job.started, error: job.status === 'failed' ? job.error || '生成失败' : '' })
    jobs.value.push(card)
    if (!card.error) poll(card)
  }
  persistJobs()
  if (jobs.value.length) startClock()
}

async function applyDroppedImages() {
  if (pendingImageDrop.value?.target !== 'generate') return
  try {
    const files = await consumePendingImageDrop('generate')
    if (files.length) {
      const before = references.value.length
      await addFiles(files)
      const added = references.value.length - before
      if (added > 0) ElMessage.success(`已自动加入 ${added} 张参考图`)
    }
  } catch (e) { ElMessage.error(e.message) }
}

watch(pendingImageDrop, applyDroppedImages)
onMounted(async () => {
  restoreImageAssetRefs()
  applyDroppedImages()
  await loadHistory()
  restoreJobs()
})
onBeforeUnmount(() => { for (const stop of pollers.values()) stop(); pollers.clear(); clearInterval(clock); optimizeAbort?.abort() })
</script>

<template>
  <section class="studio-page" aria-label="图片生成工作台">
    <div class="studio-layout">
      <aside class="studio-panel" aria-label="生成设置">
        <section class="studio-group">
          <div class="studio-group-head"><h2>提示词</h2><small :class="{ 'is-over': form.prompt.length > MAX_PROMPT }">{{ form.prompt.length }} / {{ MAX_PROMPT }}</small></div>
          <div class="studio-box">
            <StudioPromptEditor
              v-model="form.prompt"
              :references="references"
              :attach-asset="attachAssetRef"
              :disabled="optimizing"
              aria-label="提示词"
              :placeholder="editing ? '描述想怎么修改参考图，输入 @ 可引用资产库素材' : '描述想要的画面：主体、场景、风格、光线、构图，输入 @ 可引用资产库素材'"
              @submit="submit"
            />
            <div class="studio-box-tools">
              <el-tooltip v-if="undo && form.prompt === undo.after" content="还原为优化前的提示词" placement="top" popper-class="studio-tip" :show-after="150">
                <button type="button" class="studio-icon" aria-label="还原为优化前的提示词" @click="restorePrompt"><IconArrowBackUp :size="18" aria-hidden="true" /></button>
              </el-tooltip>
              <!-- 按钮禁用时收不到鼠标事件，提示挂在外面包一层的 span 上 -->
              <el-tooltip :content="optimizeTip" placement="top" popper-class="studio-tip" :show-after="150">
                <span class="studio-tool-wrap">
                  <button type="button" class="studio-icon is-accent" :disabled="!form.prompt.trim() || optimizing" aria-label="优化提示词" :aria-busy="optimizing" @click="optimize">
                    <span v-if="optimizing" class="studio-spinner is-small" aria-hidden="true"></span><IconWand v-else :size="18" aria-hidden="true" />
                  </button>
                </span>
              </el-tooltip>
            </div>
          </div>
        </section>

        <section class="studio-group">
          <div class="studio-group-head">
            <h2>参考图
              <el-tooltip :content="refNote" placement="top" popper-class="studio-tip" :show-after="80">
                <button type="button" class="studio-info" aria-label="参考图说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
              </el-tooltip>
            </h2><small>可选</small>
          </div>
          <div class="studio-box studio-refs" :class="{ 'is-dragging': dragging }" @dragover.prevent="dragging = true" @dragleave="dragging = false" @drop.prevent="drop">
            <div v-for="reference in references" :key="reference.id" class="studio-ref">
              <img :src="reference.dataUrl" :alt="reference.name" />
              <button type="button" class="studio-ref-remove" :aria-label="`移除参考图 ${reference.name}`" @click="references = references.filter(r => r.id !== reference.id)"><IconX :size="12" aria-hidden="true" /></button>
            </div>
            <button v-if="references.length < MAX_REFERENCES" type="button" class="studio-ref-add" aria-label="添加参考图" @click="fileInput.click()"><IconPhotoPlus :size="22" aria-hidden="true" /></button>
            <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden @change="pick" />
          </div>
        </section>

        <section class="studio-group">
          <div class="studio-group-head">
            <h2>设置
              <el-tooltip :content="settingsNote" placement="top" popper-class="studio-tip" :show-after="80">
                <button type="button" class="studio-info" aria-label="设置说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
              </el-tooltip>
            </h2>
            <!-- 模型选择放在“设置”标题右边；支持在多个已启用图片模型间切换 -->
            <StudioModelPicker v-model="form.modelId" kind="image" :tip="configTip" />
          </div>
          <div class="studio-list">
            <el-popover trigger="click" placement="bottom" :width="360" :show-arrow="false" :offset="6" :hide-after="0" transition="studio-pop" popper-class="studio-panel-popper">
              <template #reference>
                <button type="button" class="studio-row studio-row--button" aria-haspopup="dialog">
                  <span class="studio-row-label">比例与画质</span>
                  <span class="studio-row-value"><span>{{ summary }}</span><IconChevronDown :size="16" class="studio-caret" aria-hidden="true" /></span>
                </button>
              </template>
              <div class="studio-panel-body">
                <section class="studio-group">
                  <div class="studio-group-head"><h2>比例</h2><small v-if="effectiveSize">{{ sizeLabel(effectiveSize) }}</small></div>
                  <div class="studio-box studio-ratios" role="radiogroup" aria-label="比例">
                    <button v-for="ratio in RATIOS" :key="ratio" type="button" role="radio" class="studio-ratio" :class="{ 'is-active': form.ratio === ratio, 'is-auto': ratio === 'auto' }" :aria-checked="form.ratio === ratio" :disabled="!caps.ratios.includes(ratio)" :title="caps.ratios.includes(ratio) ? undefined : `${caps.label}只支持固定尺寸`" @click="form.ratio = ratio">
                      <span v-if="ratio === 'auto'" class="studio-ratio-auto">自适应</span>
                      <template v-else><span class="studio-ratio-shape" :style="shape(ratio)" aria-hidden="true"></span><span class="studio-ratio-label">{{ ratio }}</span></template>
                    </button>
                  </div>
                </section>
                <section class="studio-group">
                  <div class="studio-group-head">
                    <h2>图像质量
                      <el-tooltip :content="qualityNote" placement="top" popper-class="studio-tip" :show-after="80">
                        <button type="button" class="studio-info" aria-label="图像质量说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
                      </el-tooltip>
                    </h2>
                  </div>
                  <StudioSegmented v-model="form.quality" :options="qualityChoices" label="图像质量" />
                </section>
                <section class="studio-group">
                  <div class="studio-group-head">
                    <h2>分辨率
                      <el-tooltip :content="resolutionNote" placement="top" popper-class="studio-tip" :show-after="80">
                        <button type="button" class="studio-info" aria-label="分辨率说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
                      </el-tooltip>
                    </h2>
                  </div>
                  <StudioSegmented v-model="form.tier" :options="tierChoices" label="分辨率" :disabled="form.ratio === 'auto' || tierChoices.length < 2" />
                </section>
              </div>
            </el-popover>
            <div class="studio-row" @click="openSelect">
              <span class="studio-row-label">输出格式</span>
              <el-select v-model="form.outputFormat" aria-label="输出格式" placeholder="自动" popper-class="studio-popper" class="studio-select is-bare"><el-option v-for="f in formatChoices" :key="f.value" :label="f.label" :value="f.value" /></el-select>
            </div>
            <template v-if="isGif">
              <div class="studio-row"><span class="studio-row-label">帧数</span><StudioStepper v-model="form.frameCount" :min="2" :max="16" label="帧数" /></div>
              <div class="studio-row" @click="openSelect"><span class="studio-row-label">每帧时长</span>
                <el-select v-model="form.frameDuration" aria-label="每帧时长" popper-class="studio-popper" class="studio-select is-bare"><el-option v-for="d in frameDurations" :key="d.value" :label="d.label" :value="d.value" /></el-select></div>
            </template>
            <div v-if="isSvg" class="studio-row"><span class="studio-row-label">SVG 编写模型</span>
              <el-input v-model="form.svgModel" class="studio-row-input is-bare" placeholder="可选，服务商要求时填写" aria-label="SVG 编写模型" maxlength="100" /></div>
            <div class="studio-row">
              <span class="studio-row-label">数量</span>
              <StudioStepper :model-value="effectiveN" :min="1" :max="10" label="数量" :disabled="isSvg" @update:model-value="form.n = $event" />
            </div>
            <button type="button" class="studio-row studio-row--button" :aria-expanded="moreOpen" @click="moreOpen = !moreOpen">
              <span class="studio-row-label">更多设置</span><IconChevronRight :size="18" class="studio-chevron" :class="{ 'is-open': moreOpen }" aria-hidden="true" />
            </button>
            <template v-if="moreOpen">
              <div class="studio-row" @click="openSelect"><span class="studio-row-label">背景</span>
                <el-select v-model="form.background" aria-label="背景" placeholder="自动" popper-class="studio-popper" class="studio-select is-bare"><el-option v-for="b in backgroundChoices" :key="b.value" :label="b.label" :value="b.value" /></el-select></div>
              <div v-if="caps.complexity" class="studio-row" @click="openSelect"><span class="studio-row-label">复杂度</span>
                <el-select v-model="form.complexity" aria-label="复杂度" placeholder="自动" popper-class="studio-popper" class="studio-select is-bare"><el-option v-for="c in complexities" :key="c.value" :label="c.label" :value="c.value" /></el-select></div>
            </template>
          </div>
        </section>

        <!-- 按钮禁用时收不到鼠标事件，提示挂在外面包一层的 span 上 -->
        <el-tooltip :content="submitTip" placement="top" popper-class="studio-tip" :show-after="300">
          <span class="studio-submit-wrap">
            <el-button type="primary" class="studio-submit" :disabled="!canSubmit" @click="submit">
              <IconSparkles :size="18" aria-hidden="true" />{{ editing ? '开始编辑' : '开始生成' }}
              <IconAlertTriangle v-if="svgConflict" :size="16" class="studio-submit-warn" aria-label="矢量图不能带参考图" />
            </el-button>
          </span>
        </el-tooltip>
      </aside>

      <section class="studio-stage" aria-label="生成结果">
        <div v-if="jobs.length || items.length" class="studio-group-head">
          <h2>最近生成
            <el-tooltip v-if="items.length" :content="historyNote" placement="top" popper-class="studio-tip" :show-after="80">
              <button type="button" class="studio-info" aria-label="最近生成说明"><IconInfoCircle :size="16" aria-hidden="true" /></button>
            </el-tooltip>
          </h2><small v-if="items.length">{{ items.length }} 张</small>
        </div>
        <div class="studio-grid">
          <article v-for="job in jobs" :key="job.id" class="studio-tile studio-job" :class="{ 'is-failed': job.error }" :aria-busy="!job.error">
            <div class="studio-job-body">
              <template v-if="!job.error">
                <span class="studio-spinner" aria-hidden="true"></span>
                <strong>正在生成{{ job.n > 1 ? `（${job.n} 张）` : '' }}</strong>
                <span class="studio-job-time" aria-live="off">已用时 {{ formatSeconds((now - job.started) / 1000) }}</span>
              </template>
              <template v-else>
                <IconInfoCircle :size="24" aria-hidden="true" />
                <strong>生成失败</strong>
                <span class="studio-job-error">{{ job.error }}</span>
              </template>
            </div>
            <p class="studio-job-prompt" :title="job.prompt">{{ job.prompt }}</p>
            <button v-if="!job.error" type="button" class="studio-link" @click="cancel(job)"><IconPlayerStop :size="14" aria-hidden="true" />取消</button>
            <button v-else type="button" class="studio-link" @click="dismiss(job)">关闭</button>
          </article>
          <button v-for="item in items" :key="item.id" type="button" class="studio-tile studio-thumb" :aria-label="`查看图片：${item.prompt.slice(0, 30)}`" @click="preview = item">
            <img :src="fileUrl(item)" :alt="item.prompt" loading="lazy" />
          </button>
        </div>

        <div v-if="!loading && !jobs.length && !items.length" class="studio-empty">
          <span class="studio-empty-icon"><IconPhoto :size="30" aria-hidden="true" /></span>
          <strong>还没有生成过图片</strong>
          <span>在左边写下想要的画面，生成的图片会保存在本机，随时可以回来看。</span>
        </div>
      </section>
    </div>

    <AppDialog :model-value="!!preview" :title="preview ? '图片详情' : ''" :description="preview ? `${formatTime(preview.created)} · ${metaOf(preview)}` : ''" :width="760" :close-on-press-escape="!fullscreen" class="studio-sheet" @update:model-value="preview = null">
      <template v-if="preview">
        <div class="studio-preview">
          <img :src="fileUrl(preview)" :alt="preview.prompt" title="点击全屏查看" @click="fullscreen = true" />
          <el-tooltip content="全屏查看" placement="left" popper-class="studio-tip">
            <button type="button" class="studio-preview-full" aria-label="全屏查看图片" @click="fullscreen = true">
              <IconMaximize :size="16" aria-hidden="true" />
            </button>
          </el-tooltip>
        </div>
        <dl class="studio-detail">
          <dt>提示词</dt><dd>{{ preview.prompt }}</dd>
          <template v-if="preview.revisedPrompt"><dt>模型改写后的提示词</dt><dd>{{ preview.revisedPrompt }}</dd></template>
        </dl>
      </template>
      <template #footer>
        <div v-if="preview" class="studio-actions">
          <el-button class="studio-tint is-solid" tag="a" :href="fileUrl(preview) + '?download=1'" download><IconDownload :size="16" aria-hidden="true" />{{ isDesktop ? '另存为' : '下载' }}</el-button>
          <el-button v-if="referenceable(preview)" class="studio-tint" @click="useAsReference(preview)"><IconPhotoEdit :size="16" aria-hidden="true" />作为参考图</el-button>
          <el-button v-if="referenceable(preview)" class="studio-tint" @click="openSaveAsset(preview)"><IconFolderPlus :size="16" aria-hidden="true" />存入资产库</el-button>
          <el-button class="studio-tint" @click="reuse(preview)"><IconRefresh :size="16" aria-hidden="true" />复用提示词</el-button>
          <el-tooltip content="复制提示词" placement="top" popper-class="studio-tip">
            <el-button class="studio-tint is-icon" aria-label="复制提示词" @click="copy(preview.prompt, '提示词')"><IconCopy :size="16" aria-hidden="true" /></el-button>
          </el-tooltip>
          <el-tooltip content="打开所在文件夹" placement="top" popper-class="studio-tip">
            <el-button class="studio-tint is-icon" aria-label="打开所在文件夹" :loading="revealing" @click="reveal(preview)"><IconFolderOpen v-if="!revealing" :size="16" aria-hidden="true" /></el-button>
          </el-tooltip>
          <el-tooltip content="删除" placement="top" popper-class="studio-tip">
            <el-button class="studio-tint is-danger is-icon studio-actions-end" aria-label="删除" @click="remove(preview)"><IconTrash :size="16" aria-hidden="true" /></el-button>
          </el-tooltip>
        </div>
      </template>
    </AppDialog>

    <ElImageViewer
      v-if="fullscreen && preview"
      :url-list="[fileUrl(preview)]"
      :z-index="4000"
      hide-on-click-modal
      teleported
      @close="fullscreen = false"
    />

    <AppDialog v-model="assetDialog.open" title="存入资产库" :width="440">
      <el-form label-position="top" @submit.prevent="confirmSaveAsset">
        <el-form-item label="资产名称（@ 引用时显示）">
          <el-input v-model="assetDialog.name" maxlength="100" placeholder="例如：女大学生穿搭、雨夜骑楼" />
        </el-form-item>
        <el-form-item label="分类">
          <el-select v-model="assetDialog.category" style="width: 100%">
            <el-option v-for="c in assetCategoryOptions" :key="c.value" :value="c.value" :label="c.label" />
          </el-select>
        </el-form-item>
        <el-form-item label="标签（可选，用于搜索）">
          <el-input v-model="assetDialog.tags" maxlength="200" placeholder="例如：穿搭, 白底, 角色" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="assetDialog.open = false">取消</el-button>
        <el-button type="primary" :loading="assetDialog.saving" @click="confirmSaveAsset">存入</el-button>
      </template>
    </AppDialog>
  </section>
</template>
