<script setup>
// 稿子转写：把一段文字稿（视频转写结果、粘贴的文案）整理成文字稿、按目标平台改写或提炼要点；也可以只写一个想法或主题，直接出稿。
// 调用“设置 → 模型配置”里的 OpenAI 协议接口；请求经本机后端转发，结果流式显示，可编辑、复制、存为笔记。
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { IconWand, IconCopy, IconNotebook, IconPlayerStop, IconSettings, IconTrash, IconRestore, IconFileText, IconInfoCircle, IconHistory, IconBook } from '@tabler/icons-vue'
import AppDialog from '../components/AppDialog.vue'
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
  { id: 'create', label: '想法出稿', hint: '只写一个想法或主题（可以附上自己的经历和要点），按目标平台写成稿子。' },
  { id: 'rewrite', label: '按平台改写', hint: '保留观点和事实，按目标平台的写法重新表达。' },
  { id: 'clean', label: '整理文字稿', hint: '去口癖、纠错别字、加标点分段，不改原意。' },
  { id: 'outline', label: '提炼要点', hint: '一句话概括主题，再列出 3–7 条要点。' },
]
// 和后端 REWRITE_PLATFORMS 对应；lengths 为 false 的平台按平台字数上限写，不提供篇幅选项
const platforms = [
  { id: 'douyin', label: '抖音/快手口播', hint: '竖屏短视频口播：头一句抓人，节奏快，一条讲一个判断。', lengths: true },
  { id: 'shipinhao', label: '视频号口播', hint: '视频号口播：节奏稳，来龙去脉讲清楚，语气真诚。', lengths: true },
  { id: 'xiaohongshu', label: '小红书笔记', hint: '图文笔记：20 字内标题、正文（几十字配文到干货长文都行）和话题，正文不超过 1000 字。', lengths: true },
  { id: 'wechat', label: '公众号文章', hint: '公众号文章：标题、摘要、带小标题的完整正文，适合手机阅读。', lengths: true },
]
// 想法出稿的篇幅按平台给具体字数，和后端 CREATE_SIZES 对应；小红书按平台字数上限写，不提供档位
const createSizes = { douyin: [300, 600, 1000], shipinhao: [300, 600, 1000], wechat: [800, 1500, 3000] }
// 小红书的篇幅是一套绝对字数（改写和想法出稿都用），和后端 XHS_LENGTHS 对应：很多笔记只是几十字的配图文案
const xhsLevels = [{ id: 'short', label: '简短（约 50 字）' }, { id: 'medium', label: '标准（300–600 字）' }, { id: 'long', label: '长文（约 800 字）' }]
const createLevels = [{ id: 'short', label: '短' }, { id: 'medium', label: '中' }, { id: 'long', label: '长' }]
const styles = ['口语亲切', '专业干练', '幽默轻松', '故事叙述', '观点犀利']
const lengths = [{ id: 'same', label: '与原稿相当' }, { id: 'short', label: '精简一半' }, { id: 'long', label: '适当展开' }]

function restore() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {} } catch { return {} }
}
const saved = restore()
const source = ref(typeof saved.source === 'string' ? saved.source : '')
const title = ref('')
const mode = ref(modes.some(m => m.id === saved.mode) ? saved.mode : 'rewrite')
const platform = ref(platforms.some(p => p.id === saved.platform) ? saved.platform : 'douyin')
const style = ref(styles.includes(saved.style) ? saved.style : styles[0])
const length = ref(lengths.some(l => l.id === saved.length) ? saved.length : 'same')
const createLength = ref(createLevels.some(l => l.id === saved.createLength) ? saved.createLength : 'medium')
const xhsLength = ref(xhsLevels.some(l => l.id === saved.xhsLength) ? saved.xhsLength : 'medium')
const extra = ref(typeof saved.extra === 'string' ? saved.extra : '')
const output = ref(''), busy = ref(false), error = ref(''), saving = ref(false)
// 小红书、公众号的结果生成完后拆成字段（标题 / 摘要 / 正文 / 话题）分别编辑和复制；
// 记下生成时的方式和平台，之后再切换选项不影响已有结果的展示
const fields = ref(null)
const resultMode = ref(mode.value), resultPlatform = ref('douyin')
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
    defaultPrompts.value = (await response.json()).prompts || {}
    promptsFailed.value = false
  } catch { promptsFailed.value = true }
}

// 补充要求的示例按方式换，给的是这种方式下真正会写的要求
const extraExamples = {
  create: '例如：面向刚入职的年轻人；多举上班通勤、加班这类生活里的例子；开头先抛一个问题',
  rewrite: '例如：开头换成提问；去掉里面的广告和引导关注；“小林”这个称呼保持不变',
  clean: '例如：专业术语保持原样；说话人的口头禅“对吧”可以保留；按话题多分几段',
  outline: '例如：多列几条操作步骤；要点按重要程度排序；每条不超过 30 个字',
}
const extraPlaceholder = computed(() => extraExamples[mode.value] || extraExamples.rewrite)

const modeInfo = computed(() => modes.find(m => m.id === mode.value))
const platformInfo = computed(() => platforms.find(p => p.id === platform.value))
// 改写、想法出稿都要选目标平台和风格，结果也按平台拆字段
const byPlatform = m => m === 'rewrite' || m === 'create'
const isCreate = computed(() => mode.value === 'create')
const createOptions = computed(() => createLevels.map((l, i) => ({ id: l.id, label: `${l.label}（约 ${createSizes[platform.value]?.[i] ?? ''} 字）` })))
// 结果标题和笔记名：改写、想法出稿时用平台名（“小红书笔记”），其他方式用方式名
const resultLabel = computed(() => byPlatform(resultMode.value)
  ? platforms.find(p => p.id === resultPlatform.value).label
  : modes.find(m => m.id === resultMode.value).label)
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
watch([source, mode, platform, style, length, createLength, xhsLength, extra], () => {
  try { localStorage.setItem(STORE, JSON.stringify({ source: source.value, mode: mode.value, platform: platform.value, style: style.value, length: length.value, createLength: createLength.value, xhsLength: xhsLength.value, extra: extra.value })) } catch {}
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
  error.value = ''; output.value = ''; fields.value = null; busy.value = true
  resultMode.value = mode.value; resultPlatform.value = platform.value
  controller = new AbortController()
  const task = startIslandTask({ kind: 'rewrite', title: 'AI 改写', subtitle: '正在生成', detail: title.value, route: 'rewrite', cancel: () => controller?.abort() })
  try {
    const response = await fetch('/api/rewrite', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({ config, text: source.value, title: title.value, mode: mode.value, platform: platform.value, style: style.value, length: platform.value === 'xiaohongshu' && byPlatform(mode.value) ? xhsLength.value : isCreate.value ? createLength.value : length.value, extra: extra.value, systemPrompt: customized.value ? storedPrompt.value : '' }),
    })
    if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || '转写失败，请稍后重试')
    const reader = response.body.getReader(), decoder = new TextDecoder()
    let pending = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      pending += decoder.decode(value, { stream: true })
      const lines = pending.split('\n'); pending = lines.pop()
      for (const line of lines) {
        if (!line.trim()) continue
        const event = JSON.parse(line)
        if (event.delta) { output.value += event.delta; task.update({ subtitle: `已生成 ${output.value.length} 字` }) }
        if (event.error) throw Error(event.error)
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') error.value = e.message
  } finally {
    controller?.signal.aborted ? task.close() : error.value ? task.fail(error.value) : output.value.trim() ? task.done(`已生成 ${output.value.length} 字`) : task.close()
    busy.value = false; controller = null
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
    if (response.ok) historyItems.value = (await response.json()).items || []
  } catch {}
}
function openHistory() { historyOpen.value = true; loadHistory() }
const historyTime = value => new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value))
const platformName = id => platforms.find(p => p.id === id)?.label || ''
const itemLabel = item => item.mode === 'rewrite' ? platformName(item.platform) : item.mode === 'create' ? `想法出稿 · ${platformName(item.platform)}` : modes.find(m => m.id === item.mode)?.label || '转写'
const itemTitle = item => item.title || (item.sourceHead || '').replace(/\s+/g, ' ').trim().slice(0, 28) || '未命名'
function itemLength(item) {
  if (!item.lengthId || !byPlatform(item.mode)) return ''
  if (item.platform === 'xiaohongshu') return xhsLevels.find(l => l.id === item.lengthId)?.label.split('（')[0] || ''
  if (item.mode === 'create') return createLevels.find(l => l.id === item.lengthId)?.label || ''
  return lengths.find(l => l.id === item.lengthId)?.label || ''
}
async function restoreHistory(item) {
  if (busy.value) return
  // 输入框里有还没转写的内容时先确认，已经转写过的内容在历史里都有，不用确认
  if (source.value.trim() && !output.value.trim()) {
    try { await ElMessageBox.confirm('输入框里还有没转写的内容，恢复这条记录会替换掉它。', '恢复记录', { confirmButtonText: '恢复', cancelButtonText: '取消' }) } catch { return }
  }
  restoring.value = item.id
  try {
    const response = await fetch('/api/rewrite/history/' + encodeURIComponent(item.id))
    if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || '读取失败')
    const full = await response.json()
    const restoredMode = modes.some(m => m.id === full.mode) ? full.mode : 'rewrite'
    mode.value = restoredMode
    if (platforms.some(p => p.id === full.platform)) platform.value = full.platform
    if (styles.includes(full.style)) style.value = full.style
    if (byPlatform(restoredMode)) {
      if (full.platform === 'xiaohongshu') { if (xhsLevels.some(l => l.id === full.lengthId)) xhsLength.value = full.lengthId }
      else if (restoredMode === 'create') { if (createLevels.some(l => l.id === full.lengthId)) createLength.value = full.lengthId }
      else if (lengths.some(l => l.id === full.lengthId)) length.value = full.lengthId
    }
    extra.value = full.extra || ''
    source.value = full.source
    title.value = full.title || ''
    output.value = full.result
    resultMode.value = restoredMode
    resultPlatform.value = full.platform || 'douyin'
    fields.value = byPlatform(restoredMode) ? parseRewriteResult(full.result, resultPlatform.value) : null
    error.value = ''
    historyOpen.value = false
    ElMessage.success('已恢复')
    await nextTick()
    document.querySelector('.rewrite-result')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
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

// 转写方式：仿 iOS 的分段控件。方向键切换，选中的白色滑块带动画滑过去
const modeIndex = computed(() => Math.max(0, modes.findIndex(m => m.id === mode.value)))
function onModeKey(event) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
  if (!step || busy.value) return
  event.preventDefault()
  const group = event.currentTarget
  mode.value = modes[(modeIndex.value + step + modes.length) % modes.length].id
  nextTick(() => group.querySelector('[aria-checked="true"]')?.focus())
}
// 在原稿框里按 Ctrl/⌘ + Enter 直接开始，不用再去点按钮
const modKey = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘' : 'Ctrl'
function onSourceKey(event) {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); if (canStart.value) generate() }
}
function clearAll() { source.value = ''; title.value = ''; output.value = ''; fields.value = null; error.value = '' }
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
    // 笔记开头一行说明来源，方便以后知道这份稿子是从哪来的
    const from = resultMode.value === 'create' ? '想法出稿' : title.value ? `来源：${title.value}` : '来源：手动输入'
    const metaText = `${label} · ${from}`
    const paragraphs = text.split('\n').filter(p => p.trim())
    const html = `<p><em>${escapeHtml(metaText)}</em></p>` + paragraphs.map(p => `<p>${escapeHtml(p)}</p>`).join('')
    // 笔记同时存纯文字（content）和富文本（contentHtml）；只写 HTML 到 content 会让编辑器把标签原样显示出来。归到“转写稿”分类，不和日常笔记混在一起
    const response = await fetch('/api/notes/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, title: `${label} · ${name}`, category: '转写稿', content: [metaText, ...paragraphs].join('\n'), contentHtml: html }) })
    if (!response.ok) throw Error((await response.json().catch(() => ({}))).error || '保存失败')
    const left = findPlaceholders(text).length
    if (left) ElMessage.warning(`已存为每日笔记（转写稿分类），但还有 ${left} 处【待补】没有补`)
    else ElMessage.success('已存为每日笔记（转写稿分类）')
  } catch (e) { ElMessage.error(e.message) } finally { saving.value = false }
}
</script>

<template>
  <section class="file-tools-page rewrite-page" aria-label="稿子转写">
    <div v-if="!configured" class="rewrite-banner" role="status">
      <IconInfoCircle :size="18" aria-hidden="true" />
      <p><strong>还没有配置大模型接口</strong>在“设置 → 模型配置”里填写 OpenAI 协议的接口地址、API Key 和模型名称。Key 只保存在这台设备的浏览器里。</p>
      <el-button size="small" type="primary" @click="openSettings('models', 'chat')"><IconSettings :size="15" aria-hidden="true" />去配置</el-button>
    </div>

    <div class="rewrite-modebar">
      <div class="rewrite-segment" role="radiogroup" aria-label="转写方式" :style="{ '--count': modes.length, '--index': modeIndex }" @keydown="onModeKey">
        <button v-for="m in modes" :key="m.id" type="button" role="radio" class="rewrite-segment-item" :class="{ 'is-active': mode === m.id }"
          :aria-checked="mode === m.id" :tabindex="mode === m.id ? 0 : -1" :disabled="busy" @click="mode = m.id">{{ m.label }}</button>
      </div>
      <p class="rewrite-mode-hint">{{ modeInfo.hint }}</p>
      <el-button text class="rewrite-history-btn" @click="openHistory"><IconHistory :size="16" aria-hidden="true" />历史记录<span v-if="historyItems.length" class="rewrite-history-count">{{ historyItems.length }}</span></el-button>
    </div>

    <div class="file-tools-layout">
      <section class="file-tools-input rewrite-source" aria-labelledby="rewrite-source">
        <div class="file-tools-section-title">
          <h2 id="rewrite-source">{{ isCreate ? '想法 / 主题' : '原稿' }}</h2>
          <span class="rewrite-count" :class="{ 'is-over': overLimit }" aria-live="polite">{{ source.length }} / {{ MAX_TEXT }} 字</span>
        </div>
        <el-input v-model="source" type="textarea" resize="none" :disabled="busy" :aria-label="isCreate ? '想法或主题' : '原稿'" class="rewrite-source-input" @keydown="onSourceKey"
          :placeholder="isCreate ? '写下你的想法或主题，越具体越好，例如：想聊聊为什么人越忙越容易失眠，主要面向 25–35 岁的上班族。可以附上自己的经历、数据和想强调的要点。' : '粘贴要转写的稿子；也可以在“自媒体解析”或资料库里先对视频“提取字幕”，再点“转写成稿子”带到这里。'" />
        <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon class="rewrite-error" />
        <div class="rewrite-source-foot">
          <div class="rewrite-source-meta">
            <el-button v-if="source" text :disabled="busy" @click="clearAll"><IconTrash :size="15" aria-hidden="true" />清空</el-button>
            <span v-if="title && !isCreate" class="rewrite-source-from" :title="title">来源：{{ title }}</span>
          </div>
          <span v-if="!busy" class="rewrite-shortcut">{{ modKey }} + Enter</span>
          <el-button v-if="!busy" type="primary" class="rewrite-submit" :disabled="!canStart" @click="generate">
            <IconWand :size="16" aria-hidden="true" />{{ isCreate ? (output ? '重新写稿' : '开始写稿') : (output ? '重新转写' : '开始转写') }}
          </el-button>
          <el-button v-else class="rewrite-submit" @click="stop"><IconPlayerStop :size="16" aria-hidden="true" />停止</el-button>
        </div>
      </section>

      <section class="file-tools-options" aria-labelledby="rewrite-settings">
        <div class="rewrite-settings-head">
          <h2 id="rewrite-settings">转写设置</h2>
          <button type="button" class="rewrite-prompt-trigger" :class="{ 'is-custom': customized }" :title="customized ? '系统提示词（已自定义）' : '系统提示词'" :aria-label="customized ? '系统提示词（已自定义）' : '系统提示词'" @click="promptOpen = true">
            <IconFileText :size="18" aria-hidden="true" />
          </button>
        </div>
        <el-form label-position="top" :disabled="busy" @submit.prevent="generate">
          <el-form-item v-if="byPlatform(mode)" label="目标平台">
            <el-select v-model="platform" aria-label="目标平台">
              <el-option v-for="p in platforms" :key="p.id" :label="p.label" :value="p.id" />
            </el-select>
            <p class="file-tools-note rewrite-hint">{{ platformInfo.hint }}</p>
          </el-form-item>
          <div v-if="byPlatform(mode)" class="rewrite-pair">
            <el-form-item label="风格">
              <el-select v-model="style" aria-label="风格">
                <el-option v-for="s in styles" :key="s" :label="s" :value="s" />
              </el-select>
            </el-form-item>
            <el-form-item v-if="mode === 'rewrite' && platformInfo.lengths && platform !== 'xiaohongshu'" label="篇幅">
              <el-select v-model="length" aria-label="篇幅">
                <el-option v-for="l in lengths" :key="l.id" :label="l.label" :value="l.id" />
              </el-select>
            </el-form-item>
            <el-form-item v-if="byPlatform(mode) && platform === 'xiaohongshu'" label="篇幅">
              <el-select v-model="xhsLength" aria-label="篇幅">
                <el-option v-for="l in xhsLevels" :key="l.id" :label="l.label" :value="l.id" />
              </el-select>
            </el-form-item>
            <el-form-item v-if="isCreate && createSizes[platform]" label="篇幅">
              <el-select v-model="createLength" aria-label="篇幅">
                <el-option v-for="l in createOptions" :key="l.id" :label="l.label" :value="l.id" />
              </el-select>
            </el-form-item>
          </div>
          <p v-if="mode === 'rewrite' && platform === 'xiaohongshu' && xhsLength === 'short'" class="file-tools-note rewrite-hint rewrite-short-note">简短档会把原稿压成一个最核心的点，其余内容都会舍弃；想保留更多请选标准或长文。</p>
          <el-form-item label="补充要求（可选）">
            <el-input v-model="extra" type="textarea" :rows="3" maxlength="500" show-word-limit :placeholder="extraPlaceholder" />
          </el-form-item>
        </el-form>
        <p v-if="!byPlatform(mode)" class="file-tools-note rewrite-hint rewrite-plain-note">{{ mode === 'clean' ? '整理文字稿会保留全部内容，所以没有风格和篇幅可选。' : '提炼要点按原文顺序列出，条数由内容决定，所以没有风格和篇幅可选。' }}</p>
      </section>
    </div>

    <AppDialog v-model="historyOpen" title="历史记录" description="每次转写完成后自动保存，最多保留最近 100 条" :width="720">
      <el-empty v-if="!historyItems.length" description="还没有记录，转写完成后会自动出现在这里" />
      <ul v-else class="rewrite-history-list">
        <li v-for="item in historyItems" :key="item.id" class="rewrite-history-item">
          <button type="button" class="rewrite-history-main" :disabled="busy || restoring === item.id" :aria-label="`恢复：${itemTitle(item)}`" @click="restoreHistory(item)">
            <strong>{{ itemTitle(item) }}</strong>
            <span class="rewrite-history-meta">
              {{ historyTime(item.created) }} · {{ itemLabel(item) }}<template v-if="item.style"> · {{ item.style }}</template><template v-if="itemLength(item)"> · {{ itemLength(item) }}</template>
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
        提示词决定模型怎么处理稿子。风格、篇幅、补充要求和{{ isCreate ? '想法' : '原稿' }}会另外放进用户消息，不用写在这里。修改只保存在这台设备的浏览器里，每种方式、平台各存一份；清空或点“恢复默认”就回到内置版本。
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

    <Transition name="file-tools-result">
      <section v-if="output || busy" class="file-tools-input rewrite-result" aria-labelledby="rewrite-output">
        <div class="file-tools-section-title">
          <h2 id="rewrite-output">{{ resultLabel }}结果</h2>
          <div class="rewrite-result-tools">
            <span class="rewrite-count" role="status">{{ busy ? '生成中…' : fields ? '' : `${resultLength} 字` }}</span>
            <el-button size="small" :disabled="busy || !output" @click="copy()"><IconCopy :size="14" aria-hidden="true" />{{ fields ? '复制全部' : '复制' }}</el-button>
            <el-button size="small" :disabled="busy || !output" @click="openSaveObsidian"><IconBook :size="14" aria-hidden="true" />存入 Obsidian</el-button>
            <el-button size="small" type="primary" :loading="saving" :disabled="busy || !output" @click="saveNote"><IconNotebook :size="14" aria-hidden="true" />存为笔记</el-button>
          </div>
        </div>
        <el-alert v-if="pending.length" class="rewrite-pending" type="warning" :closable="false" show-icon :title="`稿子里有 ${pending.length} 处【待补】，需要你补充真实内容后再发布`">
          <ul class="rewrite-pending-list">
            <li v-for="(item, index) in pending" :key="index">{{ item }}</li>
          </ul>
          <p class="file-tools-note">这些地方需要只有你才知道的经历或数据，模型没有编造。直接在下面的稿子里搜索“【待补”找到位置，改成你的内容。</p>
        </el-alert>
        <div v-if="fields" class="rewrite-fields">
          <div class="rewrite-field">
            <div class="rewrite-field-head">
              <label for="rewrite-title">标题</label>
              <span class="rewrite-count" :class="{ 'is-over': charCount(fields.title) > fieldLimits.title }">{{ charCount(fields.title) }} / {{ fieldLimits.title }}</span>
              <el-button text size="small" :disabled="!fields.title" @click="copy(fields.title, '标题')"><IconCopy :size="14" aria-hidden="true" />复制</el-button>
            </div>
            <el-input id="rewrite-title" v-model="fields.title" placeholder="模型没有给出标题，可以在这里填写" />
          </div>
          <div v-if="fieldLimits.summary" class="rewrite-field">
            <div class="rewrite-field-head">
              <label for="rewrite-summary">摘要</label>
              <span class="rewrite-count" :class="{ 'is-over': charCount(fields.summary) > fieldLimits.summary }">{{ charCount(fields.summary) }} / {{ fieldLimits.summary }}</span>
              <el-button text size="small" :disabled="!fields.summary" @click="copy(fields.summary, '摘要')"><IconCopy :size="14" aria-hidden="true" />复制</el-button>
            </div>
            <el-input id="rewrite-summary" v-model="fields.summary" type="textarea" :autosize="{ minRows: 2, maxRows: 4 }" />
          </div>
          <div class="rewrite-field">
            <div class="rewrite-field-head">
              <label for="rewrite-body">正文</label>
              <span class="rewrite-count" :class="{ 'is-over': fieldLimits.body && resultLength > fieldLimits.body }">{{ resultLength }}{{ fieldLimits.body ? ` / ${fieldLimits.body}` : ' 字' }}</span>
              <el-button text size="small" :disabled="!fields.body" @click="copy(fields.body, '正文')"><IconCopy :size="14" aria-hidden="true" />复制</el-button>
            </div>
            <el-input id="rewrite-body" v-model="fields.body" type="textarea" :rows="14" resize="vertical" />
          </div>
          <div v-if="fieldLimits.tags" class="rewrite-field">
            <div class="rewrite-field-head">
              <label for="rewrite-tags">话题</label>
              <span class="rewrite-count">{{ fields.tags ? fields.tags.split(/\s+/).length : 0 }} 个</span>
              <el-button text size="small" :disabled="!fields.tags" @click="copy(fields.tags, '话题')"><IconCopy :size="14" aria-hidden="true" />复制</el-button>
            </div>
            <el-input id="rewrite-tags" v-model="fields.tags" placeholder="#话题 #话题" />
          </div>
        </div>
        <el-input v-else v-model="output" type="textarea" :rows="14" resize="vertical" :readonly="busy" aria-label="转写结果" />
        <p class="file-tools-note">结果可以直接修改。由 AI 生成，发布前请核对事实。</p>
      </section>
    </Transition>
    <SaveToObsidianDialog v-model="obsidianOpen" :default-title="obsidianTitle" default-dir="创作稿件" :default-content="obsidianContent" storage-key="rewrite" />
  </section>
</template>

<style scoped>
.rewrite-page .file-tools-note { font-size: 12px; }
.rewrite-banner { display: flex; align-items: center; gap: 12px; margin-bottom: 16px; padding: 10px 14px; border-radius: var(--radius-control); background: var(--color-accent-soft); color: var(--color-accent); }
.rewrite-banner p { flex: 1; min-width: 0; margin: 0; font-size: 12.5px; line-height: 1.7; color: var(--color-ink); }
.rewrite-banner strong { margin-right: 8px; font-weight: 600; }
.rewrite-banner svg { flex-shrink: 0; }
.rewrite-banner .el-button { flex-shrink: 0; margin: 0; }
.rewrite-modebar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; margin-bottom: 16px; }
.rewrite-mode-hint { margin: 0; font-size: 12px; color: var(--el-text-color-secondary); line-height: 1.7; }
.rewrite-page .file-tools-layout { align-items: stretch; }
.rewrite-source { display: flex; flex-direction: column; }
.rewrite-source-input { flex: 1; display: flex; min-height: 300px; }
.rewrite-source-input :deep(.el-textarea__inner) { flex: 1; line-height: 1.8; }
.rewrite-error { margin-top: 12px; }
.rewrite-source-foot { display: flex; align-items: center; gap: 12px; margin-top: 14px; }
.rewrite-source-meta { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; }
.rewrite-source-meta .el-button { margin: 0; padding-inline: 4px; }
.rewrite-source-from { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--el-text-color-secondary); }
.rewrite-shortcut { font-size: 11px; color: var(--color-muted); white-space: nowrap; }
.rewrite-submit { min-width: 120px; height: 38px; margin: 0; }
.rewrite-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 0 12px; }
.rewrite-plain-note { margin: 4px 0 0; }
.rewrite-hint.rewrite-short-note { margin: -6px 0 18px; }
.rewrite-history-btn { margin: 0 0 0 auto; padding-inline: 8px; }
.rewrite-history-count { margin-left: 6px; min-width: 18px; padding: 0 5px; border-radius: 9px; background: var(--color-accent-soft); color: var(--color-accent); font-size: 11px; line-height: 18px; text-align: center; font-variant-numeric: tabular-nums; }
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
.rewrite-segment { position: relative; display: grid; grid-template-columns: repeat(var(--count), 1fr); width: min(100%, 460px); padding: 2px; border-radius: 11px; background: color-mix(in srgb, var(--color-ink) 8%, transparent); isolation: isolate; }
.rewrite-segment::before { content: ''; position: absolute; z-index: -1; top: 2px; bottom: 2px; left: 2px; width: calc((100% - 4px) / var(--count)); border-radius: 9px; background: var(--color-surface); box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.04), 0 1px 1px rgba(0, 0, 0, 0.06), 0 3px 8px rgba(0, 0, 0, 0.1); transform: translateX(calc(var(--index) * 100%)); transition: transform 320ms cubic-bezier(0.3, 0.9, 0.3, 1); }
.rewrite-segment-item { height: 32px; min-width: 0; padding: 0 6px; border: 0; border-radius: 9px; background: transparent; color: var(--el-text-color-secondary); font: inherit; font-size: 13px; font-weight: 500; white-space: nowrap; cursor: pointer; transition: color var(--duration) var(--ease), opacity var(--duration) var(--ease); }
.rewrite-segment-item.is-active { color: var(--color-ink); font-weight: 600; }
.rewrite-segment-item:not(.is-active):not(:disabled):hover { color: var(--color-ink); }
.rewrite-segment-item:focus-visible { outline: 2px solid var(--color-focus); outline-offset: -2px; }
.rewrite-segment-item:disabled { cursor: not-allowed; opacity: 0.55; }
@media (prefers-reduced-motion: reduce) { .rewrite-segment::before { transition: none; } }
.rewrite-hint { margin: 8px 0 0; width: 100%; }
.rewrite-result { margin-top: 16px; }
.rewrite-settings-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 24px; }
.rewrite-settings-head h2 { margin: 0; }
.rewrite-prompt-trigger { position: relative; display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: var(--radius-control); background: transparent; color: var(--el-text-color-secondary); cursor: pointer; transition: background var(--duration) var(--ease), color var(--duration) var(--ease); }
.rewrite-prompt-trigger:hover { background: var(--color-accent-soft); color: var(--color-accent); }
.rewrite-prompt-trigger:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
.rewrite-prompt-trigger.is-custom { color: var(--color-accent); }
.rewrite-prompt-trigger.is-custom::after { content: ''; position: absolute; top: 5px; right: 5px; width: 7px; height: 7px; border-radius: 50%; background: var(--el-color-warning); box-shadow: 0 0 0 2px var(--color-surface); }
.rewrite-prompt-note { margin: 0 0 10px; }
.rewrite-prompt-alert { margin: 0 0 12px; }
.rewrite-prompt-input :deep(textarea) { font-size: 12.5px; line-height: 1.75; }
.rewrite-prompt-foot { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
.rewrite-prompt-foot .rewrite-count { margin-right: auto; }
.rewrite-prompt-foot .el-button { margin: 0; }
.rewrite-pending { margin-bottom: 16px; }
.rewrite-pending-list { margin: 6px 0 0; padding-left: 18px; font-size: 13px; line-height: 1.8; }
.rewrite-pending .file-tools-note { margin: 6px 0 0; }
.rewrite-fields { display: grid; gap: 16px; }
.rewrite-field-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.rewrite-field-head label { font-size: 13px; font-weight: 500; margin-right: auto; }
.rewrite-field-head .el-button { margin: 0; padding-inline: 4px; }
.rewrite-result-tools { display: flex; align-items: center; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.rewrite-result-tools .el-button { margin: 0; }
@container (max-width: 800px) {
  .rewrite-source-input { min-height: 240px; }
}
@container (max-width: 520px) {
  .rewrite-shortcut { display: none; }
  .rewrite-banner { flex-wrap: wrap; }
  .rewrite-banner .el-button { margin-left: 30px; }
}
.rewrite-page :deep(.el-button) svg { margin-right: 4px; }
</style>

<style>
/* 深色主题里分段控件的滑块要比底槽亮，和 iOS 深色模式一致（主题属性在 html 上，所以不能用 scoped） */
:root[data-theme='night'] .rewrite-segment::before,
:root[data-theme='glass-night'] .rewrite-segment::before { background: color-mix(in srgb, var(--color-surface), #fff 16%); box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4); }
</style>
