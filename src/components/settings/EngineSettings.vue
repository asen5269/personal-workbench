<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage, ElMessageBox, ElProgress } from 'element-plus'
import { IconUpload, IconTrash, IconRefresh, IconPackageImport, IconCircleCheck, IconCircleDashed, IconCloudDownload, IconCpu } from '@tabler/icons-vue'

const engines = ref([]), packs = ref([]), dropDirectory = ref(''), loading = ref(true), problem = ref(''), busy = ref(''), progress = ref(0), fileInput = ref(null)
const sources = { imported: '已导入', bundled: '随应用安装', system: '本机已安装' }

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
onMounted(async () => { await load(); const { job } = await api('/api/engines/download').catch(() => ({})); if (job && ['downloading', 'verifying', 'installing'].includes(job.state)) { dl.value = job; poll() } })
onBeforeUnmount(() => clearTimeout(timer))

const remote = ref(null), remoteError = ref(''), checking = ref(false), dl = ref(null)
let timer = 0
const active = computed(() => !!dl.value && ['downloading', 'verifying', 'installing'].includes(dl.value.state))
const available = computed(() => (remote.value || []).filter(e => !e.current))
async function checkOnline() {
  if (checking.value) return
  checking.value = true; remoteError.value = ''
  try { remote.value = (await api('/api/engines/online')).engines; if (!available.value.length) ElMessage.success('在线引擎都是最新的') }
  catch (error) { remote.value = null; remoteError.value = error.message }
  finally { checking.value = false }
}
async function poll() {
  clearTimeout(timer)
  try { dl.value = (await api('/api/engines/download')).job } catch { dl.value = null }
  if (active.value) { timer = setTimeout(poll, 700); return }
  const job = dl.value
  if (job?.state === 'done') { ElMessage.success(`已安装${job.name}${job.version ? ' ' + job.version : ''}，无需重启`); await load(); await checkOnline() }
  else if (job?.state === 'error' || job?.state === 'cancelled') ElMessage.warning(job.error || '下载已取消')
}
async function startDownload(entry) {
  if (active.value || busy.value) return
  try { dl.value = (await api('/api/engines/download', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: entry.id }) })); poll() }
  catch (error) { ElMessage.error(error.message) }
}
const cancelDownload = async () => { await api('/api/engines/download/cancel', { method: 'POST' }).catch(() => {}); poll() }
const percent = job => job.total ? Math.min(100, Math.floor(job.received / job.total * 100)) : 0
const stage = job => job.state === 'downloading' ? `下载中 ${percent(job)}%（${size(job.received)} / ${size(job.total)}）` : job.state === 'verifying' ? '正在校验…' : '正在解压安装…'

const size = bytes => bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + ' GB' : Math.max(1, Math.round(bytes / 1024 ** 2)) + ' MB'
const used = computed(() => engines.value.reduce((sum, e) => sum + (e.size || 0), 0))
const ready = computed(() => engines.value.filter(e => e.source).length)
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
  <div class="stg-stack">
    <div class="stg-banner is-column">
      <div class="stg-banner-top">
        <span class="stg-banner-icon" aria-hidden="true"><IconCpu :size="20" /></span>
        <div class="stg-banner-text">
          <strong>离线引擎包管理</strong>
          <span>文档、音视频与 PDF 转换引擎体积较大，不随核心程序安装。可点击在线下载（下载后自动校验），或将 <code>.wbpack</code> 引擎包放入目录后刷新 / 手动导入。</span>
        </div>
      </div>
      <div class="stg-banner-actions">
        <el-button type="primary" :loading="checking" :disabled="!!busy || active" @click="checkOnline"><IconCloudDownload :size="15" />在线获取</el-button>
        <el-button :loading="busy === 'upload'" :disabled="!!busy && busy !== 'upload'" @click="pick"><IconUpload :size="15" />{{ busy === 'upload' ? (progress < 100 ? `上传 ${progress}%` : '正在解压…') : '选择引擎包导入' }}</el-button>
        <el-button :disabled="!!busy" @click="load"><IconRefresh :size="15" />刷新</el-button>
        <input ref="fileInput" type="file" accept=".wbpack" hidden @change="upload" />
      </div>
    </div>

    <div v-if="loading" class="stg-card"><div class="stg-empty" role="status">正在检查本机引擎状态…</div></div>
    <el-alert v-else-if="problem" :title="problem" type="error" :closable="false" show-icon />
    <template v-else>
      <el-alert v-if="remoteError" :title="remoteError" type="warning" :closable="false" show-icon />

      <div v-if="active || available.length" class="stg-section">
        <div class="stg-section-head">
          <span class="stg-section-title">在线可下载引擎 <span class="stg-section-sub">支持断点续传与校验</span></span>
        </div>
        <div class="stg-card is-tinted">
          <div v-if="active" class="stg-list-row">
            <div class="stg-list-main">
              <strong>{{ dl.name }}{{ dl.version ? ' ' + dl.version : '' }}</strong>
              <small>{{ stage(dl) }}</small>
              <el-progress style="margin-top: 6px" :percentage="dl.state === 'downloading' ? percent(dl) : 100" :indeterminate="dl.state !== 'downloading'" :duration="2" :show-text="false" :stroke-width="4" />
            </div>
            <el-button v-if="dl.state === 'downloading'" size="small" @click="cancelDownload">取消</el-button>
          </div>
          <div v-for="entry in available" :key="entry.id" class="stg-list-row">
            <div class="stg-list-main">
              <strong>{{ entry.name }} <span class="stg-engine-vendor">{{ entry.vendor }}</span></strong>
              <small class="stg-tabular">{{ entry.version || '最新' }} · {{ size(entry.size) }}{{ entry.installed ? ' · 将替换已安装版本' : '' }}</small>
            </div>
            <el-button size="small" type="primary" plain :disabled="active || !!busy" @click="startDownload(entry)">{{ entry.installed ? '更新' : '下载安装' }}</el-button>
          </div>
        </div>
      </div>

      <div v-if="pending.length" class="stg-section">
        <div class="stg-section-head">
          <span class="stg-section-title">发现 {{ pending.length }} 个本地引擎包 <span class="stg-section-sub">安装时需解压</span></span>
          <el-button v-if="pending.length > 1" text type="primary" size="small" :loading="busy === 'all'" :disabled="!!busy && busy !== 'all'" @click="installAll"><IconPackageImport :size="15" />全部安装</el-button>
        </div>
        <div class="stg-card is-tinted">
          <div v-for="pack in pending" :key="pack.file" class="stg-list-row">
            <div class="stg-list-main">
              <strong>{{ pack.engine }}</strong>
              <small class="stg-tabular">{{ pack.name }}{{ pack.version ? ' · ' + pack.version : '' }} · {{ size(pack.size) }}{{ pack.installed ? ' · 将替换已安装版本' : '' }}</small>
            </div>
            <el-button size="small" type="primary" plain :loading="busy === 'local:' + pack.file" :disabled="!!busy && busy !== 'local:' + pack.file && busy !== 'all'" @click="installLocal(pack)">{{ pack.installed ? '更新' : '安装' }}</el-button>
          </div>
        </div>
      </div>

      <el-alert v-for="pack in packs.filter(p => p.error)" :key="pack.file" :title="`${pack.name}：${pack.error}`" type="warning" :closable="false" show-icon />

      <div class="stg-section">
        <div class="stg-section-head">
          <span class="stg-section-title">
            转换引擎列表
            <span class="stg-section-sub stg-tabular">{{ ready }} / {{ engines.length }} 可用{{ used ? ' · 共占用 ' + size(used) : '' }}</span>
          </span>
        </div>
        <div class="stg-card">
          <div v-for="engine in engines" :key="engine.id" class="stg-list-row" :class="{ 'is-missing': !engine.source }">
            <component :is="engine.source ? IconCircleCheck : IconCircleDashed" :size="19" class="stg-engine-state" aria-hidden="true" />
            <div class="stg-list-main">
              <strong>
                {{ engine.name }}
                <span class="stg-engine-vendor">{{ engine.vendor }}</span>
              </strong>
              <small>{{ engine.features }}</small>
              <small class="stg-tabular">
                {{ engine.source ? sources[engine.source] : `未安装 · 可在线获取或导入 ${engine.id}.wbpack` }}{{ engine.version ? ' · ' + engine.version : '' }}{{ engine.size ? ' · ' + size(engine.size) : '' }}
              </small>
            </div>
            <el-button v-if="engine.removable" text size="small" type="danger" :loading="busy === 'remove:' + engine.id" :disabled="!!busy && busy !== 'remove:' + engine.id" :aria-label="'卸载' + engine.name" @click="remove(engine)"><IconTrash :size="15" /></el-button>
          </div>
        </div>
      </div>

      <p v-if="dropDirectory" class="stg-note is-mono">引擎包目录：{{ dropDirectory }}</p>
    </template>
  </div>
</template>
