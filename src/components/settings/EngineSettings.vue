<script setup>
import { ref, computed, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { IconUpload, IconTrash, IconRefresh, IconPackageImport, IconCircleCheck, IconCircleDashed } from '@tabler/icons-vue'

const engines = ref([]), packs = ref([]), dropDirectory = ref(''), loading = ref(true), problem = ref(''), busy = ref(''), progress = ref(0), fileInput = ref(null)
const sources = { imported: '已导入', bundled: '安装时已装', system: '使用本机已安装' }

async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(data.error || '操作失败')
  return data
}
async function load() {
  loading.value = true
  problem.value = ''
  try { const data = await api('/api/engines'); engines.value = data.engines; packs.value = data.packs; dropDirectory.value = data.dropDirectory }
  catch (error) { problem.value = error.message }
  finally { loading.value = false }
}
onMounted(load)

const size = bytes => bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + ' GB' : Math.max(1, Math.round(bytes / 1024 ** 2)) + ' MB'
const used = computed(() => engines.value.reduce((sum, e) => sum + (e.size || 0), 0))
const ready = computed(() => engines.value.filter(e => e.source).length)
// 扫描到、且尚未装上同版本的引擎包
const pending = computed(() => packs.value.filter(p => !p.error && !p.current))

async function run(name, job) {
  if (busy.value) return
  busy.value = name
  try { await job() } catch (error) { if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message) }
  finally { busy.value = ''; progress.value = 0 }
}
const done = result => { ElMessage.success(`已安装${result.name}${result.version ? ' ' + result.version : ''}，无需重启`); return load() }

const installLocal = pack => run('local:' + pack.file, async () => {
  done(await api('/api/engines/import-local', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file: pack.file }) }))
})
const installAll = () => run('all', async () => {
  for (const pack of pending.value) {
    busy.value = 'local:' + pack.file
    await api('/api/engines/import-local', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file: pack.file }) })
  }
  ElMessage.success('引擎已全部安装')
  await load()
})

function pick() { fileInput.value.value = ''; fileInput.value.click() }
// 用 XHR 才能拿到上传进度；引擎包可能有几百 MB
const upload = event => run('upload', async () => {
  const file = event.target.files?.[0]
  if (!file) return
  const form = new FormData()
  form.append('file', file)
  const result = await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/engines/import')
    xhr.upload.onprogress = e => { if (e.lengthComputable) progress.value = Math.round(e.loaded / e.total * 100) }
    xhr.upload.onload = () => { progress.value = 100 }
    xhr.onload = () => { let data = {}; try { data = JSON.parse(xhr.responseText) } catch {} xhr.status < 300 ? resolve(data) : reject(Error(data.error || '导入失败')) }
    xhr.onerror = () => reject(Error('上传中断，请重试'))
    xhr.send(form)
  })
  await done(result)
})

const remove = engine => run('remove:' + engine.id, async () => {
  await ElMessageBox.confirm(`卸载「${engine.name}」后，相关转换功能将不可用，需要时可重新导入引擎包。`, '卸载引擎', { confirmButtonText: '卸载', cancelButtonText: '取消', type: 'warning', confirmButtonClass: 'el-button--danger' })
  await api('/api/engines/' + encodeURIComponent(engine.id), { method: 'DELETE' })
  ElMessage.success('已卸载')
  await load()
})
</script>

<template>
  <div class="engine-settings">
    <div class="settings-panel">
      <div class="settings-panel-text">
        <strong>离线引擎包</strong>
        <span>文档、音视频和 PDF 转换引擎体积较大，不随核心程序安装。把 <code>.wbpack</code> 引擎包放到安装包旁的 engines 文件夹或下方目录后刷新，或直接选择文件导入，全程无需联网。</span>
      </div>
      <div class="settings-panel-actions">
        <el-button type="primary" :loading="busy === 'upload'" :disabled="!!busy && busy !== 'upload'" @click="pick"><IconUpload :size="15" />{{ busy === 'upload' ? (progress < 100 ? `上传 ${progress}%` : '正在解压…') : '选择引擎包导入' }}</el-button>
        <el-button :disabled="!!busy" @click="load"><IconRefresh :size="15" />刷新</el-button>
        <input ref="fileInput" type="file" accept=".wbpack" hidden @change="upload" />
      </div>
    </div>

    <p v-if="loading" class="settings-muted" role="status">正在检查引擎…</p>
    <el-alert v-else-if="problem" :title="problem" type="error" :closable="false" show-icon />
    <template v-else>
      <div v-if="pending.length" class="engine-found">
        <div class="backup-list-head">
          <div><strong>发现 {{ pending.length }} 个可安装的引擎包</strong><small>安装需要解压，较大的引擎可能需要一两分钟</small></div>
          <el-button v-if="pending.length > 1" text type="primary" :loading="busy === 'all'" :disabled="!!busy && busy !== 'all'" @click="installAll"><IconPackageImport :size="15" />全部安装</el-button>
        </div>
        <ul class="engine-list">
          <li v-for="pack in pending" :key="pack.file">
            <div class="engine-main"><strong>{{ pack.engine }}</strong><small>{{ pack.name }}{{ pack.version ? ' · ' + pack.version : '' }} · {{ size(pack.size) }}{{ pack.installed ? ' · 将替换已安装版本' : '' }}</small></div>
            <el-button size="small" type="primary" plain :loading="busy === 'local:' + pack.file" :disabled="!!busy && busy !== 'local:' + pack.file && busy !== 'all'" @click="installLocal(pack)">{{ pack.installed ? '更新' : '安装' }}</el-button>
          </li>
        </ul>
      </div>
      <p v-for="pack in packs.filter(p => p.error)" :key="pack.file" class="config-hint engine-bad">{{ pack.name }}：{{ pack.error }}</p>

      <div class="backup-list-head">
        <div><strong>转换引擎</strong><small>{{ ready }} / {{ engines.length }} 可用{{ used ? ' · 占用 ' + size(used) : '' }}</small></div>
      </div>
      <ul class="engine-list">
        <li v-for="engine in engines" :key="engine.id" :class="{ 'is-missing': !engine.source }">
          <component :is="engine.source ? IconCircleCheck : IconCircleDashed" :size="18" class="engine-state" aria-hidden="true" />
          <div class="engine-main">
            <strong>{{ engine.name }} <span class="engine-vendor">{{ engine.vendor }}</span></strong>
            <small>{{ engine.features }}</small>
            <small class="engine-meta">{{ engine.source ? sources[engine.source] : `未安装 · 需要 ${engine.id}.wbpack` }}{{ engine.version ? ' · ' + engine.version : '' }}{{ engine.size ? ' · ' + size(engine.size) : '' }}</small>
          </div>
          <el-button v-if="engine.removable" text size="small" type="danger" :loading="busy === 'remove:' + engine.id" :disabled="!!busy && busy !== 'remove:' + engine.id" :aria-label="'卸载' + engine.name" @click="remove(engine)"><IconTrash :size="15" /></el-button>
        </li>
      </ul>
      <p v-if="dropDirectory" class="config-hint backup-directory">引擎包目录：{{ dropDirectory }}</p>
    </template>
  </div>
</template>
