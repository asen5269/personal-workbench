<script setup>
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  IconArrowLeft, IconFeather, IconListTree, IconUsers, IconTimeline, IconSettings,
  IconSparkles, IconPlayerStop, IconShieldCheck, IconWand, IconHistory, IconPlus,
  IconTrash, IconCheck, IconDownload, IconEye, IconEyeOff, IconDeviceFloppy, IconReportAnalytics, IconRefresh,
} from '@tabler/icons-vue'
import { readModelConfig, isConfigured } from '../../state/model-config.js'
import { openSettings } from '../../state/ui.js'
import { generateNovelCoverUrl } from '../../utils/novel-cover.js'

const props = defineProps({ novelId: { type: String, required: true } })
const emit = defineEmits(['back'])

const tab = ref('write') // write | outline | bible | tracking | settings
const sideTab = ref('quality') // quality | context | checkpoints
const loading = ref(true)
const saving = ref(false)
const streaming = ref(false)
const streamMode = ref('')
const committing = ref(false)
const coverBusy = ref(false)
let streamController = null

const novel = ref(null)
const world = ref([])
const characters = ref([])
const volumes = ref([])
const chapters = ref([])
const foreshadowing = ref([])
const timelines = ref([])

const activeChapterId = ref('')
const chapterDraft = reactive({
  id: '', volume_id: '', idx: 1, title: '', outline: '', beats: [], cast: [],
  hook: '', target_words: 3000, content: '', summary: '', status: 'outline',
})
const checkpoints = ref([])
const contextPreview = ref({ recentChapters: [], activeCharacters: [], activeForeshadowing: [], hiddenTruths: [] })
const qualityReport = ref(null)
const bookReport = ref(null)
const reportLoading = ref(false)
const aiInstruction = ref('')
const showOutlineBar = ref(true)
const dirty = ref(false)

// 设定/角色/卷纲/伏笔/时间线 快捷新增表单
const newWorld = reactive({ open: false, category: 'worldview', title: '', summary: '', content: '' })
const newChar = reactive({ open: false, name: '', role: 'supporting', archetype: '', personality: '', motivation: '', flaw: '', catchphrase: '', current_state: '' })
const newVol = reactive({ open: false, title: '', summary: '', arc_goal: '', emotion_arc: '' })
const newFs = reactive({ open: false, title: '', detail: '', importance: 'high', planted_chapter: 1, target_chapter: null })
const newTl = reactive({ open: false, layer: 'reader_known', chapter_idx: 1, story_time: '', title: '', detail: '' })

const ROLE_LABELS = { protagonist: '主角', antagonist: '反派', supporting: '核心配角', minor: '次要角色' }
const CAT_LABELS = { worldview: '世界观', faction: '势力组织', location: '地理场景', system: '力量/规则体系', rule: '铁律约束' }
const FS_STATUS = { open: '已埋设', advance: '推进中', resolve: '已回收', defer: '暂搁置' }

const liveWordCount = computed(() => String(chapterDraft.content || '').replace(/\s+/g, '').length)
const latestChapterIdx = computed(() => chapters.value.reduce((m, c) => Math.max(m, c.idx || 0), 1))
const authorTruths = computed(() => timelines.value.filter(t => t.layer === 'author_truth'))
const readerKnowns = computed(() => timelines.value.filter(t => t.layer === 'reader_known'))

function getChatConfig() {
  const cfg = readModelConfig('chat')
  if (!isConfigured(cfg)) {
    ElMessage.warning('请先在「设置 → 模型配置」中填写语言模型')
    openSettings('models', 'chat')
    return null
  }
  return cfg
}

async function loadBook(keepChapterId = '') {
  loading.value = true
  try {
    const res = await fetch(`/api/novels/${props.novelId}`)
    if (!res.ok) throw new Error('加载作品失败')
    const data = await res.json()
    novel.value = data.novel
    world.value = data.world || []
    characters.value = data.characters || []
    volumes.value = data.volumes || []
    chapters.value = data.chapters || []
    foreshadowing.value = data.foreshadowing || []
    timelines.value = data.timelines || []

    const targetId = keepChapterId || activeChapterId.value || chapters.value[0]?.id
    if (targetId && chapters.value.some(c => c.id === targetId)) {
      await openChapter(targetId)
    } else if (chapters.value.length) {
      await openChapter(chapters.value[0].id)
    }
  } catch (e) {
    ElMessage.error(e.message || '加载失败')
  } finally {
    loading.value = false
  }
}

async function openChapter(cid) {
  if (dirty.value && chapterDraft.id && chapterDraft.id !== cid) {
    await saveChapter(true)
  }
  activeChapterId.value = cid
  qualityReport.value = null
  try {
    const res = await fetch(`/api/novels/${props.novelId}/chapters/${cid}`)
    if (!res.ok) throw new Error('读取章节失败')
    const data = await res.json()
    Object.assign(chapterDraft, {
      id: data.chapter.id,
      volume_id: data.chapter.volume_id || '',
      idx: data.chapter.idx,
      title: data.chapter.title,
      outline: data.chapter.outline || '',
      beats: data.chapter.beats || [],
      cast: data.chapter.cast || [],
      hook: data.chapter.hook || '',
      target_words: data.chapter.target_words || novel.value?.chapter_words || 3000,
      content: data.chapter.content || '',
      summary: data.chapter.summary || '',
      status: data.chapter.status || 'outline',
    })
    checkpoints.value = data.checkpoints || []
    contextPreview.value = data.contextPreview || { recentChapters: [], activeCharacters: [], activeForeshadowing: [], hiddenTruths: [] }
    dirty.value = false
  } catch (e) {
    ElMessage.error(e.message || '读取章节失败')
  }
}

async function saveChapter(silent = false) {
  if (!chapterDraft.id) return
  saving.value = true
  try {
    const res = await fetch(`/api/novels/${props.novelId}/chapters/${chapterDraft.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        volume_id: chapterDraft.volume_id,
        idx: chapterDraft.idx,
        title: chapterDraft.title,
        outline: chapterDraft.outline,
        beats: chapterDraft.beats,
        cast: chapterDraft.cast,
        hook: chapterDraft.hook,
        target_words: chapterDraft.target_words,
        content: chapterDraft.content,
        summary: chapterDraft.summary,
      }),
    })
    const updated = await res.json()
    if (!res.ok) throw new Error(updated.error || '保存失败')
    const idx = chapters.value.findIndex(c => c.id === updated.id)
    if (idx >= 0) chapters.value[idx] = { ...chapters.value[idx], ...updated }
    chapterDraft.status = updated.status
    dirty.value = false
    if (!silent) ElMessage.success('章节已保存')
  } catch (e) {
    ElMessage.error(e.message || '保存失败')
  } finally {
    saving.value = false
  }
}

async function addChapter(volumeId = null) {
  try {
    const nextIdx = latestChapterIdx.value + 1
    const res = await fetch(`/api/novels/${props.novelId}/chapters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ volume_id: volumeId, idx: nextIdx, title: `第${nextIdx}章` }),
    })
    const created = await res.json()
    if (!res.ok) throw new Error(created.error || '新建章节失败')
    chapters.value.push(created)
    await openChapter(created.id)
    tab.value = 'write'
  } catch (e) {
    ElMessage.error(e.message || '新建章节失败')
  }
}

async function deleteChapter(ch) {
  try {
    await ElMessageBox.confirm(`删除第${ch.idx}章《${ch.title}》？`, '删除章节', { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning' })
    await fetch(`/api/novels/${props.novelId}/chapters/${ch.id}`, { method: 'DELETE' })
    chapters.value = chapters.value.filter(c => c.id !== ch.id)
    if (activeChapterId.value === ch.id) {
      if (chapters.value.length) await openChapter(chapters.value[0].id)
      else activeChapterId.value = ''
    }
  } catch {}
}

// ---------- 确定性质量体检 & 标点规范化 ----------
async function runQuality() {
  if (!chapterDraft.content.trim()) return ElMessage.info('正文为空，先写一点内容再体检')
  try {
    const res = await fetch('/api/novels/quality/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: chapterDraft.content, mode: 'long' }),
    })
    qualityReport.value = await res.json()
    sideTab.value = 'quality'
  } catch {
    ElMessage.error('体检失败')
  }
}

async function normalizeChapterPunctuation() {
  if (!chapterDraft.content.trim()) return
  const res = await fetch('/api/novels/quality/normalize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: chapterDraft.content }),
  })
  const data = await res.json()
  if (data.changed) {
    chapterDraft.content = data.output
    dirty.value = true
    ElMessage.success(`已规范化 ${data.changes} 处标点与空行`)
  } else {
    ElMessage.success('标点格式已符合规范')
  }
}

// ---------- 流式 AI 写作 / 细纲 / 续写 / 扩写 / 去 AI 味 ----------
function stopStream() {
  streamController?.abort()
  streamController = null
  streaming.value = false
  streamMode.value = ''
}

async function runAiStream(mode) {
  if (streaming.value) return
  const config = getChatConfig()
  if (!config) return
  if (!chapterDraft.id) return ElMessage.warning('请先选择或新建章节')

  // 防误触保护：已有细纲或正文时，会覆盖原内容的 AI 操作先弹窗确认
  const outlineLen = (chapterDraft.outline || '').trim().length
  const contentLen = (chapterDraft.content || '').trim().length
  if (mode === 'outline' && outlineLen > 0) {
    try {
      await ElMessageBox.confirm(
        `当前章节已有细纲（约 ${outlineLen} 字），重新生成将覆盖现有细纲，确认继续吗？`,
        '重新生成 AI 细纲',
        { type: 'warning', confirmButtonText: '确认重新生成', cancelButtonText: '取消' },
      )
    } catch { return }
  } else if (['write', 'expand', 'deslop'].includes(mode) && contentLen > 0) {
    const label = mode === 'write' ? 'AI 写本章' : mode === 'expand' ? '扩写' : '去 AI 味'
    try {
      await ElMessageBox.confirm(
        `当前章节已有正文（约 ${contentLen} 字），执行「${label}」会重写并覆盖当前正文（执行前会自动留一份历史快照），确认继续吗？`,
        `确认执行${label}`,
        { type: 'warning', confirmButtonText: '确认继续', cancelButtonText: '取消' },
      )
    } catch { return }
  }

  if (dirty.value) await saveChapter(true)

  // 去AI味或扩写前自动留检查点，防止不满意丢失原稿
  if (['deslop', 'expand', 'write'].includes(mode) && chapterDraft.content.trim().length > 80) {
    await createCheckpoint(mode === 'deslop' ? '去AI味前自动备份' : mode === 'expand' ? '扩写前自动备份' : '重写前自动备份', true)
  }

  streaming.value = true
  streamMode.value = mode
  streamController = new AbortController()

  const isOutline = mode === 'outline'
  const isAppend = mode === 'continue'
  if (isOutline) chapterDraft.outline = ''
  else if (!isAppend) chapterDraft.content = ''
  else if (chapterDraft.content && !chapterDraft.content.endsWith('\n')) chapterDraft.content += '\n'

  try {
    const res = await fetch(`/api/novels/${props.novelId}/ai/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: streamController.signal,
      body: JSON.stringify({
        config,
        mode,
        chapterId: chapterDraft.id,
        instruction: aiInstruction.value.trim(),
        findings: mode === 'deslop' ? (qualityReport.value?.findings || []) : [],
      }),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err.error || 'AI 请求失败')
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let pending = ''
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      pending += decoder.decode(value, { stream: true })
      const lines = pending.split('\n')
      pending = lines.pop() || ''
      for (const raw of lines) {
        if (!raw.trim()) continue
        let ev
        try { ev = JSON.parse(raw) } catch { continue }
        if (ev.error) throw new Error(ev.error)
        if (ev.delta) {
          if (isOutline) chapterDraft.outline += ev.delta
          else chapterDraft.content += ev.delta
          dirty.value = true
        }
      }
    }
    await saveChapter(true)
    if (!isOutline) await runQuality()
    ElMessage.success(isOutline ? '细纲生成完成' : 'AI 创作完成，已自动保存并体检')
  } catch (e) {
    if (e.name !== 'AbortError') ElMessage.error(e.message || '生成中断')
  } finally {
    streaming.value = false
    streamMode.value = ''
    streamController = null
  }
}

// ---------- 检查点 & 一键入账 ----------
async function createCheckpoint(label = '', silent = false) {
  if (!chapterDraft.id) return
  const res = await fetch(`/api/novels/${props.novelId}/chapters/${chapterDraft.id}/checkpoints`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: label || `快照 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`, content: chapterDraft.content }),
  })
  if (res.ok) {
    const cp = await res.json()
    checkpoints.value.unshift(cp)
    if (!silent) ElMessage.success('已保存检查点快照')
  }
}

async function restoreCheckpoint(cp) {
  try {
    await ElMessageBox.confirm(`将正文回滚到「${cp.label}」（${cp.word_count} 字）？当前版本会自动备份为新检查点。`, '恢复检查点', {
      confirmButtonText: '确认回滚', cancelButtonText: '取消',
    })
    const res = await fetch(`/api/novels/${props.novelId}/chapters/${chapterDraft.id}/checkpoints/${cp.id}/restore`, { method: 'POST' })
    if (!res.ok) throw new Error('回滚失败')
    await openChapter(chapterDraft.id)
    ElMessage.success('已安全回滚')
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message || '回滚失败')
  }
}

async function commitChapter() {
  const config = getChatConfig()
  if (!config) return
  if (dirty.value) await saveChapter(true)
  if (!chapterDraft.content.trim() || chapterDraft.content.trim().length < 50) {
    return ElMessage.warning('正文内容过短，请写完本章后再入账')
  }
  committing.value = true
  try {
    const res = await fetch(`/api/novels/${props.novelId}/chapters/${chapterDraft.id}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config }),
    })
    const body = await res.json()
    if (!res.ok) throw new Error(body.error || '章节入账失败')
    const a = body.applied || {}
    ElMessage.success(`入账完成：更新 ${a.characterUpdates || 0} 角色状态、新增 ${a.newForeshadowing || 0} 伏笔、写入 ${a.timelineEvents || 0} 时间线事件`)
    await loadBook(chapterDraft.id)
  } catch (e) {
    ElMessage.error(e.message || '章节入账失败')
  } finally {
    committing.value = false
  }
}

// ---------- 设定 / 角色 / 卷纲 / 伏笔 / 双时间线 CRUD ----------
async function saveNovelMeta() {
  if (!novel.value) return
  const res = await fetch(`/api/novels/${props.novelId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(novel.value),
  })
  if (res.ok) ElMessage.success('作品信息已保存')
}

async function createWorldEntry() {
  if (!newWorld.title.trim()) return ElMessage.warning('请填写设定标题')
  const res = await fetch(`/api/novels/${props.novelId}/world`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(newWorld) })
  if (res.ok) {
    world.value.push(await res.json())
    Object.assign(newWorld, { open: false, category: 'worldview', title: '', summary: '', content: '' })
  }
}
async function deleteWorldEntry(id) {
  await fetch(`/api/novels/${props.novelId}/world/${id}`, { method: 'DELETE' })
  world.value = world.value.filter(w => w.id !== id)
}

async function createCharacter() {
  if (!newChar.name.trim()) return ElMessage.warning('请填写角色姓名')
  const res = await fetch(`/api/novels/${props.novelId}/characters`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(newChar) })
  if (res.ok) {
    characters.value.push(await res.json())
    Object.assign(newChar, { open: false, name: '', role: 'supporting', archetype: '', personality: '', motivation: '', flaw: '', catchphrase: '', current_state: '' })
  }
}
async function updateCharacterState(c) {
  await fetch(`/api/novels/${props.novelId}/characters/${c.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c) })
  ElMessage.success(`已更新「${c.name}」`)
}
async function deleteCharacter(id) {
  await fetch(`/api/novels/${props.novelId}/characters/${id}`, { method: 'DELETE' })
  characters.value = characters.value.filter(c => c.id !== id)
}

async function createVolume() {
  const res = await fetch(`/api/novels/${props.novelId}/volumes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(newVol) })
  if (res.ok) {
    volumes.value.push(await res.json())
    Object.assign(newVol, { open: false, title: '', summary: '', arc_goal: '', emotion_arc: '' })
  }
}

async function createForeshadowing() {
  if (!newFs.title.trim()) return ElMessage.warning('请填写伏笔标题')
  const res = await fetch(`/api/novels/${props.novelId}/foreshadowing`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(newFs) })
  if (res.ok) {
    foreshadowing.value.push(await res.json())
    Object.assign(newFs, { open: false, title: '', detail: '', importance: 'high', planted_chapter: latestChapterIdx.value, target_chapter: null })
  }
}
async function setFsStatus(f, status) {
  const res = await fetch(`/api/novels/${props.novelId}/foreshadowing/${f.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, resolved_chapter: status === 'resolve' ? latestChapterIdx.value : null }),
  })
  if (res.ok) Object.assign(f, await res.json())
}
async function deleteFs(id) {
  await fetch(`/api/novels/${props.novelId}/foreshadowing/${id}`, { method: 'DELETE' })
  foreshadowing.value = foreshadowing.value.filter(x => x.id !== id)
}

async function createTimeline() {
  if (!newTl.title.trim()) return ElMessage.warning('请填写事件标题')
  const res = await fetch(`/api/novels/${props.novelId}/timelines`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(newTl) })
  if (res.ok) {
    timelines.value.push(await res.json())
    Object.assign(newTl, { open: false, layer: 'reader_known', chapter_idx: latestChapterIdx.value, story_time: '', title: '', detail: '' })
  }
}
async function revealTruth(t) {
  const res = await fetch(`/api/novels/${props.novelId}/timelines/${t.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revealed: t.revealed ? 0 : 1 }),
  })
  if (res.ok) Object.assign(t, await res.json())
}
async function deleteTimeline(id) {
  await fetch(`/api/novels/${props.novelId}/timelines/${id}`, { method: 'DELETE' })
  timelines.value = timelines.value.filter(x => x.id !== id)
}

async function generateBookCover() {
  const config = readModelConfig('image')
  if (!isConfigured(config)) {
    ElMessage.warning('请先在「设置 → 模型配置」中配置图片模型')
    openSettings('models', 'image')
    return
  }
  coverBusy.value = true
  try {
    const url = await generateNovelCoverUrl(novel.value, config)
    novel.value.cover_url = url
    await saveNovelMeta()
    ElMessage.success('已生成并更新小说封面')
  } catch (e) {
    ElMessage.error(e.message || '生成封面失败')
  } finally {
    coverBusy.value = false
  }
}

function exportBook(format) {
  window.open(`/api/novels/${encodeURIComponent(props.novelId)}/export?format=${format}`, '_blank')
}

async function loadBookReport() {
  reportLoading.value = true
  try {
    const res = await fetch(`/api/novels/${props.novelId}/report`)
    if (!res.ok) throw new Error('生成审读报告失败')
    bookReport.value = await res.json()
  } catch (e) {
    ElMessage.error(e.message || '生成审读报告失败')
  } finally {
    reportLoading.value = false
  }
}

watch(tab, next => {
  if (next === 'report') loadBookReport()
})

function onKeydown(e) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && tab.value === 'write') {
    e.preventDefault()
    saveChapter()
  }
}

watch(() => props.novelId, () => loadBook())
onMounted(() => { loadBook(); window.addEventListener('keydown', onKeydown) })
onBeforeUnmount(() => { stopStream(); window.removeEventListener('keydown', onKeydown) })
</script>

<template>
  <section class="ns-studio">
    <!-- 顶部栏 -->
    <header class="ns-studio-head">
      <div class="ns-studio-left">
        <el-button text @click="emit('back')"><IconArrowLeft :size="17" />书架</el-button>
        <div v-if="novel" class="ns-studio-title">
          <strong>《{{ novel.title }}》</strong>
          <span>{{ novel.genre || '长篇' }} · {{ chapters.length }} 章 · {{ (novel.total_words || 0).toLocaleString('zh-CN') }} 字</span>
        </div>
      </div>

      <nav class="ns-studio-tabs" aria-label="创作分区">
        <button type="button" :class="{ active: tab === 'write' }" @click="tab = 'write'"><IconFeather :size="15" />写作台</button>
        <button type="button" :class="{ active: tab === 'outline' }" @click="tab = 'outline'"><IconListTree :size="15" />三级大纲</button>
        <button type="button" :class="{ active: tab === 'bible' }" @click="tab = 'bible'"><IconUsers :size="15" />设定与角色</button>
        <button type="button" :class="{ active: tab === 'tracking' }" @click="tab = 'tracking'"><IconTimeline :size="15" />伏笔与双时间线</button>
        <button type="button" :class="{ active: tab === 'report' }" @click="tab = 'report'"><IconReportAnalytics :size="15" />全书审读</button>
        <button type="button" :class="{ active: tab === 'settings' }" @click="tab = 'settings'"><IconSettings :size="15" />设置与导出</button>
      </nav>
    </header>

    <div v-if="loading" class="ns-empty">正在加载作品工作台…</div>

    <!-- 1. 写作台（三栏布局） -->
    <div v-else-if="tab === 'write'" class="ns-write-grid">
      <!-- 左栏：章节树 -->
      <aside class="ns-chap-rail">
        <div class="ns-rail-head">
          <strong>章节目录</strong>
          <el-button size="small" text type="primary" @click="addChapter()"><IconPlus :size="14" />新章</el-button>
        </div>
        <div class="ns-chap-list">
          <button
            v-for="ch in chapters"
            :key="ch.id"
            type="button"
            class="ns-chap-item"
            :class="{ active: ch.id === activeChapterId }"
            @click="openChapter(ch.id)"
          >
            <div class="ns-chap-row">
              <span class="ns-chap-idx">第{{ ch.idx }}章</span>
              <span class="ns-status-dot" :class="'st-' + ch.status" :title="ch.status" />
            </div>
            <div class="ns-chap-name">{{ ch.title }}</div>
            <div class="ns-chap-meta">
              <span>{{ ch.word_count || 0 }} 字</span>
              <span v-if="ch.status === 'committed'" class="ns-committed-tag">已入账</span>
            </div>
          </button>
        </div>
      </aside>

      <!-- 中栏：沉浸式正文编辑器 -->
      <div class="ns-editor-col">
        <div class="ns-editor-top">
          <div class="ns-editor-title-row">
            <span class="ns-idx-badge">第 {{ chapterDraft.idx }} 章</span>
            <el-input v-model="chapterDraft.title" class="ns-title-input" placeholder="输入章节标题" @input="dirty = true" />
            <el-button size="small" :type="dirty ? 'primary' : 'default'" :loading="saving" @click="saveChapter(false)">
              <IconDeviceFloppy :size="14" />{{ dirty ? '保存*' : '已保存' }}
            </el-button>
          </div>

          <!-- 细纲折叠条 -->
          <div class="ns-outline-strip">
            <div class="ns-outline-strip-head">
              <button type="button" class="ns-link-btn" @click="showOutlineBar = !showOutlineBar">
                {{ showOutlineBar ? '▾ 收起本章细纲与指令' : '▸ 展开本章细纲与指令' }}
              </button>
              <div class="ns-ai-actions">
                <el-button v-if="streaming" size="small" type="danger" @click="stopStream">
                  <IconPlayerStop :size="14" />停止生成
                </el-button>
                <template v-else>
                  <el-button size="small" plain @click="runAiStream('outline')">AI 细纲</el-button>
                  <el-button size="small" type="primary" @click="runAiStream('write')"><IconSparkles :size="14" />AI 写本章</el-button>
                  <el-button size="small" plain @click="runAiStream('continue')">续写</el-button>
                  <el-button size="small" plain @click="runAiStream('expand')">扩写</el-button>
                  <el-button size="small" plain @click="runAiStream('deslop')"><IconWand :size="14" />去 AI 味</el-button>
                </template>
              </div>
            </div>
            <div v-if="showOutlineBar" class="ns-outline-strip-body">
              <el-input
                v-model="chapterDraft.outline"
                type="textarea"
                :rows="2"
                placeholder="本章细纲：核心冲突、情节点与章尾钩子（写正文前会自动注入 AI 上下文）"
                @input="dirty = true"
              />
              <el-input
                v-model="aiInstruction"
                size="small"
                placeholder="本次 AI 创作补充指示（可选，如：这段对话要压抑克制、多用动作细节）"
              />
            </div>
          </div>
        </div>

        <textarea
          v-model="chapterDraft.content"
          class="ns-prose-area"
          placeholder="开始写作，或点击上方「AI 写本章」基于最小上下文流式生成……（支持 Ctrl/⌘ + S 快速保存）"
          @input="dirty = true"
        />

        <footer class="ns-editor-foot">
          <div class="ns-foot-stats">
            <span>正文 <b>{{ liveWordCount.toLocaleString('zh-CN') }}</b> / {{ chapterDraft.target_words }} 字</span>
            <span v-if="qualityReport">段落 {{ qualityReport.stats.paragraphCount }} · 对话占比 {{ qualityReport.stats.dialogueRatio }}%</span>
            <span v-if="streaming" class="ns-streaming-pill">AI 正在流式生成（{{ streamMode }}）…</span>
          </div>
          <div class="ns-foot-ops">
            <el-button size="small" text @click="normalizeChapterPunctuation">标点规范化</el-button>
            <el-button size="small" text type="primary" @click="runQuality"><IconShieldCheck :size="14" />去 AI 味体检</el-button>
          </div>
        </footer>
      </div>

      <!-- 右栏：体检 / 上下文与入账 / 检查点 -->
      <aside class="ns-tool-rail">
        <div class="ns-tool-tabs">
          <button type="button" :class="{ active: sideTab === 'quality' }" @click="sideTab = 'quality'">去味体检</button>
          <button type="button" :class="{ active: sideTab === 'context' }" @click="sideTab = 'context'">上下文/入账</button>
          <button type="button" :class="{ active: sideTab === 'checkpoints' }" @click="sideTab = 'checkpoints'">检查点</button>
        </div>

        <!-- 体检面板 -->
        <div v-if="sideTab === 'quality'" class="ns-tool-body">
          <div class="ns-tool-action-row">
            <el-button size="small" type="primary" plain @click="runQuality"><IconShieldCheck :size="14" />立即体检</el-button>
            <el-button v-if="qualityReport?.findings?.length" size="small" type="primary" :disabled="streaming" @click="runAiStream('deslop')">
              <IconWand :size="14" />一键 AI 去味
            </el-button>
          </div>
          <template v-if="qualityReport">
            <div class="ns-score-card">
              <strong :class="qualityReport.score >= 85 ? 'good' : qualityReport.score >= 65 ? 'warn' : 'bad'">{{ qualityReport.score }}</strong>
              <div>
                <span>自然度评分</span>
                <small>阻塞 {{ qualityReport.summary.blocking }} · 需复核 {{ qualityReport.summary.reviewRequired }} · 建议 {{ qualityReport.summary.advisory }}</small>
              </div>
            </div>
            <div v-if="!qualityReport.findings.length" class="ns-ok-box">零命中！本章未检出 AI 高危句式、断章或工程词泄漏。</div>
            <ul v-else class="ns-finding-list">
              <li v-for="(f, i) in qualityReport.findings" :key="i" :class="'sev-' + f.severity">
                <div class="ns-f-head">
                  <b>{{ f.label }}</b>
                  <span>第 {{ f.line }} 行</span>
                </div>
                <code>{{ f.excerpt }}</code>
                <p>{{ f.hint }}</p>
              </li>
            </ul>
          </template>
          <p v-else class="ns-side-hint">融合 oh-story 与 novel-suite 规则引擎，确定性扫描破折号密度、「不是…而是…」、预告片收尾、套词、断章、大纲词泄漏与机械段落节奏。</p>
        </div>

        <!-- 上下文 & 一键入账面板 -->
        <div v-else-if="sideTab === 'context'" class="ns-tool-body">
          <div class="ns-commit-box">
            <strong>章节入账（Chapter Commit）</strong>
            <p>本章定稿后点击入账：AI 自动提炼摘要、更新出场角色状态、推进/登记伏笔、写入双时间线并留存定稿快照。</p>
            <el-button type="primary" size="small" :loading="committing" @click="commitChapter">
              <IconCheck :size="14" />执行本章入账
            </el-button>
          </div>

          <div class="ns-ctx-sec">
            <h4>前情滚动摘要（自动注入）</h4>
            <p v-if="!contextPreview.recentChapters.length" class="ns-muted">首章或暂无前情摘要</p>
            <ul v-else>
              <li v-for="r in contextPreview.recentChapters" :key="r.idx">
                <b>第{{ r.idx }}章</b>：{{ r.summary || '未入账摘要' }}
              </li>
            </ul>
          </div>

          <div class="ns-ctx-sec">
            <h4>注入角色状态（{{ contextPreview.activeCharacters.length }}）</h4>
            <p v-if="!contextPreview.activeCharacters.length" class="ns-muted">尚未添加角色档案</p>
            <ul v-else>
              <li v-for="c in contextPreview.activeCharacters" :key="c.id">
                <b>{{ c.name }}</b>：{{ c.current_state || '暂无状态记录' }}
              </li>
            </ul>
          </div>

          <div class="ns-ctx-sec">
            <h4>活跃伏笔（{{ contextPreview.activeForeshadowing.length }}）</h4>
            <p v-if="!contextPreview.activeForeshadowing.length" class="ns-muted">暂无活跃伏笔</p>
            <ul v-else>
              <li v-for="f in contextPreview.activeForeshadowing" :key="f.code">
                <b>{{ f.code }}</b> {{ f.title }}
              </li>
            </ul>
          </div>

          <div v-if="contextPreview.hiddenTruths.length" class="ns-ctx-sec ns-ctx-truth">
            <h4>隔离中的作者真相（严禁提前剧透）</h4>
            <ul>
              <li v-for="t in contextPreview.hiddenTruths" :key="t.title">{{ t.title }}</li>
            </ul>
          </div>
        </div>

        <!-- 检查点面板 -->
        <div v-else class="ns-tool-body">
          <el-button size="small" type="primary" plain @click="createCheckpoint()"><IconHistory :size="14" />创建当前快照</el-button>
          <p v-if="!checkpoints.length" class="ns-side-hint">暂无历史快照。执行 AI 去味、扩写或章节入账前系统也会自动备份。</p>
          <ul v-else class="ns-cp-list">
            <li v-for="cp in checkpoints" :key="cp.id">
              <div>
                <strong>{{ cp.label }}</strong>
                <small>{{ cp.word_count }} 字 · {{ new Date(cp.created_at).toLocaleString('zh-CN') }}</small>
              </div>
              <el-button size="small" text type="primary" @click="restoreCheckpoint(cp)">回滚</el-button>
            </li>
          </ul>
        </div>
      </aside>
    </div>

    <!-- 2. 三级大纲 -->
    <div v-else-if="tab === 'outline'" class="ns-section-wrap">
      <div class="ns-card">
        <div class="ns-card-head">
          <h3>全书总纲</h3>
          <el-button size="small" type="primary" @click="saveNovelMeta">保存总纲</el-button>
        </div>
        <el-input v-model="novel.outline" type="textarea" :rows="5" placeholder="规划全书核心主线、三幕/多卷结构与终局走向…" />
      </div>

      <div class="ns-card">
        <div class="ns-card-head">
          <h3>卷纲（{{ volumes.length }}）</h3>
          <el-button size="small" plain @click="newVol.open = !newVol.open"><IconPlus :size="14" />新增一卷</el-button>
        </div>
        <div v-if="newVol.open" class="ns-inline-form">
          <el-input v-model="newVol.title" placeholder="卷名（如：第二卷·暗流涌动）" />
          <el-input v-model="newVol.arc_goal" placeholder="本卷核心目标" />
          <el-input v-model="newVol.emotion_arc" placeholder="情绪弧线/爽点节奏" />
          <el-button type="primary" size="small" @click="createVolume">添加</el-button>
        </div>
        <div class="ns-vol-grid">
          <div v-for="v in volumes" :key="v.id" class="ns-vol-card">
            <strong>第{{ v.idx }}卷 · {{ v.title }}</strong>
            <p v-if="v.arc_goal">目标：{{ v.arc_goal }}</p>
            <p v-if="v.emotion_arc">情绪：{{ v.emotion_arc }}</p>
            <p v-if="v.summary" class="ns-muted">{{ v.summary }}</p>
          </div>
        </div>
      </div>

      <div class="ns-card">
        <div class="ns-card-head">
          <h3>逐章细纲（{{ chapters.length }} 章）</h3>
          <el-button size="small" type="primary" @click="addChapter()"><IconPlus :size="14" />新增章节</el-button>
        </div>
        <div class="ns-ch-outline-list">
          <div v-for="ch in chapters" :key="ch.id" class="ns-ch-outline-item">
            <div class="ns-cho-head">
              <strong>第{{ ch.idx }}章 《{{ ch.title }}》</strong>
              <span>{{ ch.word_count || 0 }} 字 · {{ ch.status }}</span>
              <div>
                <el-button size="small" text type="primary" @click="openChapter(ch.id); tab = 'write'">去写作 →</el-button>
                <el-button size="small" text type="danger" @click="deleteChapter(ch)"><IconTrash :size="14" /></el-button>
              </div>
            </div>
            <p v-if="ch.outline">{{ ch.outline }}</p>
            <p v-else class="ns-muted">尚未填写细纲，可在写作台点击「AI 细纲」一键生成</p>
            <small v-if="ch.hook">钩子：{{ ch.hook }}</small>
          </div>
        </div>
      </div>
    </div>

    <!-- 3. 设定与角色 -->
    <div v-else-if="tab === 'bible'" class="ns-bible-grid">
      <div class="ns-card">
        <div class="ns-card-head">
          <h3>世界观与设定集（{{ world.length }}）</h3>
          <el-button size="small" type="primary" plain @click="newWorld.open = !newWorld.open"><IconPlus :size="14" />新增设定</el-button>
        </div>
        <div v-if="newWorld.open" class="ns-stack-form">
          <div class="nw-row-2">
            <el-select v-model="newWorld.category">
              <el-option v-for="(label, k) in CAT_LABELS" :key="k" :label="label" :value="k" />
            </el-select>
            <el-input v-model="newWorld.title" placeholder="设定条目名称" />
          </div>
          <el-input v-model="newWorld.summary" placeholder="一句话概述（注入 AI 上下文时优先读取）" />
          <el-input v-model="newWorld.content" type="textarea" :rows="3" placeholder="详细设定内容" />
          <el-button size="small" type="primary" @click="createWorldEntry">保存设定</el-button>
        </div>
        <div v-if="!world.length" class="ns-muted">还没有世界观条目，点击右上角添加力量体系、势力、地点或铁律约束。</div>
        <div v-else class="ns-entity-list">
          <article v-for="w in world" :key="w.id" class="ns-entity-card">
            <div class="ns-entity-head">
              <span class="ns-tag">{{ CAT_LABELS[w.category] || w.category }}</span>
              <strong>{{ w.title }}</strong>
              <el-button text size="small" type="danger" @click="deleteWorldEntry(w.id)"><IconTrash :size="14" /></el-button>
            </div>
            <p v-if="w.summary">{{ w.summary }}</p>
            <small v-if="w.content">{{ w.content }}</small>
          </article>
        </div>
      </div>

      <div class="ns-card">
        <div class="ns-card-head">
          <h3>人物档案与实时状态（{{ characters.length }}）</h3>
          <el-button size="small" type="primary" plain @click="newChar.open = !newChar.open"><IconPlus :size="14" />新增角色</el-button>
        </div>
        <div v-if="newChar.open" class="ns-stack-form">
          <div class="nw-row-2">
            <el-input v-model="newChar.name" placeholder="角色姓名 *" />
            <el-select v-model="newChar.role">
              <el-option v-for="(label, k) in ROLE_LABELS" :key="k" :label="label" :value="k" />
            </el-select>
          </div>
          <el-input v-model="newChar.personality" placeholder="性格特征" />
          <div class="nw-row-2">
            <el-input v-model="newChar.motivation" placeholder="核心动机" />
            <el-input v-model="newChar.flaw" placeholder="致命缺陷" />
          </div>
          <el-input v-model="newChar.current_state" placeholder="当前状态（位置 / 伤势 / 持有物 / 关系变化）" />
          <el-button size="small" type="primary" @click="createCharacter">保存角色</el-button>
        </div>
        <div v-if="!characters.length" class="ns-muted">还没有角色档案。写正文时系统会自动把角色动机、口头禅与最新状态注入上下文，防止 OOC。</div>
        <div v-else class="ns-entity-list">
          <article v-for="c in characters" :key="c.id" class="ns-entity-card">
            <div class="ns-entity-head">
              <span class="ns-tag">{{ ROLE_LABELS[c.role] || c.role }}</span>
              <strong>{{ c.name }}</strong>
              <span v-if="c.archetype" class="ns-muted">{{ c.archetype }}</span>
              <el-button text size="small" type="danger" @click="deleteCharacter(c.id)"><IconTrash :size="14" /></el-button>
            </div>
            <p v-if="c.personality">性格：{{ c.personality }}</p>
            <p v-if="c.motivation || c.flaw" class="ns-muted">动机：{{ c.motivation || '—' }} ｜ 缺陷：{{ c.flaw || '—' }}</p>
            <div class="ns-char-state-row">
              <el-input v-model="c.current_state" size="small" placeholder="当前最新状态（入账时自动更新，也可手改）" />
              <el-button size="small" text type="primary" @click="updateCharacterState(c)">保存</el-button>
            </div>
          </article>
        </div>
      </div>
    </div>

    <!-- 4. 伏笔账 & 双时间线 -->
    <div v-else-if="tab === 'tracking'" class="ns-section-wrap">
      <div class="ns-card">
        <div class="ns-card-head">
          <h3>伏笔账（{{ foreshadowing.length }} 条）</h3>
          <el-button size="small" type="primary" plain @click="newFs.open = !newFs.open"><IconPlus :size="14" />登记伏笔</el-button>
        </div>
        <div v-if="newFs.open" class="ns-stack-form">
          <div class="nw-row-2">
            <el-input v-model="newFs.title" placeholder="伏笔标题 *" />
            <el-select v-model="newFs.importance">
              <el-option label="高重要度（主线）" value="high" />
              <el-option label="中重要度（支线）" value="medium" />
              <el-option label="低重要度（细节）" value="low" />
            </el-select>
          </div>
          <el-input v-model="newFs.detail" placeholder="伏笔具体内容与回收构想" />
          <div class="nw-row-2">
            <el-input-number v-model="newFs.planted_chapter" :min="1" placeholder="埋设章" />
            <el-input-number v-model="newFs.target_chapter" :min="1" placeholder="预计回收章（可选）" />
          </div>
          <el-button size="small" type="primary" @click="createForeshadowing">保存伏笔</el-button>
        </div>
        <div v-if="!foreshadowing.length" class="ns-muted">暂无伏笔记录。写作入账时也会自动提取新伏笔。</div>
        <div v-else class="ns-fs-list">
          <div v-for="f in foreshadowing" :key="f.id" class="ns-fs-row" :class="{ overdue: f.status !== 'resolve' && f.target_chapter && latestChapterIdx > f.target_chapter }">
            <div class="ns-fs-main">
              <span class="ns-code">{{ f.code }}</span>
              <strong>{{ f.title }}</strong>
              <span class="ns-tag">{{ FS_STATUS[f.status] || f.status }}</span>
              <span v-if="f.status !== 'resolve' && f.target_chapter && latestChapterIdx > f.target_chapter" class="ns-overdue-tag">超期未回收</span>
              <p v-if="f.detail">{{ f.detail }}</p>
              <small>埋第 {{ f.planted_chapter }} 章{{ f.target_chapter ? ` · 预计第 ${f.target_chapter} 章回收` : '' }}{{ f.resolved_chapter ? ` · 已于第 ${f.resolved_chapter} 章回收` : '' }}</small>
            </div>
            <div class="ns-fs-ops">
              <el-select :model-value="f.status" size="small" style="width: 96px" @change="val => setFsStatus(f, val)">
                <el-option v-for="(label, k) in FS_STATUS" :key="k" :label="label" :value="k" />
              </el-select>
              <el-button text size="small" type="danger" @click="deleteFs(f.id)"><IconTrash :size="14" /></el-button>
            </div>
          </div>
        </div>
      </div>

      <!-- 双时间线：作者真相 vs 读者已知 -->
      <div class="ns-card">
        <div class="ns-card-head">
          <h3>双时间线：作者真相 vs 读者已知</h3>
          <el-button size="small" type="primary" plain @click="newTl.open = !newTl.open"><IconPlus :size="14" />记录事件</el-button>
        </div>
        <div v-if="newTl.open" class="ns-stack-form">
          <div class="nw-row-2">
            <el-select v-model="newTl.layer">
              <el-option label="读者已知（正文已呈现）" value="reader_known" />
              <el-option label="作者真相（幕后设定，未揭示前隔离）" value="author_truth" />
            </el-select>
            <el-input-number v-model="newTl.chapter_idx" :min="1" />
          </div>
          <div class="nw-row-2">
            <el-input v-model="newTl.title" placeholder="事件标题 *" />
            <el-input v-model="newTl.story_time" placeholder="故事内时间（如：秋分夜）" />
          </div>
          <el-input v-model="newTl.detail" placeholder="详细说明" />
          <el-button size="small" type="primary" @click="createTimeline">保存事件</el-button>
        </div>

        <div class="ns-dual-tl">
          <div class="ns-tl-col">
            <h4>读者已知时间线（{{ readerKnowns.length }}）</h4>
            <p v-if="!readerKnowns.length" class="ns-muted">暂无记录</p>
            <div v-for="t in readerKnowns" :key="t.id" class="ns-tl-item">
              <div class="ns-tl-top">
                <b>第{{ t.chapter_idx }}章 {{ t.title }}</b>
                <el-button text size="small" type="danger" @click="deleteTimeline(t.id)"><IconTrash :size="13" /></el-button>
              </div>
              <small v-if="t.story_time">{{ t.story_time }}</small>
              <p>{{ t.detail }}</p>
            </div>
          </div>
          <div class="ns-tl-col is-truth">
            <h4>作者真相（未揭示前 AI 自动隔离防剧透 · {{ authorTruths.length }}）</h4>
            <p v-if="!authorTruths.length" class="ns-muted">暂无幕后真相</p>
            <div v-for="t in authorTruths" :key="t.id" class="ns-tl-item" :class="{ revealed: t.revealed }">
              <div class="ns-tl-top">
                <b>{{ t.title }}</b>
                <div>
                  <el-button text size="small" @click="revealTruth(t)">
                    <component :is="t.revealed ? IconEye : IconEyeOff" :size="14" />{{ t.revealed ? '已揭示' : '未揭示' }}
                  </el-button>
                  <el-button text size="small" type="danger" @click="deleteTimeline(t.id)"><IconTrash :size="13" /></el-button>
                </div>
              </div>
              <p>{{ t.detail }}</p>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 4.5 全书机械审读报告 -->
    <div v-else-if="tab === 'report'" class="ns-section-wrap">
      <div class="ns-card">
        <div class="ns-card-head">
          <h3>全书审读报告（节奏突变 · 人物断档 · 口头禅落实 · 重复短语 · 引号配对）</h3>
          <el-button size="small" type="primary" plain :loading="reportLoading" @click="loadBookReport">
            <IconRefresh v-if="!reportLoading" :size="14" />重新扫描
          </el-button>
        </div>

        <p v-if="reportLoading && !bookReport" class="ns-muted">正在扫描全书章节…</p>
        <template v-else-if="bookReport">
          <div class="ns-kpi-grid">
            <div class="ns-kpi"><span>总字数</span><strong>{{ bookReport.summary.totalWords.toLocaleString('zh-CN') }}</strong></div>
            <div class="ns-kpi"><span>中位章长</span><strong>{{ bookReport.summary.medianWords.toLocaleString('zh-CN') }} 字</strong></div>
            <div class="ns-kpi" :class="{ warn: bookReport.summary.rhythmIssues }"><span>节奏异常章</span><strong>{{ bookReport.summary.rhythmIssues }}</strong></div>
            <div class="ns-kpi" :class="{ warn: bookReport.summary.presenceGapCount }"><span>人物断档</span><strong>{{ bookReport.summary.presenceGapCount }}</strong></div>
            <div class="ns-kpi" :class="{ warn: bookReport.summary.unlandedCatchphrases }"><span>未落实口头禅</span><strong>{{ bookReport.summary.unlandedCatchphrases }}</strong></div>
            <div class="ns-kpi" :class="{ warn: bookReport.summary.quoteIssues }"><span>引号失衡章</span><strong>{{ bookReport.summary.quoteIssues }}</strong></div>
          </div>

          <!-- 章节节奏柱状图 -->
          <div class="ns-report-block">
            <h4>章节字数与节奏分布（点击章节直达编辑）</h4>
            <div class="ns-rhythm-list">
              <button
                v-for="ch in bookReport.chapters"
                :key="ch.id"
                type="button"
                class="ns-rhythm-row"
                :class="'rh-' + ch.rhythm"
                @click="openChapter(ch.id); tab = 'write'"
              >
                <span class="ns-rh-title">第{{ ch.idx }}章 {{ ch.title }}</span>
                <span class="ns-rh-bar"><i :style="{ width: Math.min(100, Math.round((ch.words / Math.max(1, bookReport.summary.medianWords || novel?.chapter_words || 3000)) * 65)) + '%' }" /></span>
                <span class="ns-rh-words">{{ ch.words }} 字</span>
                <span class="ns-rh-note">
                  {{ ch.rhythmNote || (!ch.quoteBalanced ? `引号失衡(${ch.brokenQuotes.join(' ')})` : ch.uncommitted ? '未入账' : '正常') }}
                </span>
              </button>
            </div>
          </div>

          <div class="ns-bible-grid">
            <!-- 人物在场度 & 断档预警 -->
            <div class="ns-report-block">
              <h4>人物在场度与断档预警</h4>
              <div v-if="bookReport.presenceGaps.length" class="ns-gap-alerts">
                <div v-for="(g, i) in bookReport.presenceGaps" :key="i" class="ns-gap-alert">
                  <b>{{ g.name }}</b> 在第 {{ g.fromChapter }}–{{ g.toChapter }} 章连续 <b>{{ g.gapCount }}</b> 章未出场
                </div>
              </div>
              <p v-else class="ns-muted">未检测到核心配角/反派长段失踪断档。</p>
              <ul v-if="bookReport.characterPresence.length" class="ns-presence-list">
                <li v-for="c in bookReport.characterPresence" :key="c.id">
                  <span><b>{{ c.name }}</b>（{{ ROLE_LABELS[c.role] || c.role }}）</span>
                  <span>出场 {{ c.appearances }} 章 · 提及 {{ c.total }} 次</span>
                </li>
              </ul>
            </div>

            <!-- 口头禅落实 & 全书高频重复短语 -->
            <div class="ns-report-block">
              <h4>口头禅落实核对</h4>
              <p v-if="!bookReport.catchphrases.length" class="ns-muted">角色档案中暂未填写口头禅。</p>
              <ul v-else class="ns-presence-list">
                <li v-for="(cp, i) in bookReport.catchphrases" :key="i">
                  <span><b>{{ cp.name }}</b>「{{ cp.phrase }}」</span>
                  <span :class="cp.landed ? 'ns-committed-tag' : 'ns-overdue-tag'">{{ cp.landed ? `已出现 ${cp.total} 次` : '尚未落实' }}</span>
                </li>
              </ul>

              <h4 style="margin-top: 14px">全书高频重复短语（4–12 字，供检查口癖/母题）</h4>
              <p v-if="!bookReport.repeatedPhrases.length" class="ns-muted">暂未检测到高频重复短语（需 ≥4 次）。</p>
              <div v-else class="ns-phrase-chips">
                <span v-for="p in bookReport.repeatedPhrases" :key="p.phrase" class="ns-phrase-chip">
                  {{ p.phrase }} <b>×{{ p.count }}</b>
                </span>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- 5. 整书设置与导出 -->
    <div v-else-if="tab === 'settings' && novel" class="ns-section-wrap">
      <div class="ns-card ns-settings-grid">
        <div class="ns-settings-cover">
          <img v-if="novel.cover_url" :src="novel.cover_url" :alt="novel.title" />
          <div v-else class="ns-cover-placeholder"><strong>{{ novel.title }}</strong><small>3:4 竖版封面</small></div>
          <el-button size="small" type="primary" plain :loading="coverBusy" @click="generateBookCover">
            <IconSparkles :size="14" />AI 生成/重绘封面
          </el-button>
        </div>
        <div class="ns-stack-form" style="flex: 1">
          <div class="nw-row-2">
            <label class="nw-field"><span>书名</span><el-input v-model="novel.title" /></label>
            <label class="nw-field"><span>题材</span><el-input v-model="novel.genre" /></label>
          </div>
          <div class="nw-row-2">
            <label class="nw-field"><span>目标平台</span><el-input v-model="novel.platform" /></label>
            <label class="nw-field"><span>叙事视角</span><el-input v-model="novel.pov" /></label>
          </div>
          <label class="nw-field"><span>核心梗 / 简介</span><el-input v-model="novel.premise" type="textarea" :rows="3" /></label>
          <label class="nw-field"><span>世界观总览</span><el-input v-model="novel.world_summary" type="textarea" :rows="3" /></label>
          <label class="nw-field"><span>本书文风约束（每次 AI 写作与去味时自动注入）</span><el-input v-model="novel.style_rules" type="textarea" :rows="4" placeholder="例如：对话短促有力、禁止抒情说教、多写器物与环境白描…" /></label>
          <div class="ns-export-bar">
            <el-button type="primary" @click="saveNovelMeta">保存全部设置</el-button>
            <el-button plain @click="exportBook('txt')"><IconDownload :size="14" />导出整书 TXT</el-button>
            <el-button plain @click="exportBook('md')"><IconDownload :size="14" />导出完整 Markdown 作品圣经</el-button>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
