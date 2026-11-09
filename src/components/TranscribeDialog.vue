<script setup>
// 语音转文字：提交转写任务、轮询进度、展示带时间的字幕行，可复制、下载 SRT/TXT、存为每日笔记。
// source：{ mediaId } 或 { libraryId }；title 用于默认热词、文件名和笔记标题。
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { ElMessage, ElProgress } from 'element-plus'
import { IconMicrophone, IconCopy, IconDownload, IconNotebook, IconAlertTriangle, IconPlayerStop } from '@tabler/icons-vue'
import AppDialog from './AppDialog.vue'
import { openSettings } from '../state/ui.js'

const props = defineProps({ modelValue: Boolean, source: { type: Object, default: null }, title: { type: String, default: '' } })
const emit = defineEmits(['update:modelValue'])

const status = ref(null), hotwords = ref(''), job = ref(null), error = ref(''), saving = ref(false), elapsed = ref(0)
let timer = 0, polling = 0
const running = computed(() => job.value?.status === 'running')
const result = computed(() => job.value?.status === 'done' ? job.value.result : null)
const flagged = computed(() => result.value?.lines.filter(l => l.flag).length || 0)
const fileName = computed(() => (props.title || '转写').replace(/#\S+/g, '').trim().slice(0, 40) || '转写')
// 提取音频占前 30%，识别占后 70%
const percent = computed(() => { const j = job.value; if (!j) return 0; if (j.status === 'done') return 100; if (j.total) return Math.round(30 + j.done / j.total * 70); return Math.round((j.extract || 0) * 30) })
const waiting = computed(() => running.value && !job.value.total && !job.value.extract)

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
}, { immediate: true })

async function start() {
  error.value = ''
  try {
    const { id } = await api('/api/transcribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...props.source, hotwords: hotwords.value }) })
    job.value = { id, status: 'running', stage: '提取音频', key: JSON.stringify(props.source) }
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
      if (data.status !== 'running') { clearInterval(timer); if (data.status === 'failed') error.value = data.error; return }
    } catch (e) { error.value = e.message; clearInterval(timer); job.value = null; return }
    await new Promise(r => setTimeout(r, 800))
  }
}
async function cancel() {
  if (!job.value) return
  polling++; clearInterval(timer)
  await fetch('/api/transcribe/' + job.value.id, { method: 'DELETE' }).catch(() => {})
  job.value = null
}
onBeforeUnmount(() => { polling++; clearInterval(timer) })

const time = ms => { const s = Math.floor(ms / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` }
const plain = () => result.value.lines.map(l => l.text).join('').replace(/([。？！])/g, '$1\n').trim()
async function copy() { try { await navigator.clipboard.writeText(plain()); ElMessage.success('已复制全文') } catch { ElMessage.error('复制失败') } }
function download(format) {
  const a = document.createElement('a')
  a.href = `/api/transcribe/${job.value.id}/export?format=${format}&name=${encodeURIComponent(fileName.value)}`
  document.body.append(a); a.click(); a.remove()
}
const escape = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
async function saveNote() {
  saving.value = true
  try {
    const id = crypto.randomUUID()
    const paragraphs = plain().split('\n').map(p => `<p>${escape(p)}</p>`).join('')
    const meta = `<p><em>${escape(props.title || '')}${props.title ? ' · ' : ''}语音转写，${time(result.value.duration * 1000)}${job.value.hotwords ? '，热词：' + escape(job.value.hotwords) : ''}</em></p>`
    await api('/api/notes/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, title: '转写 · ' + fileName.value, category: '工作', content: meta + paragraphs }) })
    ElMessage.success('已存为每日笔记')
  } catch (e) { ElMessage.error(e.message) } finally { saving.value = false }
}
function goEngines() { emit('update:modelValue', false); openSettings('engines') }
</script>

<template>
  <AppDialog :model-value="modelValue" title="转文字" :description="title ? title.slice(0, 60) : '把视频或音频里的普通话转成文字稿和字幕'" :width="720" @update:model-value="emit('update:modelValue', $event)">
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
        </div>
        <el-alert v-if="flagged" type="warning" :closable="false" show-icon :title="`有 ${flagged} 行可能是背景音乐或音效被识别成了字，已标黄，请对照视频确认`" />
        <el-alert v-if="!result.lines.length" type="info" :closable="false" show-icon title="没有识别到说话内容，可能是纯音乐或无人声" />
        <ol v-else class="transcribe-lines">
          <li v-for="(line, i) in result.lines" :key="i" :class="{ 'is-flagged': line.flag }">
            <time>{{ time(line.start) }}</time>
            <span>{{ line.text }}</span>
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
        <el-button text @click="job = null">重新转写</el-button>
        <el-button :disabled="!result.lines.length" @click="copy"><IconCopy :size="15" />复制全文</el-button>
        <el-button :disabled="!result.lines.length" @click="download('srt')"><IconDownload :size="15" />SRT 字幕</el-button>
        <el-button :disabled="!result.lines.length" @click="download('txt')"><IconDownload :size="15" />TXT</el-button>
        <el-button type="primary" :loading="saving" :disabled="!result.lines.length" @click="saveNote"><IconNotebook :size="15" />存为笔记</el-button>
      </template>
      <template v-else>
        <el-button @click="emit('update:modelValue', false)">取消</el-button>
        <el-button type="primary" :disabled="!status || !source" @click="start"><IconMicrophone :size="15" />开始转写</el-button>
      </template>
    </template>
  </AppDialog>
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
.transcribe-lines li.is-flagged { background: var(--color-warning-soft); }
.transcribe-lines li.is-flagged svg { color: var(--color-warning); }
.el-dialog__footer .el-button svg { margin-right: 4px; }
@media (max-width: 600px) { .el-dialog__footer .el-button { margin: 4px 0 0 6px; } }
</style>
