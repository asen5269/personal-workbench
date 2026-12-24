<script setup>
// 设置 → MCP 服务：通用 MCP Client 管理（stdio / Streamable HTTP / SSE），支持本机 mcp_config.json
// 一键发现导入、粘贴 JSON 批量导入、连接测试、工具列表与调试调用；并针对 Google Flow MCP 提供
// 快捷状态检查、任务控制与一键注册 Flow 图片/视频模型到工作台。
import { ref, reactive, onMounted } from 'vue'
import { ElMessage, ElMessageBox, ElSwitch } from 'element-plus'
import {
  IconPlugConnected, IconPlus, IconFileImport, IconCode, IconRefresh,
  IconTrash, IconPencil, IconPlayerPlay, IconPlayerStop, IconTool,
  IconSparkles, IconCheck, IconLinkOff, IconChevronDown, IconChevronUp,
  IconCopy, IconServer, IconShieldLock,
} from '@tabler/icons-vue'
import { listModelEntries, upsertModelConfig, syncModelsToMcpExpose } from '../../state/model-config.js'

const servers = ref([])
const loading = ref(true)
const problem = ref('')
const busy = ref('')

// 本机发现
const discovered = ref([])
const showDiscover = ref(false)
const discovering = ref(false)

// JSON 导入
const showJsonImport = ref(false)
const jsonText = ref('')
const jsonError = ref('')

// 新增 / 编辑表单
const editing = reactive({ active: false, isNew: true })
const form = reactive({
  id: '', name: '', transport: 'stdio', command: '', argsText: '', cwd: '', envText: '', url: '', headersText: '', enabled: true,
})
const formError = ref('')

// 工具抽屉 & 调试调用
const openToolsId = ref('')
const toolsMap = reactive({})
const callState = reactive({ tool: '', argsText: '{}', running: false, output: '', isError: false })

// Flow 专属状态缓存
const flowStatusMap = reactive({})

// 对外开放（工作台作为 MCP Server）状态
const exposeLoading = ref(false)
const exposeSaving = ref(false)
const exposeData = ref(null)
const snippetTab = ref('antigravity')

async function loadExpose() {
  exposeLoading.value = true
  try {
    const data = await api('/api/mcp/expose')
    exposeData.value = data
    if (data?.config?.shareModels) {
      const synced = await syncModelsToMcpExpose()
      if (synced?.sharedModels && exposeData.value) {
        exposeData.value = { ...exposeData.value, sharedModels: synced.sharedModels }
      }
    }
  } catch {
    exposeData.value = null
  } finally {
    exposeLoading.value = false
  }
}

async function saveExpose(nextConfig) {
  exposeSaving.value = true
  try {
    const res = await api('/api/mcp/expose', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(nextConfig),
    })
    if (exposeData.value) {
      exposeData.value = { ...exposeData.value, config: res.config, sharedModels: res.sharedModels }
    }
    if (res.config.shareModels) {
      const synced = await syncModelsToMcpExpose()
      if (synced?.sharedModels && exposeData.value) {
        exposeData.value = { ...exposeData.value, sharedModels: synced.sharedModels }
      }
    }
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    exposeSaving.value = false
  }
}

function toggleExposeRoot(val) {
  if (!exposeData.value) return
  saveExpose({ ...exposeData.value.config, enabled: Boolean(val) })
}

function toggleExposeShareModels(val) {
  if (!exposeData.value) return
  saveExpose({ ...exposeData.value.config, shareModels: Boolean(val) })
}

function toggleExposeModule(id, val) {
  if (!exposeData.value) return
  saveExpose({
    ...exposeData.value.config,
    modules: { ...exposeData.value.config.modules, [id]: Boolean(val) },
  })
}

async function syncExposeModelsNow() {
  busy.value = 'sync-models'
  try {
    const res = await syncModelsToMcpExpose()
    if (!res) throw Error('同步模型失败')
    if (exposeData.value) exposeData.value = { ...exposeData.value, sharedModels: res.sharedModels }
    const count = (res.sharedModels?.image?.length || 0) + (res.sharedModels?.video?.length || 0) + (res.sharedModels?.chat?.length || 0)
    ElMessage.success(res.synced ? `已同步 ${count} 个可用模型给外部 Agent（不含明文 Key 暴露）` : '请先开启「共享工作台模型」')
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    busy.value = ''
  }
}

async function copySnippet(kind) {
  const text = exposeData.value?.snippets?.[kind] || ''
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success('已复制 MCP 配置到剪贴板')
  } catch {
    ElMessage.error('复制失败，请手动选中复制')
  }
}

async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(data.error || '操作失败')
  return data
}

async function load() {
  loading.value = true
  problem.value = ''
  try {
    servers.value = (await api('/api/mcp/servers')).items || []
  } catch (error) {
    problem.value = error.message
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  load()
  loadExpose()
})

function kvToText(obj) {
  if (!obj || typeof obj !== 'object') return ''
  return Object.entries(obj).map(([k, v]) => `${k}=${v}`).join('\n')
}

function textToKv(text) {
  const out = {}
  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const idx = trimmed.indexOf('=')
    if (idx <= 0) continue
    const key = trimmed.slice(0, idx).trim()
    const val = trimmed.slice(idx + 1).trim()
    if (key) out[key] = val
  }
  return out
}

function startAdd() {
  showDiscover.value = false
  showJsonImport.value = false
  editing.active = true
  editing.isNew = true
  formError.value = ''
  Object.assign(form, {
    id: '', name: '', transport: 'stdio', command: '', argsText: '', cwd: '', envText: '', url: '', headersText: '', enabled: true,
  })
}

function startEdit(s) {
  showDiscover.value = false
  showJsonImport.value = false
  editing.active = true
  editing.isNew = false
  formError.value = ''
  Object.assign(form, {
    id: s.id,
    name: s.name || s.id,
    transport: s.transport || 'stdio',
    command: s.command || '',
    argsText: (s.args || []).join('\n'),
    cwd: s.cwd || '',
    envText: kvToText(s.env),
    url: s.url || '',
    headersText: kvToText(s.headers),
    enabled: Boolean(s.enabled),
  })
}

function cancelEdit() {
  editing.active = false
  formError.value = ''
}

async function saveServer() {
  formError.value = ''
  const args = form.argsText.split('\n').map(s => s.trim()).filter(Boolean)
  const payload = {
    id: form.id.trim(),
    name: form.name.trim() || form.id.trim(),
    transport: form.transport,
    command: form.command.trim(),
    args,
    cwd: form.cwd.trim(),
    env: textToKv(form.envText),
    url: form.url.trim(),
    headers: textToKv(form.headersText),
    enabled: form.enabled,
  }
  busy.value = 'save'
  try {
    await api('/api/mcp/servers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
    editing.active = false
    await load()
    ElMessage.success(editing.isNew ? '已添加 MCP 服务' : 'MCP 服务已更新')
  } catch (error) {
    formError.value = error.message
  } finally {
    busy.value = ''
  }
}

async function toggleEnabled(server, val) {
  try {
    await api('/api/mcp/servers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...server, enabled: val }),
    })
    await load()
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function removeServer(server) {
  try {
    await ElMessageBox.confirm(`删除 MCP 服务「${server.name}」？如果正在运行将同时断开连接。`, '删除 MCP 服务', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      confirmButtonClass: 'el-button--danger',
    })
  } catch { return }
  busy.value = 'del:' + server.id
  try {
    await api('/api/mcp/servers/' + encodeURIComponent(server.id), { method: 'DELETE' })
    if (openToolsId.value === server.id) openToolsId.value = ''
    delete flowStatusMap[server.id]
    await load()
    ElMessage.success('已删除')
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    busy.value = ''
  }
}

async function connectServer(server) {
  busy.value = 'conn:' + server.id
  try {
    const res = await api(`/api/mcp/servers/${encodeURIComponent(server.id)}/connect`, { method: 'POST' })
    toolsMap[server.id] = res.tools || []
    await load()
    ElMessage.success(`已连接「${server.name}」，共发现 ${(res.tools || []).length} 个工具`)
  } catch (error) {
    await load()
    ElMessage.error(error.message)
  } finally {
    busy.value = ''
  }
}

async function disconnectServer(server) {
  busy.value = 'disc:' + server.id
  try {
    await api(`/api/mcp/servers/${encodeURIComponent(server.id)}/disconnect`, { method: 'POST' })
    await load()
    ElMessage.success(`已断开「${server.name}」并释放进程`)
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    busy.value = ''
  }
}

async function toggleTools(server) {
  if (openToolsId.value === server.id) {
    openToolsId.value = ''
    return
  }
  openToolsId.value = server.id
  callState.tool = ''
  callState.argsText = '{}'
  callState.output = ''
  callState.isError = false
  if (!toolsMap[server.id]?.length || server.status !== 'connected') {
    busy.value = 'tools:' + server.id
    try {
      const res = await api(`/api/mcp/servers/${encodeURIComponent(server.id)}/tools`)
      toolsMap[server.id] = res.items || []
      await load()
    } catch (error) {
      ElMessage.error(error.message)
    } finally {
      busy.value = ''
    }
  }
}

function selectDebugTool(tool) {
  callState.tool = tool.name
  callState.argsText = '{}'
  callState.output = ''
  callState.isError = false
}

async function runDebugTool(serverId) {
  if (!callState.tool) return
  let args
  try { args = JSON.parse(callState.argsText || '{}') } catch { ElMessage.error('参数必须是合法 JSON'); return }
  callState.running = true
  callState.output = ''
  callState.isError = false
  try {
    const res = await api(`/api/mcp/servers/${encodeURIComponent(serverId)}/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: callState.tool, arguments: args }),
    })
    callState.isError = Boolean(res.isError)
    callState.output = res.parsed ? JSON.stringify(res.parsed, null, 2) : (res.text || '(无文本输出)')
  } catch (error) {
    callState.isError = true
    callState.output = error.message
  } finally {
    callState.running = false
  }
}

// ── 本机发现 & 一键导入 ──
async function runDiscover() {
  editing.active = false
  showJsonImport.value = false
  showDiscover.value = true
  discovering.value = true
  try {
    discovered.value = (await api('/api/mcp/discover')).items || []
    if (!discovered.value.length) ElMessage.info('未在本机常见 AI 客户端配置里发现 MCP 服务')
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    discovering.value = false
  }
}

async function importDiscovered(item) {
  busy.value = 'imp:' + item.id
  try {
    await api('/api/mcp/servers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: item.id, name: item.name, transport: item.transport,
        command: item.command, args: item.args, cwd: item.cwd, env: item.env,
        url: item.url, headers: item.headers, enabled: true,
      }),
    })
    item.installed = true
    await load()
    ElMessage.success(`已导入「${item.name}」`)
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    busy.value = ''
  }
}

async function submitJsonImport() {
  jsonError.value = ''
  busy.value = 'json'
  try {
    const res = await api('/api/mcp/servers/import-json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ json: jsonText.value }),
    })
    showJsonImport.value = false
    jsonText.value = ''
    await load()
    ElMessage.success(`已导入 ${(res.items || []).length} 个 MCP 服务`)
  } catch (error) {
    jsonError.value = error.message
  } finally {
    busy.value = ''
  }
}

// ── Google Flow 专属快捷面板 ──
async function checkFlowStatus(server) {
  busy.value = 'fstat:' + server.id
  try {
    flowStatusMap[server.id] = await api(`/api/mcp/flow/${encodeURIComponent(server.id)}/status`)
    await load()
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    busy.value = ''
  }
}

async function stopFlow(server) {
  busy.value = 'fstop:' + server.id
  try {
    await api(`/api/mcp/flow/${encodeURIComponent(server.id)}/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    ElMessage.success('已通知 Flow 停止全部运行/排队任务')
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    busy.value = ''
  }
}

async function restartFlow(server, mode) {
  busy.value = 'fres:' + server.id
  try {
    await api(`/api/mcp/flow/${encodeURIComponent(server.id)}/restart`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    })
    ElMessage.success(mode === 'browser' ? '已重启 Flow 浏览器' : '已软重启 Flow 会话')
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    busy.value = ''
  }
}

async function openFlowNewProject(server) {
  busy.value = 'fnew:' + server.id
  try {
    await api(`/api/mcp/flow/${encodeURIComponent(server.id)}/new-project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    ElMessage.success('已在 Flow 中新建并进入项目')
    await checkFlowStatus(server)
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    busy.value = ''
  }
}

function flowStatusSummary(flow) {
  if (!flow) return ''
  const signedIn = Boolean(flow.signedIn ?? flow.signed_in)
  const inProject = Boolean(flow.inProject ?? flow.in_project)
  const credits = flow.credits ?? flow.credits_remaining
  const project = flow.project ?? flow.project_name
  const parts = [signedIn ? (inProject ? '已登录 · 已就绪' : '已登录 · 未打开项目') : '未登录']
  if (credits != null) parts.push(`剩余积分 ${credits}`)
  if (project) parts.push(`项目：${project}`)
  if (flow.hint) parts.push(flow.hint)
  return parts.join(' · ')
}

function bindFlowModels(server) {
  const baseUrl = `mcp://${server.id}`
  const presets = [
    { kind: 'image', label: 'Flow · Nano Banana 3', model: 'Nano Banana 3' },
    { kind: 'image', label: 'Flow · Nano Banana 2.1', model: 'Nano Banana 2.1' },
    { kind: 'video', label: 'Flow · Omni 1.2 Flash', model: 'Omni 1.2 Flash' },
    { kind: 'video', label: 'Flow · Veo 3.1 Lite', model: 'Veo 3.1 - Lite' },
  ]
  let added = 0
  for (const p of presets) {
    const existing = listModelEntries(p.kind).find(e => e.baseUrl === baseUrl && e.model === p.model)
    if (existing) continue
    upsertModelConfig(p.kind, { id: '', label: p.label, baseUrl, apiKey: 'mcp', model: p.model, inherit: false, enabled: true })
    added++
  }
  if (added) ElMessage.success(`已添加 ${added} 个 Flow 模型到「模型配置」，画布与生成页已可直接选择`)
  else ElMessage.info('Flow 常用图片/视频模型都已在「模型配置」里了')
}
</script>

<template>
  <div class="stg-stack">
    <div class="stg-banner is-column">
      <div class="stg-banner-top">
        <span class="stg-banner-icon" aria-hidden="true"><IconPlugConnected :size="20" /></span>
        <div class="stg-banner-text">
          <strong>MCP 服务接入（通用客户端）</strong>
          <span>支持接入任意本地 <code>stdio</code> 或远程 <code>HTTP / SSE</code> MCP Server。已适配 Google Flow MCP：导入后可一键注册图片/视频模型，在无限画布和生成工作台里直接选用。</span>
        </div>
      </div>
      <div class="stg-banner-actions">
        <el-button type="primary" @click="startAdd"><IconPlus :size="15" />添加 MCP 服务</el-button>
        <el-button :loading="discovering" @click="runDiscover"><IconFileImport :size="15" />从本机配置导入</el-button>
        <el-button @click="editing.active = false; showDiscover = false; showJsonImport = !showJsonImport"><IconCode :size="15" />粘贴 JSON</el-button>
        <el-button :disabled="loading" @click="load"><IconRefresh :size="15" />刷新</el-button>
      </div>
    </div>

    <!-- 本机扫描发现面板 -->
    <div v-if="showDiscover" class="stg-editor-card">
      <div class="stg-editor-head">
        <strong>本机发现的 MCP 服务</strong>
        <el-button text size="small" @click="showDiscover = false">收起</el-button>
      </div>
      <div v-if="discovering" class="stg-empty">正在扫描本机配置…</div>
      <div v-else-if="!discovered.length" class="stg-empty">未在 Antigravity / Cursor / Claude 配置中发现 MCP 服务。</div>
      <div v-else class="stg-card" style="background: var(--color-surface)">
        <div v-for="item in discovered" :key="item.id" class="stg-list-row">
          <div class="stg-list-main">
            <strong>
              {{ item.name }}
              <span class="stg-pill is-muted" style="margin-left: 6px">{{ item.transport.toUpperCase() }}</span>
              <span v-if="item.adapter === 'flow'" class="stg-pill is-active" style="margin-left: 4px">支持媒体桥接</span>
            </strong>
            <small class="stg-note is-mono">{{ item.transport === 'stdio' ? [item.command, ...(item.args || [])].join(' ') : item.url }}</small>
            <small>来源：{{ item.source }}</small>
          </div>
          <el-button
            size="small"
            :type="item.installed ? 'default' : 'primary'"
            :loading="busy === 'imp:' + item.id"
            @click="importDiscovered(item)"
          >
            <IconCheck v-if="item.installed" :size="14" />{{ item.installed ? '重新同步' : '一键导入' }}
          </el-button>
        </div>
      </div>
    </div>

    <!-- 粘贴 JSON 导入面板 -->
    <div v-if="showJsonImport" class="stg-editor-card">
      <div class="stg-editor-head">
        <strong>粘贴 mcpServers JSON 配置</strong>
        <el-button text size="small" @click="showJsonImport = false">取消</el-button>
      </div>
      <el-input
        v-model="jsonText"
        type="textarea"
        :rows="6"
        placeholder='例如：{"mcpServers":{"flow":{"command":"node","args":["/path/to/dist/index.js"]}}}'
      />
      <el-alert v-if="jsonError" :title="jsonError" type="error" :closable="false" show-icon style="margin-top: 10px" />
      <div class="stg-form-footer" style="margin-top: 12px">
        <span class="stg-note">兼容 Claude / Cursor / Antigravity 标准 mcpServers 格式</span>
        <div class="stg-form-footer-actions">
          <el-button @click="showJsonImport = false">取消</el-button>
          <el-button type="primary" :loading="busy === 'json'" @click="submitJsonImport">导入</el-button>
        </div>
      </div>
    </div>

    <!-- 新增 / 编辑表单 -->
    <div v-if="editing.active" class="stg-editor-card">
      <div class="stg-editor-head">
        <strong>{{ editing.isNew ? '新增 MCP 服务' : `编辑 MCP 服务：${form.id}` }}</strong>
        <div class="stg-seg" role="radiogroup" aria-label="传输协议">
          <button type="button" role="radio" :aria-checked="form.transport === 'stdio'" :class="{ active: form.transport === 'stdio' }" @click="form.transport = 'stdio'">本地 stdio</button>
          <button type="button" role="radio" :aria-checked="form.transport === 'http'" :class="{ active: form.transport === 'http' }" @click="form.transport = 'http'">Streamable HTTP</button>
          <button type="button" role="radio" :aria-checked="form.transport === 'sse'" :class="{ active: form.transport === 'sse' }" @click="form.transport = 'sse'">SSE</button>
        </div>
      </div>

      <el-form label-position="top" @submit.prevent="saveServer">
        <div class="stg-form-grid">
          <el-form-item label="服务 ID（英文标识，如 flow）">
            <el-input v-model="form.id" :disabled="!editing.isNew" placeholder="flow" autocomplete="off" />
          </el-form-item>
          <el-form-item label="显示名称">
            <el-input v-model="form.name" placeholder="Google Flow" autocomplete="off" />
          </el-form-item>
        </div>

        <template v-if="form.transport === 'stdio'">
          <div class="stg-form-grid">
            <el-form-item label="启动命令">
              <el-input v-model="form.command" placeholder="node / npx / uvx" autocomplete="off" />
            </el-form-item>
            <el-form-item label="工作目录（可选）">
              <el-input v-model="form.cwd" placeholder="留空使用默认目录" autocomplete="off" />
            </el-form-item>
          </div>
          <div class="stg-form-grid">
            <el-form-item label="命令行参数（每行一个）">
              <el-input v-model="form.argsText" type="textarea" :rows="3" placeholder="/path/to/dist/index.js" />
            </el-form-item>
            <el-form-item label="环境变量（可选，每行 KEY=VALUE）">
              <el-input v-model="form.envText" type="textarea" :rows="3" placeholder="FLOW_MCP_OUTPUT=/Users/..." />
            </el-form-item>
          </div>
        </template>

        <template v-else>
          <el-form-item label="服务地址（URL）">
            <el-input v-model="form.url" placeholder="http://127.0.0.1:8080/mcp" autocomplete="off" />
          </el-form-item>
          <el-form-item label="请求头（可选，每行 Header=Value）">
            <el-input v-model="form.headersText" type="textarea" :rows="3" placeholder="Authorization=Bearer xxx" />
          </el-form-item>
        </template>

        <el-alert v-if="formError" :title="formError" type="error" :closable="false" show-icon style="margin-bottom: 12px" />
        <div class="stg-form-footer">
          <el-checkbox v-model="form.enabled">启用该 MCP 服务</el-checkbox>
          <div class="stg-form-footer-actions">
            <el-button @click="cancelEdit">取消</el-button>
            <el-button type="primary" native-type="submit" :loading="busy === 'save'">保存服务</el-button>
          </div>
        </div>
      </el-form>
    </div>

    <!-- 已配置 MCP 服务列表 -->
    <div class="stg-section">
      <div class="stg-section-head">
        <span class="stg-section-title">
          已配置的 MCP 服务
          <span class="stg-section-sub">{{ servers.length }} 个</span>
        </span>
      </div>

      <el-alert v-if="problem" :title="problem" type="error" :closable="false" show-icon />
      <div v-else-if="loading" class="stg-card"><div class="stg-empty">正在读取 MCP 配置…</div></div>
      <div v-else-if="!servers.length" class="stg-card">
        <div class="stg-empty">还没有接入 MCP 服务。点上方「从本机配置导入」即可直接导入已装好的 Google Flow 等服务。</div>
      </div>

      <div v-else class="stg-model-list">
        <div v-for="s in servers" :key="s.id" class="stg-card mcp-server-card">
          <div class="stg-row">
            <div class="stg-model-info">
              <div class="stg-model-title">
                <ElSwitch :model-value="s.enabled" size="small" :aria-label="`启用 ${s.name}`" @update:model-value="val => toggleEnabled(s, val)" />
                <strong>{{ s.name }}</strong>
                <code>{{ s.id }}</code>
                <span class="stg-pill is-muted">{{ s.transport.toUpperCase() }}</span>
                <span v-if="s.status === 'connected'" class="stg-pill is-success">已连接 · {{ s.toolCount }} 工具</span>
                <span v-else-if="s.status === 'connecting'" class="stg-pill is-active">连接中…</span>
                <span v-else-if="s.status === 'error'" class="stg-pill is-warn">连接失败</span>
                <span v-else class="stg-pill is-muted">未连接</span>
              </div>
              <small class="stg-model-source">
                {{ s.transport === 'stdio' ? [s.command, ...(s.args || [])].join(' ') : s.url }}
              </small>
              <small v-if="s.error" class="mcp-err-line">{{ s.error }}</small>
            </div>

            <div class="stg-model-ops">
              <el-button
                v-if="s.status !== 'connected'"
                size="small"
                type="primary"
                :disabled="!s.enabled"
                :loading="busy === 'conn:' + s.id"
                @click="connectServer(s)"
              >连接</el-button>
              <el-button
                v-else
                size="small"
                :loading="busy === 'disc:' + s.id"
                title="断开连接并释放子进程"
                @click="disconnectServer(s)"
              ><IconLinkOff :size="14" />断开</el-button>
              <el-button text size="small" :loading="busy === 'tools:' + s.id" title="查看工具与调试" @click="toggleTools(s)">
                <IconTool :size="15" />
                <component :is="openToolsId === s.id ? IconChevronUp : IconChevronDown" :size="13" />
              </el-button>
              <el-button text size="small" title="编辑" @click="startEdit(s)"><IconPencil :size="15" /></el-button>
              <el-button text size="small" type="danger" title="删除" :loading="busy === 'del:' + s.id" @click="removeServer(s)"><IconTrash :size="15" /></el-button>
            </div>
          </div>

          <!-- Flow 媒体桥接快捷区 -->
          <div v-if="s.adapter === 'flow'" class="stg-row mcp-flow-bar">
            <div class="stg-row-text">
              <strong>Google Flow 媒体桥接（<code>mcp://{{ s.id }}</code>）</strong>
              <span v-if="flowStatusMap[s.id]?.flow">{{ flowStatusSummary(flowStatusMap[s.id].flow) }}</span>
              <span v-else>点击「一键添加 Flow 模型」后，即可在无限画布、图片生成、视频生成里直接选用 Nano Banana 3 / Omni 1.2 / Veo 3.1。</span>
            </div>
            <div class="stg-row-control" style="flex-wrap: wrap">
              <el-button size="small" type="primary" @click="bindFlowModels(s)"><IconSparkles :size="14" />一键添加 Flow 模型</el-button>
              <el-button size="small" :loading="busy === 'fstat:' + s.id" :disabled="!s.enabled" @click="checkFlowStatus(s)">检查状态</el-button>
              <el-button
                v-if="flowStatusMap[s.id]?.flow && (flowStatusMap[s.id].flow.signedIn ?? flowStatusMap[s.id].flow.signed_in) && !(flowStatusMap[s.id].flow.inProject ?? flowStatusMap[s.id].flow.in_project)"
                size="small"
                :loading="busy === 'fnew:' + s.id"
                :disabled="!s.enabled"
                @click="openFlowNewProject(s)"
              >新建项目</el-button>
              <el-button size="small" :loading="busy === 'fstop:' + s.id" :disabled="!s.enabled" @click="stopFlow(s)"><IconPlayerStop :size="13" />停止任务</el-button>
              <el-button size="small" :loading="busy === 'fres:' + s.id" :disabled="!s.enabled" @click="restartFlow(s, 'soft')">软重启</el-button>
            </div>
          </div>

          <!-- 通用工具列表与调试面板 -->
          <div v-if="openToolsId === s.id" class="stg-row is-stack mcp-tools-drawer">
            <div class="mcp-tool-chips">
              <button
                v-for="t in (toolsMap[s.id] || [])"
                :key="t.name"
                type="button"
                class="mcp-tool-chip"
                :class="{ active: callState.tool === t.name }"
                :title="t.description"
                @click="selectDebugTool(t)"
              >{{ t.name }}</button>
              <span v-if="!(toolsMap[s.id] || []).length" class="stg-note">暂无工具信息，请先点击连接。</span>
            </div>

            <div v-if="callState.tool" class="mcp-debug-box">
              <div class="mcp-debug-head">
                <strong>调试工具：<code>{{ callState.tool }}</code></strong>
                <el-button size="small" type="primary" :loading="callState.running" @click="runDebugTool(s.id)">
                  <IconPlayerPlay :size="13" />执行调用
                </el-button>
              </div>
              <p class="stg-note">{{ (toolsMap[s.id] || []).find(t => t.name === callState.tool)?.description }}</p>
              <el-input v-model="callState.argsText" type="textarea" :rows="3" placeholder='JSON 参数，如 {"detailed": true}' />
              <pre v-if="callState.output" class="mcp-debug-out" :class="{ 'is-error': callState.isError }">{{ callState.output }}</pre>
            </div>
          </div>
        </div>
      </div>
    </div>

    <p class="stg-note">
      提示：Flow MCP 会通过 CDP 控制专用 Chrome/Brave 浏览器；如果在 Antigravity 里同时使用 Flow，完成后可在上方点击「断开」释放工作台侧连接。
    </p>

    <!-- 对外开放：将工作台作为 MCP Server 给 AGY / Codex / Claude Code 调用 -->
    <div v-if="exposeData" class="stg-section mcp-expose-section">
      <div class="stg-section-head">
        <span class="stg-section-title">
          <IconServer :size="15" />
          对外提供 MCP 服务（供 AGY / Codex / Claude 调用）
        </span>
      </div>

      <div class="stg-card">
        <div class="stg-row">
          <div class="stg-row-text">
            <strong>启用工作台 MCP Server</strong>
            <span>允许本机 AI Agent 通过 stdio 协议直接读写已勾选的工作台模块（桌面端未启动也可离线读写）</span>
          </div>
          <div class="stg-row-control">
            <ElSwitch
              :model-value="exposeData.config.enabled"
              :disabled="exposeSaving"
              aria-label="启用工作台 MCP Server"
              @update:model-value="toggleExposeRoot"
            />
          </div>
        </div>

        <div class="stg-row">
          <div class="stg-row-text">
            <strong>共享已配置的图片 / 视频模型</strong>
            <span>
              开启后外部 Agent 可直接调用工作台模型生图、生视频（含 Flow MCP），绝不向 Agent 暴露明文 API Key。
              当前已同步：图 {{ exposeData.sharedModels?.image?.length || 0 }} · 视 {{ exposeData.sharedModels?.video?.length || 0 }} · 语 {{ exposeData.sharedModels?.chat?.length || 0 }}
            </span>
          </div>
          <div class="stg-row-control">
            <el-button
              size="small"
              :disabled="!exposeData.config.shareModels"
              :loading="busy === 'sync-models'"
              @click="syncExposeModelsNow"
            ><IconRefresh :size="13" />同步模型</el-button>
            <ElSwitch
              :model-value="exposeData.config.shareModels"
              :disabled="exposeSaving || !exposeData.config.enabled"
              aria-label="共享已配置模型"
              @update:model-value="toggleExposeShareModels"
            />
          </div>
        </div>

        <div class="stg-row is-stack">
          <div class="mcp-expose-mods">
            <div v-for="mod in exposeData.modules" :key="mod.id" class="mcp-expose-mod">
              <div class="mcp-expose-mod-text">
                <strong>{{ mod.label }}</strong>
                <small>{{ mod.desc }}</small>
              </div>
              <ElSwitch
                size="small"
                :model-value="Boolean(exposeData.config.modules[mod.id])"
                :disabled="exposeSaving || !exposeData.config.enabled"
                :aria-label="`开放 ${mod.label}`"
                @update:model-value="val => toggleExposeModule(mod.id, val)"
              />
            </div>
          </div>
          <div class="mcp-privacy-note">
            <IconShieldLock :size="14" />
            <span>安全隔离：密码库（Vault）、财务记录、客户资料与备份恢复在 MCP Server 中物理未注册，外部 Agent 永远无法访问。</span>
          </div>
        </div>

        <div class="stg-row is-stack">
          <div class="mcp-snippet-head">
            <div class="stg-seg" role="tablist" aria-label="Agent 客户端配置">
              <button type="button" role="tab" :aria-selected="snippetTab === 'antigravity'" :class="{ active: snippetTab === 'antigravity' }" @click="snippetTab = 'antigravity'">Antigravity / Cursor</button>
              <button type="button" role="tab" :aria-selected="snippetTab === 'codex'" :class="{ active: snippetTab === 'codex' }" @click="snippetTab = 'codex'">Codex CLI</button>
              <button type="button" role="tab" :aria-selected="snippetTab === 'claude'" :class="{ active: snippetTab === 'claude' }" @click="snippetTab = 'claude'">Claude Code</button>
            </div>
            <el-button size="small" type="primary" @click="copySnippet(snippetTab)"><IconCopy :size="14" />复制配置</el-button>
          </div>
          <pre class="mcp-snippet-code">{{ exposeData.snippets?.[snippetTab] }}</pre>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mcp-err-line { font-size: 11.5px; color: var(--color-danger); margin-top: 2px; line-height: 1.45; }
.mcp-flow-bar { background: color-mix(in oklab, var(--color-accent-soft) 36%, var(--color-sunken)); }
.mcp-tools-drawer { background: var(--color-surface); }
.mcp-tool-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.mcp-tool-chip {
  padding: 3px 10px; border: 0; border-radius: 999px;
  background: var(--color-sunken); box-shadow: inset 0 0 0 1px var(--color-line-soft);
  color: var(--color-ink-2); font-size: 11.5px;
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); cursor: pointer;
}
.mcp-tool-chip.active { background: var(--color-accent-soft); box-shadow: inset 0 0 0 1px var(--color-accent-line); color: var(--color-accent-strong); font-weight: 600; }
.mcp-debug-box { display: flex; flex-direction: column; gap: 8px; padding: 12px; border-radius: 12px; background: var(--color-sunken); }
.mcp-debug-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; }
.mcp-debug-out {
  margin: 0; padding: 10px 12px; border-radius: 10px; max-height: 200px; overflow: auto;
  background: var(--color-surface); color: var(--color-ink); font-size: 11.5px; line-height: 1.5;
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); white-space: pre-wrap; word-break: break-word;
}
.mcp-debug-out.is-error { color: var(--color-danger); }
.mcp-expose-section { margin-top: 8px; }
.mcp-expose-mods { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.mcp-expose-mod {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 10px;
  padding: 10px 12px; border-radius: 12px; background: var(--color-sunken);
}
.mcp-expose-mod-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.mcp-expose-mod-text strong { font-size: 12.5px; color: var(--color-ink); }
.mcp-expose-mod-text small { font-size: 11.5px; color: var(--color-ink-3); line-height: 1.45; }
.mcp-privacy-note {
  display: flex; align-items: center; gap: 6px; padding: 8px 12px; border-radius: 10px;
  background: color-mix(in oklab, var(--color-accent-soft) 45%, var(--color-sunken));
  color: var(--color-ink-2); font-size: 12px;
}
.mcp-snippet-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.mcp-snippet-code {
  margin: 0; padding: 12px 14px; border-radius: 12px; overflow: auto;
  background: var(--color-sunken); color: var(--color-ink); font-size: 11.5px; line-height: 1.55;
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); white-space: pre;
}
@media (max-width: 680px) {
  .mcp-expose-mods { grid-template-columns: 1fr; }
}
</style>
