<script setup>
// 通用「存入 Obsidian」确认弹窗：供自媒体解析、字幕提取、稿子转写等页面复用。
// 自动检查当前已连接的 Obsidian 仓库、列出已有文件夹供选择（也可输入新建目录）、支持微调标题与 Markdown 内容。
import { ref, reactive, computed, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { IconBook, IconExternalLink, IconPlugConnected, IconFolder, IconCheck } from '@tabler/icons-vue'
import AppDialog from '../AppDialog.vue'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  defaultTitle: { type: String, default: '' },
  defaultDir: { type: String, default: '' },
  defaultContent: { type: String, default: '' },
  storageKey: { type: String, default: 'default' },
})
const emit = defineEmits(['update:modelValue', 'saved'])

const router = useRouter()
const loading = ref(false)
const saving = ref(false)
const vault = reactive({ connected: false, name: '', path: '' })
const folders = ref([])
const savedPath = ref('')

const form = reactive({ title: '', dir: '', content: '' })

const DIR_PREF_PREFIX = 'workbench-obsidian-dir:'
const sanitizeTitle = raw => String(raw || '').replace(/[\\/:*?"<>|\x00-\x1f\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 72) || '未命名笔记'

function collectFolders(nodes, out = []) {
  for (const n of nodes || []) {
    if (n.type === 'folder') {
      out.push(n.path)
      if (n.children?.length) collectFolders(n.children, out)
    }
  }
  return out
}

const dirOptions = computed(() => {
  const set = new Set([''])
  if (props.defaultDir) set.add(props.defaultDir)
  for (const f of folders.value) set.add(f)
  if (form.dir) set.add(form.dir)
  return [...set]
})

async function init() {
  loading.value = true
  savedPath.value = ''
  form.title = sanitizeTitle(props.defaultTitle)
  form.content = props.defaultContent || ''
  try {
    const remembered = localStorage.getItem(DIR_PREF_PREFIX + props.storageKey)
    form.dir = remembered !== null ? remembered : (props.defaultDir || '')
  } catch {
    form.dir = props.defaultDir || ''
  }
  try {
    const res = await fetch('/api/knowledge/tree')
    const data = await res.json().catch(() => ({}))
    vault.connected = Boolean(data.connected)
    vault.name = data.vaultName || ''
    vault.path = data.vaultPath || ''
    folders.value = collectFolders(data.tree)
  } catch {
    vault.connected = false
  } finally {
    loading.value = false
  }
}

watch(() => props.modelValue, open => { if (open) init() })

async function submit() {
  if (saving.value || !vault.connected) return
  const title = sanitizeTitle(form.title)
  const dir = String(form.dir || '').trim().replace(/^\/+|\/+$/g, '')
  saving.value = true
  try {
    try { localStorage.setItem(DIR_PREF_PREFIX + props.storageKey, dir) } catch {}
    let res = await fetch('/api/knowledge/note', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir, title, content: form.content }),
    })
    let data = await res.json().catch(() => ({}))
    // 同名文件存在时自动加时间戳后缀，避免误覆盖已有笔记
    if (res.status === 409) {
      const now = new Date()
      const stamp = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`
      res = await fetch('/api/knowledge/note', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dir, title: `${title} ${stamp}`, content: form.content }),
      })
      data = await res.json().catch(() => ({}))
    }
    if (!res.ok) throw new Error(data.error || '存入失败')
    savedPath.value = data.path
    emit('saved', data)
    ElMessage.success(`已存入 Obsidian：${data.path}`)
  } catch (e) {
    ElMessage.error(e.message || '存入 Obsidian 失败')
  } finally {
    saving.value = false
  }
}

async function openInObsidian() {
  if (!savedPath.value) return
  try {
    const res = await fetch('/api/knowledge/open-in-obsidian', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: savedPath.value }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '未能唤起 Obsidian')
  } catch (e) {
    ElMessage.error(e.message)
  }
}

function goKnowledge() {
  emit('update:modelValue', false)
  router.push({ name: 'knowledge' })
}
</script>

<template>
  <AppDialog
    :model-value="modelValue"
    title="存入 Obsidian 知识库"
    :description="vault.connected ? `当前仓库：${vault.name}` : '归档为标准 Markdown 笔记，带 Frontmatter 与标签'"
    :width="640"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div v-if="loading" class="obs-save-empty">正在读取 Obsidian 仓库状态…</div>

    <div v-else-if="!vault.connected" class="obs-save-unlinked">
      <IconPlugConnected :size="28" />
      <strong>尚未连接 Obsidian 仓库</strong>
      <p>请先在「个人空间 → 知识库」中选择并连接你的本机 Obsidian Vault 文件夹。</p>
      <el-button type="primary" @click="goKnowledge">前往连接 Obsidian</el-button>
    </div>

    <div v-else-if="savedPath" class="obs-save-done">
      <div class="obs-save-done-icon"><IconCheck :size="24" /></div>
      <strong>已成功存入 Obsidian</strong>
      <code>{{ savedPath }}</code>
      <div class="obs-save-done-ops">
        <el-button type="primary" @click="openInObsidian"><IconExternalLink :size="15" />在 Obsidian 中打开</el-button>
        <el-button @click="goKnowledge"><IconBook :size="15" />在工作台知识库查看</el-button>
      </div>
    </div>

    <el-form v-else label-position="top" @submit.prevent="submit">
      <div class="obs-save-row">
        <el-form-item label="笔记标题（文件名）" style="flex: 1.4">
          <el-input v-model="form.title" maxlength="80" placeholder="输入笔记标题" />
        </el-form-item>
        <el-form-item label="保存目录（可选，支持输入新建）" style="flex: 1">
          <el-select v-model="form.dir" filterable allow-create default-first-option clearable placeholder="仓库根目录" style="width: 100%">
            <template #prefix><IconFolder :size="14" /></template>
            <el-option v-for="d in dirOptions" :key="d || '__root__'" :value="d" :label="d || '（仓库根目录）'" />
          </el-select>
        </el-form-item>
      </div>
      <el-form-item label="Markdown 内容（支持直接微调或补充 [[双链]] / #标签）">
        <el-input v-model="form.content" type="textarea" :rows="11" class="obs-save-editor" />
      </el-form-item>
    </el-form>

    <template #footer>
      <template v-if="savedPath">
        <el-button type="primary" @click="emit('update:modelValue', false)">完成</el-button>
      </template>
      <template v-else-if="vault.connected && !loading">
        <el-button @click="emit('update:modelValue', false)">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!form.title.trim()" @click="submit">存入 Obsidian</el-button>
      </template>
      <template v-else>
        <el-button @click="emit('update:modelValue', false)">关闭</el-button>
      </template>
    </template>
  </AppDialog>
</template>

<style scoped>
.obs-save-empty { padding: 36px 0; text-align: center; color: var(--color-muted); font-size: 13px; }
.obs-save-unlinked, .obs-save-done {
  display: flex; flex-direction: column; align-items: center; text-align: center;
  gap: 10px; padding: 24px 12px; color: var(--color-ink);
}
.obs-save-unlinked p { margin: 0; font-size: 13px; color: var(--color-muted); max-width: 380px; }
.obs-save-done-icon {
  width: 48px; height: 48px; border-radius: 999px;
  display: grid; place-items: center;
  background: rgba(22, 163, 74, 0.14); color: #16a34a;
}
.obs-save-done code { padding: 3px 10px; border-radius: 6px; background: color-mix(in srgb, var(--color-line) 45%, transparent); font-size: 12.5px; }
.obs-save-done-ops { display: flex; gap: 8px; margin-top: 6px; }
.obs-save-done-ops .el-button { display: inline-flex; align-items: center; gap: 5px; }
.obs-save-row { display: flex; gap: 12px; }
.obs-save-editor :deep(textarea) { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; line-height: 1.65; }
@media (max-width: 600px) { .obs-save-row { flex-direction: column; gap: 0; } }
</style>
