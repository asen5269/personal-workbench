<script setup>
// 提取字幕（语音转文字）：提交转写任务、轮询进度、展示带时间的字幕行，可复制、下载 SRT/TXT、存为每日笔记。
// source：{ mediaId } 或 { libraryId }；title 用于默认热词、文件名和笔记标题。
// 来自解析结果的视频（有 historyId）转写完成后，后端会自动把字幕存进那条解析历史；saved 为 true 时，打开弹窗直接显示已保存的字幕。
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { ElMessage, ElProgress, ElSwitch } from 'element-plus'
import { useRouter } from 'vue-router'
import { IconMicrophone, IconCopy, IconDownload, IconNotebook, IconAlertTriangle, IconPlayerStop, IconWand, IconRefresh, IconSparkles, IconArrowBackUp, IconBook } from '@tabler/icons-vue'
import AppDialog from './AppDialog.vue'
import SaveToObsidianDialog from './knowledge/SaveToObsidianDialog.vue'
import { openSettings } from '../state/ui.js'
import { rewriteHandoff } from '../state/rewrite.js'
import { readAiConfig, aiConfigured } from '../state/ai-config.js'
import { trackTranscribeJob } from '../state/transcribe-jobs.js'

const router = useRouter()

const props = defineProps({ modelValue: Boolean, source: { type: Object, default: null }, title: { type: String, default: '' }, historyId: { type: Number, default: null }, videoIndex: { type: Number, default: 0 }, saved: Boolean })
const emit = defineEmits(['update:modelValue', 'saved'])

const status = ref(null), hotwords = ref(''), diarize = ref(false), speakerCount = ref(0), job = ref(null), error = ref(''), saving = ref(false), elapsed = ref(0)
let timer = 0, polling = 0
const running = computed(() => job.value?.status === 'running')
const result = computed(() => job.value?.status === 'done' ? job.value.result : null)
const speakers = computed(() => result.value?.speakers || [])
const speakerMap = computed(() => new Map(speakers.value.map((s, idx) => [s.id, { name: s.name || s.id, idx }])))
const speakerName = id => speakerMap.value.get(id)?.name || id
const speakerIdx = id => (speakerMap.value.get(id)?.idx ?? 0) % 6
const editingSpeaker = ref(''), editingName = ref('')
function beginRename(s) { editingSpeaker.value = s.id; editingName.value = s.name }
async function commitRename(s) {
  if (editingSpeaker.value !== s.id) return
  const name = editingName.value.trim().slice(0, 24)
  editingSpeaker.value = ''
  if (!name || name === s.name) return
  const nextSpeakers = speakers.value.map(item => item.id === s.id ? { ...item, name } : item)
  job.value = { ...job.value, result: { ...result.value, speakers: nextSpeakers } }
  try {
    const saved = job.value.savedTo
    const data = await api('/api/transcribe/speakers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId: job.value.id || undefined, historyId: saved?.historyId, index: saved?.index, speakers: nextSpeakers }) })
    job.value = { ...job.value, result: data.result }
  } catch (e) { ElMessage.error(e.message) }
}
const flagged = computed(() => result.value?.lines.filter(l => l.flag).length || 0)
const fileName = computed(() => (props.title || '转写').replace(/#\S+/g, '').trim().slice(0, 40) || '转写')
// 提取音频占前 30%，识别占后 70%
const percent = computed(() => { const j = job.value; if (!j) return 0; if (j.status === 'done') return 100; if (j.total) return Math.round(30 + j.done / j.total * 70); return Math.round((j.extract || 0) * 30) })
const waiting = computed(() => running.value && !job.value.total && !job.value.extract)

// AI 纠错：纠错后的文字替换 lines，识别原文留在 rawLines（两者一一对应），可以还原
const correcting = ref(false)
let correctAbort = null
const corrected = computed(() => result.value?.rawLines ? result.value.corrected || {} : null)
const isFixed = i => !!result.value?.rawLines && result.value.rawLines[i]?.text !== result.value.lines[i]?.text
async function correctRequest(payload) {
  correctAbort = new AbortController()
  const saved = job.value.savedTo
  const data = await api('/api/transcribe/correct', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: correctAbort.signal, body: JSON.stringify({ ...payload, jobId: job.value.id || undefined, historyId: saved?.historyId, index: saved?.index, title: props.title }) })
  job.value = { ...job.value, result: data.result }
  return data.result
}
async function correct() {
  if (correcting.value) return
  const config = readAiConfig()
  if (!aiConfigured(config)) { ElMessage.warning('还没有配置大模型接口，请先在“设置 → 模型配置”里填写'); emit('update:modelValue', false); openSettings('models', 'chat'); return }
  correcting.value = true
  try {
    const next = await correctRequest({ config })
    const n = next.corrected?.changed || 0
    n ? ElMessage.success(`已纠正 ${n} 处，改动的行已标出，可以还原`) : ElMessage.info('没有发现需要纠正的地方')
  } catch (e) { if (e.name !== 'AbortError') ElMessage.error(e.message) } finally { correcting.value = false }
}
async function revert() {
  try { await correctRequest({ revert: true }); ElMessage.success('已还原为识别原文') } catch (e) { ElMessage.error(e.message) }
}

// 与后端 hotwordsFromTitle 一致：话题标签与书名号里的词
const defaultHotwords = title => [...new Set([...String(title).matchAll(/#([^#\s@]{2,12})/g), ...String(title).matchAll(/[《【「]([^》】」]{2,12})[》】」]/g)].map(m => m[1]))].slice(0, 10).join(' ')

async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(Error(data.error || '操作失败'), { engine: data.engine })
  return data
}

watch(() => props.modelValue, async open => {
  if (!open) return
  if (job.value && props.source && job.value.key === JSON.stringify(props.source)) return
  job.value = null; error.value = ''; hotwords.value = defaultHotwords(props.title)
  try { status.value = await api('/api/transcribe/status') } catch (e) { error.value = e.message }
  // 刷新页面时后台任务还在跑（或刚跑完）：接着看进度，不让用户重新提取
  if (await resumeJob()) return
  // 这个视频之前提取过字幕：直接显示保存下来的结果（要重新提取点“重新提取”）
  if (props.saved && props.historyId != null) {
    try { job.value = { ...(await api(`/api/transcribe/saved/${props.historyId}/${props.videoIndex}`)), key: JSON.stringify(props.source) } } catch {}
  }
}, { immediate: true })

// 转写任务保存在后端内存里，页面刷新后前端靠这里记下的任务编号接上；按“解析记录 + 第几个视频”区分
const jobKey = () => props.historyId == null ? '' : `workbench-transcribe-job:${props.historyId}:${props.videoIndex}`
const rememberJob = id => { const key = jobKey(); if (!key) return; try { id ? sessionStorage.setItem(key, id) : sessionStorage.removeItem(key) } catch {} }
async function resumeJob() {
  const key = jobKey()
  let id = ''
  try { id = key ? sessionStorage.getItem(key) || '' : '' } catch {}
  if (!id) return false
  try {
    const data = await api('/api/transcribe/' + id)
    if (data.status === 'running') {
      job.value = { ...data, key: JSON.stringify(props.source) }
      trackTranscribeJob(id, props.title)
      elapsed.value = Math.floor((Date.now() - data.started) / 1000)
      clearInterval(timer); timer = setInterval(() => elapsed.value++, 1000)
      poll(id)
      return true
    }
    // 已经结束：成功的字幕在解析历史里有保存，由调用方去读；失败的、取消的丢掉
  } catch {}
  rememberJob('')
  return false
}

async function start() {
  error.value = ''
  try {
    const { id } = await api('/api/transcribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...props.source, hotwords: hotwords.value, diarize: diarize.value, speakers: diarize.value ? speakerCount.value : 0 }) })
    job.value = { id, status: 'running', stage: '提取音频', key: JSON.stringify(props.source) }
    rememberJob(id)
    trackTranscribeJob(id, props.title)
    elapsed.value = 0
    clearInterval(timer); timer = setInterval(() => elapsed.value++, 1000)
    poll(id)
  } catch (e) { error.value = e.message; if (e.engine) status.value = { ...status.value, available: false } }
}
async function poll(id) {
  const token = ++polling
  while (token === polling) {
    try {
      const data = await api('/api/transcribe/' + id)
      if (token !== polling) return
      job.value = { ...data, key: job.value?.key }
      if (data.status !== 'running') { clearInterval(timer); rememberJob(''); if (data.status === 'failed') error.value = data.error; if (data.savedTo) emit('saved'); return }
    } catch (e) { error.value = e.message; clearInterval(timer); job.value = null; return }
    await new Promise(r => setTimeout(r, 800))
  }
}
async function cancel() {
  if (!job.value) return
  polling++; clearInterval(timer); rememberJob('')
  await fetch('/api/transcribe/' + job.value.id, { method: 'DELETE' }).catch(() => {})
  job.value = null
}
onBeforeUnmount(() => { polling++; clearInterval(timer); correctAbort?.abort() })

const time = ms => { const s = Math.floor(ms / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` }
const plain = () => {
  const lines = result.value.lines
  if (!lines.some(l => l.speaker)) return lines.map(l => l.text).join('').replace(/([。？！])/g, '$1\n').trim()
  const turns = []
  for (const l of lines) {
    const spk = l.speaker || ''
    if (!turns.length || turns[turns.length - 1].speaker !== spk) turns.push({ speaker: spk, text: l.text })
    else turns[turns.length - 1].text += l.text
  }
  return turns.map(t => `${t.speaker ? speakerName(t.speaker) + '：' : ''}${t.text}`).join('\n\n').trim()
}
async function copy() { try { await navigator.clipboard.writeText(plain()); ElMessage.success('已复制全文') } catch { ElMessage.error('复制失败') } }
function download(format) {
  const a = document.createElement('a')
  // 已存进解析历史的字幕不会过期，优先用保存下来的；没有保存的才用内存里的任务
  const saved = job.value.savedTo
  const base = saved ? `/api/transcribe/saved/${saved.historyId}/${saved.index}` : `/api/transcribe/${job.value.id}`
  a.href = `${base}/export?format=${format}&name=${encodeURIComponent(fileName.value)}`
  document.body.append(a); a.click(); a.remove()
}
const escape = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
async function saveNote() {
  saving.value = true
  try {
    const id = crypto.randomUUID()
    const paragraphs = plain().split('\n').map(p => `<p>${escape(p)}</p>`).join('')
    const metaText = `${props.title || ''}${props.title ? ' · ' : ''}语音转写，${time(result.value.duration * 1000)}${job.value.hotwords ? '，热词：' + job.value.hotwords : ''}`
    const meta = `<p><em>${escape(metaText)}</em></p>`
    // 笔记同时存纯文字（content，用于搜索和摘要）和富文本（contentHtml，编辑器显示用）；只写 HTML 到 content 会让编辑器把标签原样显示出来
    await api('/api/notes/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, title: '转写 · ' + fileName.value, category: '转写稿', content: [metaText, ...plain().split('\n')].join('\n'), contentHtml: meta + paragraphs }) })
    ElMessage.success('已存为每日笔记（转写稿分类）')
  } catch (e) { ElMessage.error(e.message) } finally { saving.value = false }
}
// 把转写出的文字稿带到“稿子转写”页面继续整理、改写
function toRewrite() {
  rewriteHandoff.value = { text: plain(), title: fileName.value }
  emit('update:modelValue', false)
  router.push({ name: 'rewrite' })
}
function goEngines() { emit('update:modelValue', false); openSettings('engines') }
const obsidianOpen = ref(false), obsidianContent = ref('')
function openSaveObsidian() {
  if (!result.value?.lines?.length) return
  const now = new Date().toLocaleString('zh-CN', { hour12: false })
  const title = fileName.value || '视频字幕'
  const timed = result.value.lines.map(l => `- \`${time(l.start)}\`${l.speaker ? ` **${speakerName(l.speaker)}**：` : ' '}${l.text}`).join('\n')
  obsidianContent.value = [
    '---',
    `title: "${title.replace(/"/g, '\\"')}"`,
    `duration: "${time(result.value.duration * 1000)}"`,
    job.value?.hotwords ? `hotwords: "${String(job.value.hotwords).replace(/"/g, '\\"')}"` : null,
    `archived: ${now}`,
    'tags: [字幕归档, 语音转写]',
    '---',
    '',
    `# ${title}`,
    '',
    '## 文字稿',
    '',
    plain(),
    '',
    '## 时间轴字幕',
    '',
    timed,
    '',
  ].filter(v => v !== null).join('\n')
  obsidianOpen.value = true
}
</script>

<template>
  <AppDialog :model-value="modelValue" title="提取字幕" :description="title ? title.slice(0, 60) : '把视频或音频里的普通话提取成文字稿和字幕'" :width="720" @update:model-value="emit('update:modelValue', $event)">
    <div class="transcribe">
      <template v-if="status && !status.available">
        <el-alert type="info" :closable="false" show-icon :title="!status.asr ? '还没有安装语音转文字引擎' : '还需要音视频处理引擎（FFmpeg）来提取音频'">
          <p class="transcribe-hint">引擎完全在本机运行，不上传任何内容。在“设置 → 转换引擎”中导入 {{ !status.asr ? 'asr' : 'media' }}.wbpack 即可。</p>
          <el-button size="small" type="primary" @click="goEngines">去导入引擎</el-button>
        </el-alert>
      </template>

      <template v-else-if="!job || job.status === 'failed' || job.status === 'cancelled'">
        <el-form label-position="top" @submit.prevent="start">
          <el-form-item label="热词（可选）">
            <el-input v-model="hotwords" placeholder="人名、账号名、品牌、专有名词，用空格分隔" clearable :maxlength="200" />
            <p class="transcribe-hint">能减少同音错字，例如把“孙江”纠正为“森森酱”。默认取自标题里的话题标签。</p>
          </el-form-item>
          <el-form-item label="多人播客 / 访谈">
            <div class="transcribe-diarize">
              <div class="transcribe-diarize-row">
                <ElSwitch v-model="diarize" :disabled="!status?.diarize" />
                <span class="transcribe-diarize-label">区分不同说话人</span>
                <el-select v-if="diarize" v-model="speakerCount" size="small" style="width: 112px">
                  <el-option :value="0" label="自动识别" />
                  <el-option :value="2" label="2 人" />
                  <el-option :value="3" label="3 人" />
                  <el-option :value="4" label="4 人" />
                  <el-option :value="5" label="5 人" />
                  <el-option :value="6" label="6 人" />
                </el-select>
              </div>
              <p class="transcribe-hint">{{ status?.diarize ? '使用本地 CAM++ 声纹模型按声音区分主持人与嘉宾，转写后支持点击改名。' : '当前语音引擎包暂未内置声纹分离模型。' }}</p>
            </div>
          </el-form-item>
        </el-form>
        <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
        <p class="transcribe-hint">仅支持普通话（可夹杂英文）。在本机运行，6 分钟的视频大约 10–20 秒。</p>
      </template>

      <div v-else-if="running" class="transcribe-progress" role="status" aria-live="polite">
        <IconMicrophone :size="28" class="transcribe-icon" />
        <strong>{{ job.stage }}{{ job.total ? `（${job.done} / ${job.total} 段）` : job.extract ? `（${Math.round(job.extract * 100)}%）` : '…' }}</strong>
        <ElProgress :percentage="waiting ? 30 : percent" :indeterminate="waiting" :duration="2" :show-text="false" :stroke-width="6" />
        <span>已用时 {{ elapsed }} 秒</span>
      </div>

      <template v-else-if="result">
        <div class="transcribe-summary">
          <span>{{ result.lines.length }} 行 · 音频 {{ time(result.duration * 1000) }} · 用时 {{ Math.round(job.seconds) }} 秒</span>
          <span v-if="job.hotwords">热词：{{ job.hotwords }}</span>
          <span class="transcribe-correct">
            <template v-if="corrected">已用 {{ corrected.model }} 纠正 {{ corrected.changed || 0 }} 处
              <el-button text size="small" :disabled="correcting" @click="revert"><IconArrowBackUp :size="14" />还原原文</el-button>
            </template>
            <el-button text size="small" type="primary" :loading="correcting" :disabled="!result.lines.length" title="用大模型纠正同音字、专有名词等识别错误，不改时间轴" @click="correct"><IconSparkles v-if="!correcting" :size="14" />{{ correcting ? '正在纠错…' : corrected ? '重新纠错' : 'AI 纠错' }}</el-button>
          </span>
        </div>
        <div v-if="speakers.length" class="transcribe-speakers">
          <span class="transcribe-speakers-title">说话人（点击改名）：</span>
          <template v-for="s in speakers" :key="s.id">
            <input v-if="editingSpeaker === s.id" v-model="editingName" class="transcribe-spk-input" :data-spk="speakerIdx(s.id)" maxlength="24" autofocus @blur="commitRename(s)" @keydown.enter.prevent="commitRename(s)" @keydown.esc="editingSpeaker = ''" />
            <button v-else type="button" class="transcribe-spk-chip" :data-spk="speakerIdx(s.id)" @click="beginRename(s)">{{ s.name }}</button>
          </template>
        </div>
        <el-alert v-if="flagged" type="warning" :closable="false" show-icon :title="`有 ${flagged} 行可能是背景音乐或音效被识别成了字，已标黄，请对照视频确认`" />
        <el-alert v-if="!result.lines.length" type="info" :closable="false" show-icon title="没有识别到说话内容，可能是纯音乐或无人声" />
        <ol v-else class="transcribe-lines">
          <li v-for="(line, i) in result.lines" :key="i" :class="{ 'is-flagged': line.flag, 'is-fixed': isFixed(i), 'is-turn': i > 0 && line.speaker && line.speaker !== result.lines[i - 1].speaker }" :title="isFixed(i) ? '识别原文：' + result.rawLines[i].text : undefined">
            <time>{{ time(line.start) }}</time>
            <div class="transcribe-line-body">
              <span v-if="line.speaker" class="transcribe-spk" :data-spk="speakerIdx(line.speaker)">{{ speakerName(line.speaker) }}</span>
              <span>{{ line.text }}</span>
            </div>
            <IconAlertTriangle v-if="line.flag" :size="14" aria-label="可能识别有误" />
          </li>
        </ol>
        <p class="transcribe-hint">时间按句子估算，不是逐字对齐。</p>
      </template>
    </div>

    <template #footer>
      <template v-if="status && !status.available"><el-button @click="emit('update:modelValue', false)">关闭</el-button></template>
      <template v-else-if="running"><el-button @click="cancel"><IconPlayerStop :size="15" />取消</el-button></template>
      <template v-else-if="result">
        <div class="transcribe-foot">
          <el-button text class="transcribe-redo" @click="job = null"><IconRefresh :size="15" />重新提取</el-button>
          <div class="transcribe-tools" role="group" aria-label="复制和导出">
            <el-button text title="复制全文" aria-label="复制全文" :disabled="!result.lines.length" @click="copy"><IconCopy :size="15" />复制</el-button>
            <el-button text title="下载 SRT 字幕" aria-label="下载 SRT 字幕" :disabled="!result.lines.length" @click="download('srt')"><IconDownload :size="15" />SRT</el-button>
            <el-button text title="下载 TXT 文字稿" aria-label="下载 TXT 文字稿" :disabled="!result.lines.length" @click="download('txt')"><IconDownload :size="15" />TXT</el-button>
          </div>
          <div class="transcribe-actions">
            <el-button :disabled="!result.lines.length" @click="toRewrite"><IconWand :size="15" />转写成稿子</el-button>
            <el-button :disabled="!result.lines.length" @click="openSaveObsidian"><IconBook :size="15" />存入 Obsidian</el-button>
            <el-button type="primary" :loading="saving" :disabled="!result.lines.length" @click="saveNote"><IconNotebook :size="15" />存为笔记</el-button>
          </div>
        </div>
      </template>
      <template v-else>
        <el-button @click="emit('update:modelValue', false)">取消</el-button>
        <el-button type="primary" :disabled="!status || !source" @click="start"><IconMicrophone :size="15" />开始提取</el-button>
      </template>
    </template>
  </AppDialog>
  <SaveToObsidianDialog v-model="obsidianOpen" :default-title="fileName || '视频字幕'" default-dir="字幕归档" :default-content="obsidianContent" storage-key="transcribe" />
</template>

<style>
.transcribe { display: flex; flex-direction: column; gap: 12px; }
.transcribe-hint { margin: 6px 0 0; font-size: 12px; line-height: 1.7; color: var(--color-muted); }
.transcribe .el-alert .transcribe-hint { margin-bottom: 8px; }
.transcribe-progress { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 28px 12px; text-align: center; }
.transcribe-progress .el-progress { width: min(360px, 100%); }
.transcribe-progress span { font-size: 12px; color: var(--color-muted); }
.transcribe-icon { color: var(--color-accent); }
.transcribe-summary { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; font-size: 12px; color: var(--color-muted); }
.transcribe-lines { max-height: min(52vh, 460px); margin: 0; padding: 4px; overflow: auto; list-style: none; border-radius: var(--radius-control); background: var(--color-sunken); }
.transcribe-lines li { display: grid; grid-template-columns: 44px 1fr auto; align-items: baseline; gap: 10px; padding: 5px 8px; border-radius: var(--radius-small); font-size: 14px; line-height: 1.65; }
.transcribe-lines time { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--color-muted); }
.transcribe-lines li.is-fixed { background: color-mix(in srgb, var(--color-accent) 14%, transparent); }
.transcribe-lines li.is-flagged { background: var(--color-warning-soft); }
.transcribe-lines li.is-turn { margin-top: 6px; padding-top: 8px; border-top: 1px solid color-mix(in srgb, var(--color-ink) 8%, transparent); }
.transcribe-line-body { display: inline; }
.transcribe-diarize { display: flex; flex-direction: column; width: 100%; }
.transcribe-diarize-row { display: flex; align-items: center; gap: 10px; min-height: 32px; }
.transcribe-diarize-label { font-size: 13px; color: var(--color-ink); }
.transcribe-speakers { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; }
.transcribe-speakers-title { color: var(--color-muted); }
.transcribe-spk, .transcribe-spk-chip, .transcribe-spk-input {
  display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; font-size: 12px; font-weight: 500; line-height: 1.5; border: none;
}
.transcribe-spk { margin-right: 6px; vertical-align: 1px; }
.transcribe-spk-chip { cursor: pointer; transition: filter 0.15s; }
.transcribe-spk-chip:hover { filter: brightness(0.94); }
.transcribe-spk-input { width: 92px; outline: 2px solid var(--color-accent); }
[data-spk="0"] { background: rgba(20, 148, 125, 0.14); color: #0f766e; }
[data-spk="1"] { background: rgba(79, 70, 229, 0.13); color: #4338ca; }
[data-spk="2"] { background: rgba(217, 119, 6, 0.15); color: #b45309; }
[data-spk="3"] { background: rgba(225, 29, 72, 0.13); color: #be123c; }
[data-spk="4"] { background: rgba(147, 51, 234, 0.13); color: #7e22ce; }
[data-spk="5"] { background: rgba(2, 132, 199, 0.14); color: #0369a1; }
.transcribe-correct { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; }
.transcribe-correct .el-button { margin: 0; }
.transcribe-correct svg { margin-right: 3px; }
.transcribe-lines li.is-flagged svg { color: var(--color-warning); }
.el-dialog__footer .el-button svg { margin-right: 4px; }
@media (max-width: 600px) { .el-dialog__footer .el-button { margin: 4px 0 0 6px; } }
/* 转写完成后的底部操作：左边“重新转写”和复制/导出（分段样式的一组），右边主要操作；放不下时分成两行 */
.transcribe-foot { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; width: 100%; }
.el-dialog__footer .transcribe-foot .el-button { margin: 0; }
.transcribe-redo { color: var(--color-muted); }
.transcribe-tools { display: inline-flex; margin-right: auto; padding: 2px; border-radius: 11px; background: color-mix(in srgb, var(--color-ink) 8%, transparent); }
.transcribe-tools .el-button { height: 30px; padding: 0 12px; border-radius: 9px; color: var(--color-ink); }
.transcribe-tools .el-button:hover:not(:disabled) { background: var(--color-surface); }
.transcribe-tools .el-button:disabled { opacity: 0.45; }
.transcribe-actions { display: flex; gap: 8px; }
@media (max-width: 600px) {
  .transcribe-tools { margin-right: 0; flex: 1 1 100%; }
  .transcribe-tools .el-button { flex: 1; }
  .transcribe-actions { flex: 1 1 100%; }
  .transcribe-actions .el-button { flex: 1; }
}
</style>
