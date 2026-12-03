<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { IconCopy, IconDownload, IconRefresh, IconTrash, IconBug, IconChevronDown, IconChevronRight } from '@tabler/icons-vue'
import { clientLogs, clearClientLogs } from '../state/client-logs.js'

const route = useRoute()
const loading = ref(true)
const error = ref('')
const serverData = ref({ env: {}, items: [], publisherLastError: '', backendLogTail: '' })
const levelFilter = ref('all')
const sourceFilter = ref('all')
const keyword = ref('')
const userNote = ref('')
const expanded = ref(new Set())

const levelLabels = { error: '错误', warn: '警告', info: '信息' }
const sourceLabels = { api: '后端 API', publisher: '自媒体发布', frontend: '前端', server: '服务端' }

async function load() {
  loading.value = true
  error.value = ''
  try {
    const res = await fetch('/api/logs?limit=300')
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || '日志读取失败')
    serverData.value = data
  } catch (e) {
    error.value = e.message || '无法连接后端日志接口，当前仅展示前端本地日志'
  } finally {
    loading.value = false
  }
}

onMounted(load)

// 合并后端日志与仅保存在前端内存的本地日志（如断网时的报错），按时间倒序去重展示
const mergedItems = computed(() => {
  const serverItems = serverData.value.items || []
  const localOnly = clientLogs.filter(c =>
    !serverItems.some(s => s.source === c.source && s.message === c.message && Math.abs(s.time - c.time) < 2000)
  )
  return [...serverItems, ...localOnly].sort((a, b) => b.time - a.time)
})

const filteredItems = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return mergedItems.value.filter(item => {
    if (levelFilter.value === 'error' && item.level !== 'error') return false
    if (levelFilter.value === 'warn+' && !['error', 'warn'].includes(item.level)) return false
    if (levelFilter.value === 'info' && item.level !== 'info') return false
    if (sourceFilter.value !== 'all' && item.source !== sourceFilter.value) return false
    if (q) {
      const hay = `${item.message} ${item.source} ${JSON.stringify(item.detail || '')}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
})

const errorCount = computed(() => mergedItems.value.filter(i => i.level === 'error').length)
const warnCount = computed(() => mergedItems.value.filter(i => i.level === 'warn').length)

function formatTime(ts) {
  const d = new Date(ts)
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

function toggleDetail(id) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

function formatEntryMarkdown(item) {
  const head = `- [${formatTime(item.time)}] [${item.level.toUpperCase()}] [${item.source}] ${item.message}`
  if (!item.detail) return head
  const detailText = typeof item.detail === 'string' ? item.detail : JSON.stringify(item.detail, null, 2)
  return `${head}\n  \`\`\`json\n  ${detailText.replace(/\n/g, '\n  ')}\n  \`\`\``
}

function buildAgentReport({ errorsOnly = false } = {}) {
  const env = serverData.value.env || {}
  const lines = [
    '# 磨坊工作台 · Agent 诊断报告',
    '',
    '## 1. 环境与上下文',
    `- 生成时间：${new Date().toISOString()}`,
    `- 运行模式：${window.__WORKBENCH_DESKTOP__ || env.desktop ? 'Tauri 桌面端' : '浏览器模式'}`,
    `- 操作系统：${env.platform || navigator.platform}`,
    `- Node 版本：${env.node || '未知'}`,
    `- 服务端运行时长：${env.uptimeSec ?? '未知'} 秒`,
    `- 当前窗口：${window.innerWidth}×${window.innerHeight}（路由：${route.fullPath}）`,
  ]
  if (userNote.value.trim()) {
    lines.push('', '## 2. 用户现象描述', userNote.value.trim())
  }

  const bad = mergedItems.value.filter(i => i.level === 'error' || i.level === 'warn').slice(0, 30)
  lines.push('', `## ${userNote.value.trim() ? '3' : '2'}. 最近错误与警告（共 ${bad.length} 条）`)
  if (!bad.length) {
    lines.push('暂无错误或警告记录。')
  } else {
    for (const item of bad) lines.push(formatEntryMarkdown(item))
  }

  if (!errorsOnly) {
    const timeline = mergedItems.value.slice(0, 40)
    lines.push('', `## ${userNote.value.trim() ? '4' : '3'}. 近期完整操作时间线（最近 ${timeline.length} 条）`)
    if (!timeline.length) {
      lines.push('暂无记录。')
    } else {
      for (const item of timeline) {
        lines.push(`- [${formatTime(item.time)}] [${item.level.toUpperCase()}] [${item.source}] ${item.message}`)
      }
    }
  }

  if (serverData.value.publisherLastError) {
    lines.push('', '## 附加：自媒体引擎最近错误日志（publisher/logs/last-error.log）', '```text', serverData.value.publisherLastError, '```')
  }
  if (serverData.value.backendLogTail) {
    lines.push('', '## 附加：桌面端后台日志尾部（backend.log）', '```text', serverData.value.backendLogTail, '```')
  }
  return lines.join('\n')
}

async function copyReport(errorsOnly = false) {
  const text = buildAgentReport({ errorsOnly })
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(errorsOnly ? '已复制错误诊断报告，可直接粘贴给 Agent' : '已复制完整 Agent 诊断报告（Markdown），可直接粘贴反馈')
  } catch {
    ElMessage.error('剪贴板写入失败，请尝试点击「下载报告」')
  }
}

function downloadReport() {
  const text = buildAgentReport({ errorsOnly: false })
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  a.href = url
  a.download = `workbench-agent-report-${stamp}.md`
  a.click()
  URL.revokeObjectURL(url)
}

async function clearAll() {
  try {
    await ElMessageBox.confirm('清空当前运行日志？已保存的业务数据不会受影响。', '清空日志', {
      confirmButtonText: '清空',
      cancelButtonText: '取消',
    })
    clearClientLogs()
    await fetch('/api/logs', { method: 'DELETE' }).catch(() => {})
    await load()
    ElMessage.success('日志已清空')
  } catch {}
}
</script>

<template>
  <section class="logs-page" aria-label="运行日志">
    <header class="logs-header">
      <div>
        <h1>运行日志与诊断</h1>
        <p>自动记录前后端错误、接口异常与自媒体发布过程（已自动脱敏），一键复制结构化 Markdown 反馈给 Agent。</p>
      </div>
      <div class="logs-header-actions">
        <el-button type="primary" :icon="IconCopy" @click="copyReport(false)">复制 Agent 诊断报告</el-button>
        <el-button :icon="IconBug" @click="copyReport(true)">仅复制错误</el-button>
        <el-button :icon="IconDownload" @click="downloadReport">下载 .md</el-button>
        <el-button :icon="IconRefresh" :loading="loading" @click="load">刷新</el-button>
        <el-button text type="danger" :icon="IconTrash" @click="clearAll">清空</el-button>
      </div>
    </header>

    <div class="logs-note-box">
      <el-input
        v-model="userNote"
        type="textarea"
        :rows="2"
        maxlength="1000"
        placeholder="（可选）顺手写一句现象，例如：在抖音安全填表时，点封面这一步卡住了……复制报告时会自动带在最前面"
      />
    </div>

    <div v-if="error" class="logs-alert" role="alert">{{ error }}</div>

    <div class="logs-toolbar">
      <div class="logs-filters">
        <el-select v-model="levelFilter" size="small" style="width: 132px">
          <el-option value="all" label="全部级别" />
          <el-option value="error" :label="`仅错误 (${errorCount})`" />
          <el-option value="warn+" :label="`错误与警告 (${errorCount + warnCount})`" />
          <el-option value="info" label="仅信息" />
        </el-select>
        <el-select v-model="sourceFilter" size="small" style="width: 132px">
          <el-option value="all" label="全部来源" />
          <el-option value="publisher" label="自媒体发布" />
          <el-option value="api" label="后端 API" />
          <el-option value="frontend" label="前端" />
          <el-option value="server" label="服务端" />
        </el-select>
        <el-input v-model="keyword" size="small" clearable placeholder="搜索关键词、接口路径或报错" style="width: 260px" />
      </div>
      <div class="logs-stats">
        <el-tag size="small" type="danger" effect="light">错误 {{ errorCount }}</el-tag>
        <el-tag size="small" type="warning" effect="light">警告 {{ warnCount }}</el-tag>
        <span class="logs-muted">共 {{ filteredItems.length }} / {{ mergedItems.length }} 条</span>
      </div>
    </div>

    <div v-if="loading && !mergedItems.length" class="logs-empty">正在读取运行日志…</div>
    <div v-else-if="!filteredItems.length" class="logs-empty">当前筛选条件下暂无日志记录。</div>
    <ol v-else class="logs-list">
      <li v-for="item in filteredItems" :key="item.id" class="logs-item" :data-level="item.level">
        <div class="logs-item-row" @click="item.detail && toggleDetail(item.id)">
          <span class="logs-toggle">
            <component :is="expanded.has(item.id) ? IconChevronDown : IconChevronRight" v-if="item.detail" :size="14" />
          </span>
          <el-tag
            size="small"
            effect="light"
            :type="item.level === 'error' ? 'danger' : item.level === 'warn' ? 'warning' : 'info'"
          >
            {{ levelLabels[item.level] || item.level }}
          </el-tag>
          <span class="logs-source">{{ sourceLabels[item.source] || item.source }}</span>
          <time class="logs-time">{{ formatTime(item.time) }}</time>
          <span class="logs-message">{{ item.message }}</span>
        </div>
        <pre v-if="item.detail && expanded.has(item.id)" class="logs-detail">{{ typeof item.detail === 'string' ? item.detail : JSON.stringify(item.detail, null, 2) }}</pre>
      </li>
    </ol>

    <details v-if="serverData.publisherLastError" class="logs-extra">
      <summary>自媒体引擎最近错误日志（publisher/logs/last-error.log）</summary>
      <pre>{{ serverData.publisherLastError }}</pre>
    </details>
    <details v-if="serverData.backendLogTail" class="logs-extra">
      <summary>桌面端后台日志尾部（backend.log）</summary>
      <pre>{{ serverData.backendLogTail }}</pre>
    </details>
  </section>
</template>

<style scoped>
.logs-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px 24px 36px;
  max-width: 1180px;
}
.logs-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.logs-header h1 {
  margin: 0 0 4px;
  font-size: 20px;
  font-weight: 600;
}
.logs-header p {
  margin: 0;
  font-size: 13px;
  opacity: 0.72;
}
.logs-header-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.logs-note-box {
  border-radius: 10px;
}
.logs-alert {
  padding: 10px 14px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--el-color-danger) 12%, transparent);
  color: var(--el-color-danger);
  font-size: 13px;
}
.logs-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.logs-filters,
.logs-stats {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.logs-muted {
  font-size: 12px;
  opacity: 0.68;
}
.logs-empty {
  padding: 48px 16px;
  text-align: center;
  opacity: 0.65;
  font-size: 14px;
}
.logs-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.logs-item {
  border: 1px solid var(--border, rgba(128, 128, 128, 0.18));
  border-radius: 8px;
  background: var(--surface, rgba(255, 255, 255, 0.55));
  overflow: hidden;
}
.logs-item[data-level='error'] {
  border-color: color-mix(in srgb, var(--el-color-danger) 42%, transparent);
}
.logs-item-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font-size: 13px;
  cursor: pointer;
}
.logs-toggle {
  width: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 0.6;
  flex-shrink: 0;
}
.logs-source {
  font-size: 12px;
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(128, 128, 128, 0.12);
  flex-shrink: 0;
}
.logs-time {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  opacity: 0.65;
  flex-shrink: 0;
}
.logs-message {
  word-break: break-word;
  line-height: 1.45;
}
.logs-detail {
  margin: 0;
  padding: 10px 14px 12px 36px;
  border-top: 1px dashed var(--border, rgba(128, 128, 128, 0.18));
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 320px;
  overflow: auto;
  background: rgba(128, 128, 128, 0.05);
}
.logs-extra {
  border: 1px solid var(--border, rgba(128, 128, 128, 0.18));
  border-radius: 8px;
  padding: 10px 14px;
  font-size: 13px;
}
.logs-extra summary {
  cursor: pointer;
  font-weight: 500;
}
.logs-extra pre {
  margin: 10px 0 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 260px;
  overflow: auto;
}
</style>
