<script setup>
import { ref, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { IconDownload, IconUpload, IconRestore, IconTrash, IconDatabase } from '@tabler/icons-vue'
import { syncClientSettings, applyClientSettings } from '../../state/client-settings.js'

const items = ref([]), directory = ref(''), loading = ref(true), busy = ref(''), problem = ref(''), fileInput = ref(null)
const kinds = { auto: '自动', manual: '手动', 'before-restore': '恢复前' }

async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(data.error || '操作失败')
  return data
}
async function load() {
  loading.value = true
  problem.value = ''
  try { const data = await api('/api/backup'); items.value = data.items; directory.value = data.directory }
  catch (error) { problem.value = error.message }
  finally { loading.value = false }
}
onMounted(load)

const size = bytes => bytes > 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB'
const time = value => new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

async function run(name, job) {
  if (busy.value) return
  busy.value = name
  try { await job() } catch (error) { if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message) }
  finally { busy.value = '' }
}

function download(url) {
  const link = document.createElement('a')
  link.href = url
  link.download = ''
  document.body.append(link)
  link.click()
  link.remove()
}

const exportNow = () => run('export', async () => {
  await syncClientSettings().catch(() => {})
  download('/api/backup/export')
  ElMessage.success('正在下载备份文件')
})
const backupNow = () => run('backup', async () => {
  await syncClientSettings().catch(() => {})
  await api('/api/backup', { method: 'POST' })
  await load()
  ElMessage.success('已备份到备份目录')
})

async function confirmRestore(label) {
  await ElMessageBox.confirm(`用「${label}」覆盖当前的待办、笔记、客户档案、信息管理、书签等数据？\n恢复前会自动把当前数据另存一份，恢复错了可以再恢复回来。`, '从备份恢复', { confirmButtonText: '恢复', cancelButtonText: '取消', type: 'warning' })
}
async function finish(restored) {
  const total = Object.values(restored).reduce((sum, n) => sum + n, 0)
  await applyClientSettings().catch(() => {})
  ElMessage.success(`已恢复 ${total} 条记录，页面即将刷新`)
  setTimeout(() => location.reload(), 900)
}
const restoreFrom = item => run('restore:' + item.name, async () => {
  await confirmRestore(time(item.created) + ' 的' + kinds[item.kind] + '备份')
  const { restored } = await api('/api/backup/restore/' + encodeURIComponent(item.name), { method: 'POST' })
  await finish(restored)
})
function pick() { fileInput.value.value = ''; fileInput.value.click() }
const restoreFile = event => run('upload', async () => {
  const file = event.target.files?.[0]
  if (!file) return
  await confirmRestore(file.name)
  const { restored } = await api('/api/backup/restore', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file })
  await finish(restored)
})
const remove = item => run('delete:' + item.name, async () => {
  await ElMessageBox.confirm(`删除 ${time(item.created)} 的这份备份？删除后无法找回。`, '删除备份', { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning', confirmButtonClass: 'el-button--danger' })
  await api('/api/backup/files/' + encodeURIComponent(item.name), { method: 'DELETE' })
  await load()
})
</script>

<template>
  <div class="backup-settings">
    <div class="settings-panel">
      <div class="settings-panel-text">
        <strong>导出与导入</strong>
        <span>备份包含待办、笔记、客户档案、信息管理、书签、倒数日、订阅源和界面偏好。资料库文件与书架电子书不在其中，请另外保存。</span>
      </div>
      <div class="settings-panel-actions">
        <el-button type="primary" :loading="busy === 'export'" @click="exportNow"><IconDownload :size="15" />导出备份</el-button>
        <el-button :loading="busy === 'upload'" @click="pick"><IconUpload :size="15" />从文件恢复</el-button>
        <input ref="fileInput" type="file" accept=".zip,.db" hidden @change="restoreFile" />
      </div>
    </div>

    <div class="backup-list-head">
      <div>
        <strong>自动备份</strong>
        <small>每天自动备份一次，保留最近 14 份</small>
      </div>
      <el-button text type="primary" :loading="busy === 'backup'" @click="backupNow"><IconDatabase :size="15" />立即备份</el-button>
    </div>
    <p v-if="loading" class="settings-muted" role="status">正在读取…</p>
    <el-alert v-else-if="problem" :title="problem" type="error" :closable="false" show-icon />
    <p v-else-if="!items.length" class="settings-muted">还没有备份。启动一分钟后会自动备份第一份。</p>
    <ul v-else class="backup-list">
      <li v-for="item in items" :key="item.name">
        <span class="backup-kind" :class="'is-' + item.kind">{{ kinds[item.kind] }}</span>
        <span class="backup-time">{{ time(item.created) }}</span>
        <span class="backup-size">{{ size(item.size) }}</span>
        <span class="backup-actions">
          <el-button text size="small" :aria-label="'下载 ' + item.name" @click="download('/api/backup/files/' + encodeURIComponent(item.name))"><IconDownload :size="15" /></el-button>
          <el-button text size="small" :loading="busy === 'restore:' + item.name" :aria-label="'用 ' + item.name + ' 恢复'" @click="restoreFrom(item)"><IconRestore :size="15" />恢复</el-button>
          <el-button text size="small" type="danger" :aria-label="'删除 ' + item.name" @click="remove(item)"><IconTrash :size="15" /></el-button>
        </span>
      </li>
    </ul>
    <p v-if="directory" class="config-hint backup-directory">备份目录：{{ directory }}</p>
  </div>
</template>
