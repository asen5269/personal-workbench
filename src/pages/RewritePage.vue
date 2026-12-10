<script setup>
// 稿子转写：把一段文字稿（视频转写结果、粘贴的文案）整理成文字稿、按目标平台改写或提炼要点；也可以只写一个想法或主题，直接出稿。
// 调用“设置 → 模型配置”里的 OpenAI 协议接口；请求经本机后端转发，结果流式显示，可编辑、复制、存为笔记。
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  IconWand, IconCopy, IconNotebook, IconPlayerStop, IconSettings,
  IconTrash, IconRestore, IconFileText, IconInfoCircle, IconHistory, IconBook, IconCheck, IconFolderPlus,
} from '@tabler/icons-vue'
import AppDialog from '../components/AppDialog.vue'
import PlatformIcon from '../components/PlatformIcon.vue'
import SaveToObsidianDialog from '../components/knowledge/SaveToObsidianDialog.vue'
import '../css/file-tools.css'
import { readAiConfig, aiConfigured } from '../state/ai-config.js'
import { modelConfigRevision } from '../state/model-config.js'
import { takeRewriteHandoff } from '../state/rewrite.js'
import { openSettings } from '../state/ui.js'
import { startIslandTask } from '../state/island-tasks.js'
import { RESULT_FIELDS, parseRewriteResult, composeRewriteResult, charCount, findPlaceholders } from '../utils/rewrite-result.js'

const STORE = 'workbench-rewrite'
const MAX_TEXT = 30000
const modes = [
  { id: 'create', label: '想法出稿', hint: '只写一个想法或主题（可附经历和要点），按目标平台生成稿子。' },
  { id: 'rewrite', label: '按平台改写', hint: '保留观点和事实，按目标平台的写法重新表达。' },
  { id: 'clean', label: '整理文字稿', hint: '去口癖、纠错别字、加标点分段，不改原意。' },
  { id: 'outline', label: '提炼要点', hint: '一句话概括主题，再列出 3–7 条要点。' },
]
// 和后端 REWRITE_PLATFORMS 对应；brand 映射到 PlatformIcon（public/brands/*.svg）
const platforms = [
  { id: 'douyin', brand: 'douyin', label: '抖音/快手口播', brief: '短平快 · 3秒钩子', hint: '竖屏短视频口播：头一句抓人，节奏快，一条讲一个判断。', formatHint: '输出完整口播正文，适合直接念稿', lengths: true },
  { id: 'shipinhao', brand: 'tencent', label: '视频号口播', brief: '稳重 · 讲清来龙去脉', hint: '视频号口播：节奏稳，来龙去脉讲清楚，语气真诚。', formatHint: '输出完整口播正文，节奏更稳重', lengths: true },
  { id: 'xiaohongshu', brand: 'xiaohongshu', label: '小红书笔记', brief: '口语感 · 标题正文话题', hint: '图文笔记：20 字内标题、正文（短句分段）和话题，正文不超过 1000 字。', formatHint: '自动拆分为 标题 / 正文 / 话题 三栏编辑', lengths: true },
  { id: 'wechat', brand: 'wechat', label: '公众号文章', brief: '深度 · 标题摘要小标题', hint: '公众号文章：标题、摘要、带小标题的完整正文，适合手机阅读。', formatHint: '自动拆分为 标题 / 摘要 / 正文 三栏编辑', lengths: true },
]
// 想法出稿的篇幅按平台给具体字数，和后端 CREATE_SIZES 对应；小红书按平台字数上限写，不提供档位
const createSizes = { douyin: [300, 600, 1000], shipinhao: [300, 600, 1000], wechat: [800, 1500, 3000] }
const xhsLevels = [{ id: 'short', label: '简短 · 约 50 字' }, { id: 'medium', label: '标准 · 300–600 字' }, { id: 'long', label: '长文 · 约 800 字' }]
const createLevels = [{ id: 'short', label: '短' }, { id: 'medium', label: '中' }, { id: 'long', label: '长' }]
const lengths = [{ id: 'same', label: '与原稿相当' }, { id: 'short', label: '精简一半' }, { id: 'long', label: '适当展开' }]

function restore() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {} } catch { return {} }
}
const saved = restore()
const source = ref(typeof saved.source === 'string' ? saved.source : '')
const title = ref('')
const mode = ref(modes.some(m => m.id === saved.mode) ? saved.mode : 'rewrite')
const platform = ref(platforms.some(p => p.id === saved.platform) ? saved.platform : 'douyin')
const length = ref(lengths.some(l => l.id === saved.length) ? saved.length : 'same')
const createLength = ref(createLevels.some(l => l.id === saved.createLength) ? saved.createLength : 'medium')
const xhsLength = ref(xhsLevels.some(l => l.id === saved.xhsLength) ? saved.xhsLength : 'medium')
const router = useRouter()
const output = ref(''), busy = ref(false), statusNote = ref(''), error = ref(''), saving = ref(false), creatingWork = ref(false), createdWork = ref(false)
// 小红书、公众号的结果生成完后拆成字段（标题 / 摘要 / 正文 / 话题）分别编辑和复制；
// 记下生成时的方式和平台，之后再切换选项不影响已有结果的展示
const fields = ref(null)
const resultMode = ref(mode.value), resultPlatform = ref(platform.value)
const configured = ref(aiConfigured())
let controller

// 系统提示词：内置的从后端取来展示；用户改过的只存这台设备的浏览器里（按“方式/平台”各存一份），
// 发请求时只有改过的才带上，没改的仍用后端内置版本，这样内置提示词以后升级，没改过的人能直接用上新版
const PROMPT_STORE = 'workbench-rewrite-prompts'
const MAX_PROMPT = 20000
function restorePrompts() {
  try { const value = JSON.parse(localStorage.getItem(PROMPT_STORE)); return value && typeof value === 'object' ? value : {} } catch { return {} }
}
const defaultPrompts = ref({}), promptsFailed = ref(false), promptOpen = ref(false)
const promptOverrides = ref(restorePrompts())
watch(promptOverrides, value => { try { localStorage.setItem(PROMPT_STORE, JSON.stringify(value)) } catch {} }, { deep: true })
async function loadDefaultPrompts() {
  try {
    const response = await fetch('/api/rewrite/prompts')
    if (!response.ok) throw Error()
    const data = await response.json().catch(() => null)
    if (!data) throw Error()
    defaultPrompts.value = data.prompts || {}
    promptsFailed.value = false
  } catch { promptsFailed.value = true }
}

const modeInfo = computed(() => modes.find(m => m.id === mode.value))
const platformInfo = computed(() => platforms.find(p => p.id === platform.value))
// 改写、想法出稿都要选目标平台，结果也按平台拆字段
const byPlatform = m => m === 'rewrite' || m === 'create'
const isCreate = computed(() => mode.value === 'create')
const createOptions = computed(() => createLevels.map((l, i) => ({ id: l.id, label: `${l.label} · 约 ${createSizes[platform.value]?.[i] ?? ''} 字` })))
const activeLengthModel = computed({
  get: () => platform.value === 'xiaohongshu' ? xhsLength.value : isCreate.value ? createLength.value : length.value,
  set(val) {
    if (platform.value === 'xiaohongshu') xhsLength.value = val
    else if (isCreate.value) createLength.value = val
    else length.value = val
  },
})
const activeLengthOptions = computed(() => {
  if (!byPlatform(mode.value)) return []
  if (platform.value === 'xiaohongshu') return xhsLevels
  if (isCreate.value) return createSizes[platform.value] ? createOptions.value : []
  return platformInfo.value?.lengths ? lengths : []
})

// 结果标题和笔记名：改写、想法出稿时用平台名（“小红书笔记”），其他方式用方式名
const resultLabel = computed(() => byPlatform(resultMode.value)
  ? (platforms.find(p => p.id === resultPlatform.value)?.label || '转写')
  : (modes.find(m => m.id === resultMode.value)?.label || '转写'))
const resultBrand = computed(() => byPlatform(resultMode.value)
  ? (platforms.find(p => p.id === resultPlatform.value)?.brand || '')
  : '')
const fieldLimits = computed(() => RESULT_FIELDS[resultPlatform.value] || {})
const finalText = () => fields.value ? composeRewriteResult(fields.value, resultPlatform.value) : output.value
// 想法出稿缺少用户才知道的经历、数据时，模型会留下【待补：…】；发出去之前必须补上
const pending = computed(() => busy.value ? [] : findPlaceholders(finalText()))
const resultLength = computed(() => charCount(fields.value ? fields.value.body : output.value))
const overLimit = computed(() => source.value.length > MAX_TEXT)

// 当前方式（改写时再加平台）对应的提示词
const promptKey = computed(() => byPlatform(mode.value) ? `${mode.value}:${platform.value}` : mode.value)
const promptLabel = computed(() => mode.value === 'rewrite' ? platformInfo.value.label : mode.value === 'create' ? `想法出稿 · ${platformInfo.value.label}` : modeInfo.value.label)
const defaultPrompt = computed(() => defaultPrompts.value[promptKey.value] || '')
const storedPrompt = computed(() => promptOverrides.value[promptKey.value])
const promptText = computed({
  get: () => typeof storedPrompt.value === 'string' ? storedPrompt.value : defaultPrompt.value,
  set(value) {
    const next = { ...promptOverrides.value }
    if (value === defaultPrompt.value) delete next[promptKey.value]; else next[promptKey.value] = value
    promptOverrides.value = next
  },
})
// 改过且不是空的才算“已自定义”；清空等于用内置的
const customized = computed(() => typeof storedPrompt.value === 'string' && !!storedPrompt.value.trim() && storedPrompt.value !== defaultPrompt.value)
const promptOver = computed(() => promptText.value.length > MAX_PROMPT)
const canStart = computed(() => source.value.trim() && !overLimit.value && !promptOver.value && !busy.value)
function resetPrompt() {
  const next = { ...promptOverrides.value }
  delete next[promptKey.value]
  promptOverrides.value = next
}

// 输入和选项自动记住，下次打开还在
watch([source, mode, platform, length, createLength, xhsLength], () => {
  try { localStorage.setItem(STORE, JSON.stringify({ source: source.value, mode: mode.value, platform: platform.value, length: length.value, createLength: createLength.value, xhsLength: xhsLength.value })) } catch {}
})

onMounted(() => {
  const handoff = takeRewriteHandoff()
  // 从“提取字幕”带过来的是一份现成的稿子，不是想法：想法出稿模式下切回改写
  if (handoff?.text) { if (mode.value === 'create') mode.value = 'rewrite'; source.value = handoff.text; title.value = handoff.title || ''; output.value = ''; fields.value = null; error.value = '' }
  configured.value = aiConfigured()
  loadDefaultPrompts()
  loadHistory()
})
watch(modelConfigRevision, () => { configured.value = aiConfigured() }) // 设置里保存后，提示条马上消失
onBeforeUnmount(() => controller?.abort())

async function generate() {
  const config = readAiConfig()
  configured.value = aiConfigured(config)
  if (!configured.value) { error.value = '还没有配置大模型接口，请先填写接口地址、API Key 和模型名称。'; return }
  error.value = ''; output.value = ''; fields.value = null; busy.value = true; statusNote.value = '连接模型中…'; createdWork.value = false
  resultMode.value = mode.value; resultPlatform.value = platform.value
  controller = new AbortController()
  const task = startIslandTask({ kind: 'rewrite', title: 'AI 改写', subtitle: '正在生成', detail: title.value, route: 'rewrite', cancel: () => controller?.abort() })
  try {
    const response = await fetch('/api/rewrite', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({
        config,
        text: source.value,
        title: title.value,
        mode: mode.value,
        platform: platform.value,
        length: platform.value === 'xiaohongshu' && byPlatform(mode.value) ? xhsLength.value : isCreate.value ? createLength.value : length.value,
        systemPrompt: customized.value ? storedPrompt.value : '',
      }),
    })
    if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || '转写失败，请稍后重试')
    const reader = response.body.getReader(), decoder = new TextDecoder()
    let pendingLine = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      pendingLine += decoder.decode(value, { stream: true })
      const lines = pendingLine.split('\n'); pendingLine = lines.pop()
      for (const line of lines) {
        if (!line.trim()) continue
        const event = JSON.parse(line)
        if (event.ping) {
          const msg = event.status === 'thinking' ? '模型思考中…' : '等待模型响应…'
          statusNote.value = msg
          task.update({ subtitle: msg })
        }
        if (event.delta) {
          output.value += event.delta
          statusNote.value = `已生成 ${output.value.length} 字`
          task.update({ subtitle: statusNote.value })
        }
        if (event.error) throw Error(event.error)
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') error.value = e.message
  } finally {
    controller?.signal.aborted ? task.close() : error.value ? task.fail(error.value) : output.value.trim() ? task.done(`已生成 ${output.value.length} 字`) : task.close()
    busy.value = false; statusNote.value = ''; controller = null
    if (!error.value && output.value.trim()) loadHistory()
    if (byPlatform(resultMode.value) && output.value.trim()) fields.value = parseRewriteResult(output.value, resultPlatform.value)
  }
}
function stop() { controller?.abort() }

// 历史记录：每次转写完成后，后端自动存一份（原稿、设置、结果），这里可以找回、恢复、删除
const historyItems = ref([]), historyOpen = ref(false), restoring = ref('')
async function loadHistory() {
  try {
    const response = await fetch('/api/rewrite/history')
    if (response.ok) historyItems.value = (await response.json().catch(() => null))?.items || []
  } catch {}
}
function openHistory() { historyOpen.value = true; loadHistory() }
const historyTime = value => new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value))
const platformName = id => platforms.find(p => p.id === id)?.label || ''
const itemLabel = item => item.mode === 'rewrite' ? platformName(item.platform) : item.mode === 'create' ? `想法出稿 · ${platformName(item.platform)}` : modes.find(m => m.id === item.mode)?.label || '转写'
const itemTitle = item => item.title || (item.sourceHead || '').replace(/\s+/g, ' ').trim().slice(0, 28) || '未命名'
function itemLength(item) {
  if (!item.lengthId || !byPlatform(item.mode)) return ''
  if (item.platform === 'xiaohongshu') return xhsLevels.find(l => l.id === item.lengthId)?.label.split(' · ')[0] || ''
  if (item.mode === 'create') return createLevels.find(l => l.id === item.lengthId)?.label || ''
  return lengths.find(l => l.id === item.lengthId)?.label || ''
}
async function restoreHistory(item) {
  if (busy.value) return
  if (source.value.trim() && !output.value.trim()) {
    try { await ElMessageBox.confirm('输入框里还有没转写的内容，恢复这条记录会替换掉它。', '恢复记录', { confirmButtonText: '恢复', cancelButtonText: '取消' }) } catch { return }
  }
  restoring.value = item.id
  try {
    const response = await fetch('/api/rewrite/history/' + encodeURIComponent(item.id))
    if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || '读取失败')
    const full = await response.json().catch(() => null)
    if (!full) throw Error('读取记录失败')
    const restoredMode = modes.some(m => m.id === full.mode) ? full.mode : 'rewrite'
    mode.value = restoredMode
    if (platforms.some(p => p.id === full.platform)) platform.value = full.platform
    if (byPlatform(restoredMode)) {
      if (full.platform === 'xiaohongshu') { if (xhsLevels.some(l => l.id === full.lengthId)) xhsLength.value = full.lengthId }
      else if (restoredMode === 'create') { if (createLevels.some(l => l.id === full.lengthId)) createLength.value = full.lengthId }
      else if (lengths.some(l => l.id === full.lengthId)) length.value = full.lengthId
    }
    source.value = full.source
    title.value = full.title || ''
    output.value = full.result
    resultMode.value = restoredMode
    resultPlatform.value = full.platform || 'douyin'
    fields.value = byPlatform(restoredMode) ? parseRewriteResult(full.result, resultPlatform.value) : null
    error.value = ''
    createdWork.value = false
    historyOpen.value = false
    ElMessage.success('已恢复')
    await nextTick()
    document.querySelector('.rw-output-pane')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  } catch (e) { ElMessage.error(e.message); loadHistory() } finally { restoring.value = '' }
}
async function removeItem(item) {
  try { await fetch('/api/rewrite/history/' + encodeURIComponent(item.id), { method: 'DELETE' }) } catch { ElMessage.error('删除失败') }
  loadHistory()
}
async function clearHistory() {
  try { await ElMessageBox.confirm('清空全部转写历史？已存成笔记的内容不受影响。', '清空历史', { confirmButtonText: '清空', cancelButtonText: '取消' }) } catch { return }
  try { await fetch('/api/rewrite/history', { method: 'DELETE' }) } catch { ElMessage.error('清空失败') }
  loadHistory()
}

// 转写方式：仿 iOS 的分段控件。方向键切换，选中的滑块带动画滑过去
const modeIndex = computed(() => Math.max(0, modes.findIndex(m => m.id === mode.value)))
function onModeKey(event) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
  if (!step || busy.value) return
  event.preventDefault()
  const group = event.currentTarget
  mode.value = modes[(modeIndex.value + step + modes.length) % modes.length].id
  nextTick(() => group.querySelector('[aria-checked="true"]')?.focus())
}
// 目标平台：方向键在 Logo 卡片间切换
function onPlatformKey(event) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
  if (!step || busy.value) return
  event.preventDefault()
  const idx = Math.max(0, platforms.findIndex(p => p.id === platform.value))
  platform.value = platforms[(idx + step + platforms.length) % platforms.length].id
  const group = event.currentTarget
  nextTick(() => group.querySelector('[aria-checked="true"]')?.focus())
}
// 在原稿框里按 Ctrl/⌘ + Enter 直接开始
const modKey = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘' : 'Ctrl'
function onSourceKey(event) {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); if (canStart.value) generate() }
}
function clearAll() { source.value = ''; title.value = ''; output.value = ''; fields.value = null; error.value = ''; createdWork.value = false }

const obsidianOpen = ref(false), obsidianTitle = ref(''), obsidianContent = ref('')
function openSaveObsidian() {
  if (!output.value) return
  const now = new Date().toLocaleString('zh-CN', { hour12: false })
  const noteTitle = (fields.value?.title || title.value || `${resultLabel.value}稿件`).trim().slice(0, 60)
  const plat = byPlatform(resultMode.value) ? platformName(resultPlatform.value) : ''
  const tags = ['创作稿件', plat].filter(Boolean)
  const parts = [
    '---',
    `title: "${noteTitle.replace(/"/g, '\\"')}"`,
    plat ? `platform: ${plat}` : null,
    `mode: ${resultLabel.value}`,
    `archived: ${now}`,
    `tags: [${tags.join(', ')}]`,
    '---',
    '',
    `# ${noteTitle}`,
    '',
  ].filter(v => v !== null)
  if (fields.value) {
    if (fields.value.summary) parts.push(`> ${fields.value.summary.trim()}`, '')
    parts.push(fields.value.body || output.value)
    if (fields.value.tags) parts.push('', fields.value.tags)
  } else {
    parts.push(output.value)
  }
  obsidianTitle.value = noteTitle
  obsidianContent.value = parts.join('\n').trim() + '\n'
  obsidianOpen.value = true
}

async function copy(text = finalText(), what = '') {
  try {
    await navigator.clipboard.writeText(text)
    const left = findPlaceholders(text).length
    if (left) ElMessage.warning(`已复制${what}，但还有 ${left} 处【待补】没有补，发布前请先补上`)
    else ElMessage.success(what ? `已复制${what}` : '已复制')
  } catch { ElMessage.error('复制失败') }
}
const escapeHtml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
async function saveNote() {
  saving.value = true
  try {
    const id = crypto.randomUUID()
    const label = resultLabel.value
    const text = finalText()
    const name = (fields.value?.title || title.value || text.split('\n')[0] || '稿子').replace(/#\S+/g, '').trim().slice(0, 30)
    const from = resultMode.value === 'create' ? '想法出稿' : title.value ? `来源：${title.value}` : '来源：手动输入'
    const metaText = `${label} · ${from}`
    const paragraphs = text.split('\n').filter(p => p.trim())
    const html = `<p><em>${escapeHtml(metaText)}</em></p>` + paragraphs.map(p => `<p>${escapeHtml(p)}</p>`).join('')
    const response = await fetch('/api/notes/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, title: `${label} · ${name}`, category: '转写稿', content: [metaText, ...paragraphs].join('\n'), contentHtml: html }) })
    if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || '保存失败')
    const left = findPlaceholders(text).length
    if (left) ElMessage.warning(`已存为每日笔记（转写稿分类），但还有 ${left} 处【待补】没有补`)
    else ElMessage.success('已存为每日笔记（转写稿分类）')
  } catch (e) { ElMessage.error(e.message) } finally { saving.value = false }
}

function parseWorkTags(raw) {
  return [...new Set(
    String(raw || '')
      .split(/[\s,，\n]+/)
      .map(t => t.trim().replace(/^#+/, '').slice(0, 40))
      .filter(Boolean)
  )].slice(0, 10)
}
async function createWork() {
  if (!output.value.trim()) return
  creatingWork.value = true
  try {
    const kind = byPlatform(resultMode.value)
      ? (resultPlatform.value === 'xiaohongshu' ? 'note' : resultPlatform.value === 'wechat' ? 'article' : 'video')
      : 'article'
    const description = (fields.value?.body ?? output.value).trim().slice(0, 20000)
    if (!description) throw Error('正文不能为空')
    const fallbackTitle = (title.value || description.split('\n').find(l => l.trim()) || `${resultLabel.value}作品`).replace(/#\S+/g, '').trim()
    const workTitle = (fields.value?.title?.trim() || fallbackTitle).slice(0, 1000) || `${resultLabel.value}作品`
    const tags = parseWorkTags(fields.value?.tags || '')
    const response = await fetch('/api/publisher/works', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ draft: true, kind, title: workTitle, description, tags, assets: [] }),
    })
    if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || '创建作品失败')
    createdWork.value = true
    const left = findPlaceholders(finalText()).length
    if (left) ElMessage.warning(`已创建作品并添加到「我的作品」，但还有 ${left} 处【待补】未填`)
    else ElMessage.success('已创建作品并添加到「我的作品」')
  } catch (e) {
    ElMessage.error(e.message || '创建作品失败')
  } finally {
    creatingWork.value = false
  }
}
</script>

<template>
  <section class="file-tools-page rewrite-page" aria-label="稿子转写">
    <div v-if="!configured" class="rewrite-banner" role="status">
      <IconInfoCircle :size="18" aria-hidden="true" />
      <p><strong>还没有配置大模型接口</strong>在“设置 → 模型配置”里填写 OpenAI 协议的接口地址、API Key 和模型名称。Key 只保存在这台设备的浏览器里。</p>
      <el-button size="small" type="primary" @click="openSettings('models', 'chat')"><IconSettings :size="15" aria-hidden="true" />去配置</el-button>
    </div>

    <!-- 顶部栏：模式切换 + 全局操作（系统提示词、历史记录） -->
    <header class="rw-topbar">
      <div class="rw-mode-group">
        <div class="rewrite-segment" role="radiogroup" aria-label="转写方式" :style="{ '--count': modes.length, '--index': modeIndex }" @keydown="onModeKey">
          <button
            v-for="m in modes" :key="m.id" type="button" role="radio"
            class="rewrite-segment-item" :class="{ 'is-active': mode === m.id }"
            :aria-checked="mode === m.id" :tabindex="mode === m.id ? 0 : -1"
            :disabled="busy" @click="mode = m.id"
          >{{ m.label }}</button>
        </div>
        <p class="rw-mode-hint">{{ modeInfo.hint }}</p>
      </div>
      <div class="rw-top-actions">
        <el-button text class="rw-util-btn" :class="{ 'is-custom': customized }" @click="promptOpen = true">
          <IconFileText :size="16" aria-hidden="true" />系统提示词
          <span v-if="customized" class="rw-custom-dot" aria-label="已自定义" />
        </el-button>
        <el-button text class="rw-util-btn" @click="openHistory">
          <IconHistory :size="16" aria-hidden="true" />历史记录
          <span v-if="historyItems.length" class="rewrite-history-count">{{ historyItems.length }}</span>
        </el-button>
      </div>
    </header>

    <!-- 目标平台与篇幅控制条（平台使用真实 Logo 卡片选择，无下拉框） -->
    <section v-if="byPlatform(mode)" class="rw-platform-bar" aria-label="目标平台与篇幅设置">
      <div class="rw-platform-grid" role="radiogroup" aria-label="目标平台" @keydown="onPlatformKey">
        <button
          v-for="p in platforms" :key="p.id" type="button" role="radio"
          class="rw-platform-card" :class="{ 'is-selected': platform === p.id }"
          :aria-checked="platform === p.id" :tabindex="platform === p.id ? 0 : -1"
          :disabled="busy" @click="platform = p.id"
        >
          <PlatformIcon :platform="p.brand" :size="30" />
          <div class="rw-platform-copy">
            <strong>{{ p.label }}</strong>
            <small>{{ p.brief }}</small>
          </div>
          <i v-if="platform === p.id" class="rw-platform-check" aria-hidden="true"><IconCheck :size="12" /></i>
        </button>
      </div>
      <div class="rw-platform-sub">
        <p class="rw-platform-hint">
          {{ platformInfo.hint }}
          <span v-if="mode === 'rewrite' && platform === 'xiaohongshu' && xhsLength === 'short'" class="rw-short-warn">（简短档仅保留最核心一点）</span>
        </p>
        <div v-if="activeLengthOptions.length" class="rw-length-row">
          <span class="rw-length-label">篇幅</span>
          <el-radio-group v-model="activeLengthModel" size="small" :disabled="busy" aria-label="篇幅">
            <el-radio-button v-for="l in activeLengthOptions" :key="l.id" :value="l.id">{{ l.label }}</el-radio-button>
          </el-radio-group>
        </div>
      </div>
    </section>

    <!-- 双栏工作区：左输入 / 右输出 -->
    <div class="rw-workspace">
      <section class="rw-pane rw-input-pane" aria-labelledby="rewrite-source">
        <div class="rw-pane-head">
          <div class="rw-pane-title">
            <h2 id="rewrite-source">{{ isCreate ? '想法 / 主题' : '原稿' }}</h2>
            <span v-if="title && !isCreate" class="rw-source-tag" :title="title">{{ title }}</span>
          </div>
          <div class="rw-pane-tools">
            <span class="rewrite-count" :class="{ 'is-over': overLimit }" aria-live="polite">{{ source.length }} / {{ MAX_TEXT }} 字</span>
            <el-button v-if="source" text size="small" :disabled="busy" @click="clearAll"><IconTrash :size="14" aria-hidden="true" />清空</el-button>
          </div>
        </div>

        <el-input
          v-model="source" type="textarea" resize="none" :disabled="busy"
          :aria-label="isCreate ? '想法或主题' : '原稿'" class="rw-source-input" @keydown="onSourceKey"
          :placeholder="isCreate ? '写下你的想法或主题，越具体越好，例如：加班后刷手机突然想换城市生活，附上自己的真实顾虑或经历。' : '粘贴要转写的稿子；也可以在“自媒体解析”或资料库里对视频“提取字幕”后带到这里。'"
        />

        <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon class="rw-error" />

        <div class="rw-pane-foot">
          <span class="rw-shortcut">{{ busy ? '可随时点击右侧按钮停止' : `${modKey} + Enter 快速开始` }}</span>
          <el-button v-if="!busy" type="primary" class="rw-submit" :disabled="!canStart" @click="generate">
            <IconWand :size="16" aria-hidden="true" />{{ isCreate ? (output ? '重新写稿' : '开始写稿') : (output ? '重新转写' : '开始转写') }}
          </el-button>
          <el-button v-else class="rw-submit" @click="stop"><IconPlayerStop :size="16" aria-hidden="true" />停止生成</el-button>
        </div>
      </section>

      <section class="rw-pane rw-output-pane" aria-labelledby="rewrite-output">
        <div class="rw-pane-head">
          <div class="rw-pane-title">
            <PlatformIcon v-if="output || busy ? resultBrand : (byPlatform(mode) ? platformInfo.brand : '')" :platform="output || busy ? resultBrand : (byPlatform(mode) ? platformInfo.brand : '')" :size="22" />
            <h2 id="rewrite-output">{{ output || busy ? `${resultLabel}结果` : (byPlatform(mode) ? `${platformInfo.label}预览` : `${modeInfo.label}结果`) }}</h2>
            <span v-if="busy || (output && !fields)" class="rw-status-pill" :class="{ 'is-busy': busy }" role="status">
              {{ busy ? (statusNote || '正在生成…') : `${resultLength} 字` }}
            </span>
          </div>
          <div v-if="output || busy" class="rw-pane-tools">
            <el-button size="small" :disabled="busy || !output" @click="copy()"><IconCopy :size="14" aria-hidden="true" />{{ fields ? '复制全部' : '复制' }}</el-button>
            <el-button size="small" :disabled="busy || !output" @click="openSaveObsidian"><IconBook :size="14" aria-hidden="true" />Obsidian</el-button>
            <el-button size="small" :loading="saving" :disabled="busy || !output" @click="saveNote"><IconNotebook :size="14" aria-hidden="true" />存为笔记</el-button>
            <el-button size="small" type="primary" :loading="creatingWork" :disabled="busy || !output" @click="createWork"><IconFolderPlus :size="14" aria-hidden="true" />创建作品</el-button>
          </div>
        </div>

        <template v-if="output || busy">
          <el-alert v-if="pending.length" class="rw-pending" type="warning" :closable="false" show-icon :title="`稿子里有 ${pending.length} 处【待补】，请补充真实内容后再发布`">
            <ul class="rw-pending-list">
              <li v-for="(item, index) in pending" :key="index">{{ item }}</li>
            </ul>
          </el-alert>

          <div v-if="fields" class="rw-fields">
            <div class="rw-field">
              <div class="rw-field-head">
                <label for="rewrite-title">标题</label>
                <span class="rewrite-count" :class="{ 'is-over': charCount(fields.title) > fieldLimits.title }">{{ charCount(fields.title) }} / {{ fieldLimits.title }}</span>
                <el-button text size="small" :disabled="!fields.title" @click="copy(fields.title, '标题')"><IconCopy :size="14" aria-hidden="true" />复制</el-button>
              </div>
              <el-input id="rewrite-title" v-model="fields.title" placeholder="模型没有给出标题，可以在这里填写" />
            </div>
            <div v-if="fieldLimits.summary" class="rw-field">
              <div class="rw-field-head">
                <label for="rewrite-summary">摘要</label>
                <span class="rewrite-count" :class="{ 'is-over': charCount(fields.summary) > fieldLimits.summary }">{{ charCount(fields.summary) }} / {{ fieldLimits.summary }}</span>
                <el-button text size="small" :disabled="!fields.summary" @click="copy(fields.summary, '摘要')"><IconCopy :size="14" aria-hidden="true" />复制</el-button>
              </div>
              <el-input id="rewrite-summary" v-model="fields.summary" type="textarea" :autosize="{ minRows: 2, maxRows: 4 }" />
            </div>
            <div class="rw-field rw-field-grow">
              <div class="rw-field-head">
                <label for="rewrite-body">正文</label>
                <span class="rewrite-count" :class="{ 'is-over': fieldLimits.body && resultLength > fieldLimits.body }">{{ resultLength }}{{ fieldLimits.body ? ` / ${fieldLimits.body}` : ' 字' }}</span>
                <el-button text size="small" :disabled="!fields.body" @click="copy(fields.body, '正文')"><IconCopy :size="14" aria-hidden="true" />复制</el-button>
              </div>
              <el-input id="rewrite-body" v-model="fields.body" type="textarea" resize="none" class="rw-body-input" />
            </div>
            <div v-if="fieldLimits.tags" class="rw-field">
              <div class="rw-field-head">
                <label for="rewrite-tags">话题</label>
                <span class="rewrite-count">{{ fields.tags ? fields.tags.split(/\s+/).filter(Boolean).length : 0 }} 个</span>
                <el-button text size="small" :disabled="!fields.tags" @click="copy(fields.tags, '话题')"><IconCopy :size="14" aria-hidden="true" />复制</el-button>
              </div>
              <el-input id="rewrite-tags" v-model="fields.tags" placeholder="#话题 #话题" />
            </div>
          </div>

          <el-input v-else v-model="output" type="textarea" resize="none" :readonly="busy" aria-label="转写结果" class="rw-output-raw" />

          <p class="rw-output-note">
            <span>结果可直接编辑；由 AI 生成，发布前请核对事实。</span>
            <el-button v-if="createdWork" text size="small" type="primary" @click="router.push({ name: 'media-works' })">前往「我的作品」查看</el-button>
          </p>
        </template>

        <div v-else class="rw-empty">
          <PlatformIcon v-if="byPlatform(mode)" :platform="platformInfo.brand" :size="44" />
          <IconWand v-else :size="36" stroke-width="1.4" class="rw-empty-icon" />
          <strong>{{ byPlatform(mode) ? `准备生成${platformInfo.label}` : `准备${modeInfo.label}` }}</strong>
          <p>{{ byPlatform(mode) ? platformInfo.formatHint : modeInfo.hint }}</p>
        </div>
      </section>
    </div>

    <AppDialog v-model="historyOpen" title="历史记录" description="每次转写完成后自动保存，最多保留最近 100 条" :width="720">
      <el-empty v-if="!historyItems.length" description="还没有记录，转写完成后会自动出现在这里" />
      <ul v-else class="rewrite-history-list">
        <li v-for="item in historyItems" :key="item.id" class="rewrite-history-item">
          <button type="button" class="rewrite-history-main" :disabled="busy || restoring === item.id" :aria-label="`恢复：${itemTitle(item)}`" @click="restoreHistory(item)">
            <strong>{{ itemTitle(item) }}</strong>
            <span class="rewrite-history-meta">
              {{ historyTime(item.created) }} · {{ itemLabel(item) }}<template v-if="itemLength(item)"> · {{ itemLength(item) }}</template>
              <el-tag v-if="item.custom" size="small" type="warning" disable-transitions>自定义提示词</el-tag>
            </span>
            <span class="rewrite-history-preview">{{ item.preview }}</span>
          </button>
          <el-button text class="rewrite-history-remove" aria-label="删除这条记录" @click="removeItem(item)"><IconTrash :size="16" aria-hidden="true" /></el-button>
        </li>
      </ul>
      <template #footer>
        <div class="rewrite-prompt-foot">
          <span class="rewrite-count">共 {{ historyItems.length }} 条</span>
          <el-button text :disabled="!historyItems.length" @click="clearHistory"><IconTrash :size="14" aria-hidden="true" />清空</el-button>
          <el-button type="primary" @click="historyOpen = false">完成</el-button>
        </div>
      </template>
    </AppDialog>

    <AppDialog v-model="promptOpen" title="系统提示词" :description="`${promptLabel} · ${customized ? '已自定义' : '内置'}`" :width="760">
      <el-alert v-if="promptsFailed && !promptText" type="warning" :closable="false" show-icon title="读不到内置提示词" class="rewrite-prompt-alert">
        <p class="file-tools-note">本机后端没有响应。转写仍会使用内置提示词，只是这里暂时无法显示和编辑。</p>
        <el-button size="small" @click="loadDefaultPrompts">重试</el-button>
      </el-alert>
      <p class="file-tools-note rewrite-prompt-note">
        提示词决定模型怎么处理稿子。篇幅和{{ isCreate ? '想法' : '原稿' }}会另外放进用户消息，不用写在这里。修改只保存在这台设备的浏览器里，每种方式、平台各存一份；清空或点“恢复默认”就回到内置版本。
      </p>
      <p v-if="byPlatform(mode) && (platform === 'xiaohongshu' || platform === 'wechat')" class="file-tools-note rewrite-prompt-note">
        这个平台的结果会按“标题：”“摘要：”“话题”拆成可以分别编辑、复制的字段，修改时请保留“输出格式”一节，否则只会显示成一整段。
      </p>
      <el-input v-model="promptText" type="textarea" :autosize="{ minRows: 12, maxRows: 22 }" :disabled="busy || (promptsFailed && !promptText)" aria-label="系统提示词" class="rewrite-prompt-input"
        placeholder="内置提示词加载中…" />
      <template #footer>
        <div class="rewrite-prompt-foot">
          <span class="rewrite-count" :class="{ 'is-over': promptOver }">{{ promptText.length }} / {{ MAX_PROMPT }} 字</span>
          <el-button text :disabled="!promptText" @click="copy(promptText, '提示词')"><IconCopy :size="14" aria-hidden="true" />复制</el-button>
          <el-button :disabled="busy || !customized && typeof storedPrompt !== 'string'" @click="resetPrompt"><IconRestore :size="15" aria-hidden="true" />恢复默认</el-button>
          <el-button type="primary" @click="promptOpen = false">完成</el-button>
        </div>
      </template>
    </AppDialog>

    <SaveToObsidianDialog v-model="obsidianOpen" :default-title="obsidianTitle" default-dir="创作稿件" :default-content="obsidianContent" storage-key="rewrite" />
  </section>
</template>

<style scoped>
.rewrite-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.rewrite-page .file-tools-note { font-size: 12px; }
.rewrite-banner {
  display: flex; align-items: center; gap: 12px; padding: 10px 14px;
  border-radius: var(--radius-control); background: var(--color-accent-soft); color: var(--color-accent);
}
.rewrite-banner p { flex: 1; min-width: 0; margin: 0; font-size: 12.5px; line-height: 1.7; color: var(--color-ink); }
.rewrite-banner strong { margin-right: 8px; font-weight: 600; }
.rewrite-banner svg { flex-shrink: 0; }
.rewrite-banner .el-button { flex-shrink: 0; margin: 0; }

/* 顶部模式栏与工具按钮 */
.rw-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
}
.rw-mode-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 14px;
  min-width: 0;
  flex: 1;
}
.rw-mode-hint {
  margin: 0;
  font-size: 12px;
  color: var(--color-muted);
  line-height: 1.6;
}
.rw-top-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.rw-util-btn {
  position: relative;
  margin: 0;
  padding-inline: 10px;
}
.rw-util-btn.is-custom { color: var(--color-accent); }
.rw-custom-dot {
  width: 6px; height: 6px; margin-left: 5px; border-radius: 50%;
  background: var(--el-color-warning);
}

/* 平台 Logo 卡条 + 篇幅栏 */
.rw-platform-bar {
  padding: 14px 16px;
  border: 1px solid var(--tools-line);
  border-radius: var(--radius-card);
  background: var(--color-surface);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.rw-platform-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.rw-platform-card {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1.5px solid var(--color-line-soft);
  background: transparent;
  color: var(--color-ink);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color var(--duration) var(--ease), background var(--duration) var(--ease), transform var(--duration) var(--ease);
}
.rw-platform-card:hover:not(:disabled) {
  border-color: var(--color-field-line);
  background: var(--color-sunken);
  opacity: 1;
}
.rw-platform-card.is-selected {
  border-color: var(--color-accent);
  background: var(--color-accent-softer);
}
.rw-platform-card:disabled { opacity: 0.6; cursor: not-allowed; }
.rw-platform-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
}
.rw-platform-copy strong {
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rw-platform-copy small {
  font-size: 11px;
  color: var(--color-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rw-platform-check {
  position: absolute;
  top: 7px;
  right: 7px;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--color-accent);
  color: #fff;
}
.rw-platform-sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding-top: 10px;
  border-top: 1px solid var(--tools-line);
}
.rw-platform-hint {
  margin: 0;
  font-size: 12px;
  color: var(--color-muted);
  line-height: 1.5;
}
.rw-short-warn { color: var(--color-warning); }
.rw-length-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.rw-length-label {
  font-size: 12px;
  color: var(--color-muted);
  font-weight: 500;
}

/* 双栏工作区 */
.rw-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 16px;
  align-items: stretch;
}
.rw-pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  min-height: 460px;
  padding: 18px 20px;
  border: 1px solid var(--tools-line);
  border-radius: var(--radius-card);
  background: var(--color-surface);
}
.rw-pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-height: 30px;
}
.rw-pane-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.rw-pane-title h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.rw-source-tag {
  max-width: 220px;
  padding: 2px 8px;
  border-radius: var(--radius-small);
  background: var(--color-sunken);
  font-size: 11.5px;
  color: var(--color-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rw-pane-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.rw-pane-tools .el-button { margin: 0; }
.rw-status-pill {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--color-sunken);
  font-size: 11.5px;
  color: var(--color-muted);
  font-variant-numeric: tabular-nums;
}
.rw-status-pill.is-busy {
  background: var(--color-accent-soft);
  color: var(--color-accent);
}

.rw-source-input,
.rw-output-raw {
  flex: 1;
  display: flex;
  min-height: 320px;
}
.rw-source-input :deep(.el-textarea__inner),
.rw-output-raw :deep(.el-textarea__inner),
.rw-body-input :deep(.el-textarea__inner) {
  flex: 1;
  height: 100%;
  line-height: 1.75;
}
.rw-error { margin: 0; }
.rw-pane-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 4px;
}
.rw-shortcut {
  font-size: 11.5px;
  color: var(--color-muted);
}
.rw-submit {
  min-width: 124px;
  height: 38px;
  margin: 0;
}

/* 输出字段与空态 */
.rw-pending { margin: 0; }
.rw-pending-list { margin: 4px 0 0; padding-left: 18px; font-size: 12.5px; line-height: 1.7; }
.rw-fields {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
}
.rw-field-grow {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 220px;
}
.rw-body-input {
  flex: 1;
  display: flex;
  min-height: 200px;
}
.rw-field-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 5px;
}
.rw-field-head label { font-size: 12.5px; font-weight: 600; margin-right: auto; }
.rw-field-head .el-button { margin: 0; padding-inline: 4px; }
.rw-output-note {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin: 0;
  font-size: 11.5px;
  color: var(--color-muted);
}
.rw-output-note .el-button { margin: 0; padding: 0 4px; height: auto; }
.rw-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 8px;
  padding: 32px 20px;
  border-radius: var(--radius-control);
  background: var(--color-sunken);
}
.rw-empty-icon { color: var(--color-accent); }
.rw-empty strong { font-size: 14px; font-weight: 600; color: var(--color-ink); }
.rw-empty p { margin: 0; max-width: 300px; font-size: 12.5px; line-height: 1.6; color: var(--color-muted); }

/* 历史弹窗 & 提示词弹窗 */
.rewrite-history-count {
  margin-left: 6px; min-width: 18px; padding: 0 5px; border-radius: 9px;
  background: var(--color-accent-soft); color: var(--color-accent);
  font-size: 11px; line-height: 18px; text-align: center; font-variant-numeric: tabular-nums;
}
.rewrite-history-list { list-style: none; margin: 0; padding: 0; max-height: min(60vh, 520px); overflow: auto; }
.rewrite-history-item { display: flex; align-items: center; gap: 8px; border-bottom: 1px solid var(--tools-line, rgba(0, 0, 0, 0.06)); }
.rewrite-history-item:last-child { border-bottom: 0; }
.rewrite-history-main { flex: 1; min-width: 0; display: grid; gap: 4px; padding: 12px 8px; border: 0; border-radius: var(--radius-control); background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; transition: background var(--duration) var(--ease); }
.rewrite-history-main:hover:not(:disabled) { background: var(--color-accent-soft); }
.rewrite-history-main:focus-visible { outline: 2px solid var(--color-focus); outline-offset: -2px; }
.rewrite-history-main:disabled { opacity: 0.6; cursor: progress; }
.rewrite-history-main strong { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rewrite-history-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; font-size: 12px; color: var(--el-text-color-secondary); }
.rewrite-history-preview { font-size: 12.5px; line-height: 1.6; color: var(--color-ink); opacity: 0.8; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.rewrite-history-remove { margin: 0; flex-shrink: 0; }
.rewrite-count { font-size: 12px; color: var(--color-muted); font-variant-numeric: tabular-nums; }
.rewrite-count.is-over { color: var(--el-color-danger); }

.rewrite-segment { position: relative; display: grid; grid-template-columns: repeat(var(--count), 1fr); width: min(100%, 420px); padding: 2px; border-radius: 11px; background: color-mix(in srgb, var(--color-ink) 8%, transparent); isolation: isolate; flex-shrink: 0; }
.rewrite-segment::before { content: ''; position: absolute; z-index: -1; top: 2px; bottom: 2px; left: 2px; width: calc((100% - 4px) / var(--count)); border-radius: 9px; background: var(--color-surface); box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.04), 0 1px 1px rgba(0, 0, 0, 0.06), 0 3px 8px rgba(0, 0, 0, 0.1); transform: translateX(calc(var(--index) * 100%)); transition: transform 320ms cubic-bezier(0.3, 0.9, 0.3, 1); }
.rewrite-segment-item { height: 32px; min-width: 0; padding: 0 8px; border: 0; border-radius: 9px; background: transparent; color: var(--el-text-color-secondary); font: inherit; font-size: 13px; font-weight: 500; white-space: nowrap; cursor: pointer; transition: color var(--duration) var(--ease), opacity var(--duration) var(--ease); }
.rewrite-segment-item.is-active { color: var(--color-ink); font-weight: 600; }
.rewrite-segment-item:not(.is-active):not(:disabled):hover { color: var(--color-ink); }
.rewrite-segment-item:focus-visible { outline: 2px solid var(--color-focus); outline-offset: -2px; }
.rewrite-segment-item:disabled { cursor: not-allowed; opacity: 0.55; }
@media (prefers-reduced-motion: reduce) { .rewrite-segment::before { transition: none; } }

.rewrite-prompt-note { margin: 0 0 10px; }
.rewrite-prompt-alert { margin: 0 0 12px; }
.rewrite-prompt-input :deep(textarea) { font-size: 12.5px; line-height: 1.75; }
.rewrite-prompt-foot { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
.rewrite-prompt-foot .rewrite-count { margin-right: auto; }
.rewrite-prompt-foot .el-button { margin: 0; }

@container (max-width: 960px) {
  .rw-platform-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rw-workspace { grid-template-columns: 1fr; }
  .rw-pane { min-height: 360px; }
}
@container (max-width: 540px) {
  .rw-platform-grid { grid-template-columns: 1fr; }
  .rw-shortcut { display: none; }
  .rewrite-banner { flex-wrap: wrap; }
  .rewrite-banner .el-button { margin-left: 30px; }
}
.rewrite-page :deep(.el-button) svg:not(:only-child) { margin-right: 4px; }
</style>

<style>
/* 深色主题里分段控件的滑块要比底槽亮，和 iOS 深色模式一致（主题属性在 html 上，所以不能用 scoped） */
:root[data-theme='night'] .rewrite-segment::before,
:root[data-theme='glass-night'] .rewrite-segment::before { background: color-mix(in srgb, var(--color-surface), #fff 16%); box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4); }
</style>
