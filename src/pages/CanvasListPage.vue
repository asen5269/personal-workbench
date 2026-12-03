<script setup>
// 无限画布列表页：查看、搜索、新建、导入、重命名与删除画布，点击任意画布进入编辑视图。
import { ref, reactive, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox, ElTooltip } from 'element-plus'
import { IconPlus, IconFileImport, IconTrash, IconPencil, IconSearch, IconLayoutGrid, IconArrowRight } from '@tabler/icons-vue'
import { listCanvases, loadCanvas, saveCanvas, deleteCanvas, newId } from '../state/canvas.js'

const router = useRouter()
const canvases = ref([])
const loading = ref(true)
const creating = ref(false)
const importing = ref(false)
const keyword = ref('')
const jsonInput = ref(null)
const brokenCovers = reactive(new Set())
const hasCover = item => Boolean(item.cover) && !brokenCovers.has(item.id)
const onCoverError = id => { brokenCovers.add(id) }

const filteredCanvases = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  if (!q) return canvases.value
  return canvases.value.filter(c => String(c.title || '').toLowerCase().includes(q))
})

function formatTime(ts) {
  const n = Number(ts)
  if (!n) return ''
  const diff = Date.now() - n
  if (diff < 60_000) return '刚刚更新'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
  const d = new Date(n)
  const pad = v => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function load() {
  loading.value = true
  try {
    canvases.value = await listCanvases()
  } catch (error) {
    ElMessage.error('读取画布列表失败：' + error.message)
  } finally {
    loading.value = false
  }
}

function openCanvas(id) {
  router.push({ name: 'canvas-editor', params: { id } })
}

async function createCanvas() {
  if (creating.value) return
  creating.value = true
  const id = newId()
  try {
    await saveCanvas(id, { title: '未命名画布', nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } })
    openCanvas(id)
  } catch (error) {
    ElMessage.error('新建画布失败：' + error.message)
  } finally {
    creating.value = false
  }
}

async function importCanvas(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  let data
  try {
    data = JSON.parse(await file.text())
  } catch {
    return ElMessage.error('这不是有效的 JSON 文件')
  }
  if (!data || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) {
    return ElMessage.error('文件里没有画布数据，请选择从画布导出的 .canvas.json 文件')
  }
  const fallback = file.name.replace(/\.canvas\.json$|\.json$/i, '') || '导入的画布'
  const id = newId()
  importing.value = true
  try {
    await saveCanvas(id, {
      title: String(data.title || fallback).slice(0, 100),
      nodes: data.nodes,
      edges: data.edges,
      viewport: data.viewport && Number.isFinite(data.viewport.zoom) ? data.viewport : { x: 0, y: 0, zoom: 1 },
    })
    ElMessage.success(`已导入为新画布，共 ${data.nodes.length} 张卡片`)
    openCanvas(id)
  } catch (error) {
    ElMessage.error('导入失败：' + error.message)
  } finally {
    importing.value = false
  }
}

async function renameCanvas(item) {
  let nextTitle = ''
  try {
    const { value } = await ElMessageBox.prompt('请输入新的画布名称', '重命名画布', {
      inputValue: item.title,
      inputPlaceholder: '画布名称',
      confirmButtonText: '保存',
      cancelButtonText: '取消',
      inputValidator: v => (v && v.trim() ? true : '画布名称不能为空'),
    })
    nextTitle = value.trim().slice(0, 100)
  } catch {
    return
  }
  if (!nextTitle || nextTitle === item.title) return
  try {
    const full = await loadCanvas(item.id)
    const res = await saveCanvas(item.id, {
      title: nextTitle,
      nodes: full.nodes,
      edges: full.edges,
      viewport: full.viewport,
    })
    item.title = nextTitle
    item.updated = res.updated || Date.now()
    canvases.value.sort((a, b) => (b.updated || 0) - (a.updated || 0))
    ElMessage.success('已重命名')
  } catch (error) {
    ElMessage.error('重命名失败：' + error.message)
  }
}

async function removeCanvas(item) {
  try {
    await ElMessageBox.confirm(
      `删除「${item.title}」？画布里的卡片和连线会一起删除，无法恢复。生成出来的图片和视频仍在“图片生成”“视频生成”的历史里；上传到画布的图片会一起删除。`,
      '删除画布',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  try {
    await deleteCanvas(item.id)
    canvases.value = canvases.value.filter(c => c.id !== item.id)
    ElMessage.success('画布已删除')
  } catch (error) {
    ElMessage.error('删除失败：' + error.message)
  }
}

onMounted(load)
</script>

<template>
  <section class="canvas-hub" aria-label="无限画布列表">
    <header class="canvas-hub-bar">
      <div class="canvas-hub-intro">
        <h1>无限画布</h1>
        <span>{{ canvases.length }} 张画布</span>
      </div>
      <div class="canvas-hub-actions">
        <el-input
          v-if="canvases.length > 0"
          v-model="keyword"
          class="canvas-hub-search"
          clearable
          placeholder="搜索画布…"
          aria-label="搜索画布"
        >
          <template #prefix><IconSearch :size="15" /></template>
        </el-input>
        <el-button :loading="importing" @click="jsonInput?.click()">
          <IconFileImport :size="16" />导入画布
        </el-button>
        <el-button type="primary" :loading="creating" @click="createCanvas">
          <IconPlus :size="16" />新建画布
        </el-button>
        <input ref="jsonInput" hidden type="file" accept=".json,application/json" @change="importCanvas" />
      </div>
    </header>

    <div v-if="loading" class="canvas-hub-empty">正在读取画布列表…</div>

    <div v-else-if="!canvases.length" class="canvas-hub-empty">
      <IconLayoutGrid :size="36" />
      <strong>还没有画布</strong>
      <p>新建一张无限画布，自由排列文本、笔记、图片和视频卡片，连线编排 AI 创作流程。</p>
      <div class="canvas-hub-empty-actions">
        <el-button type="primary" :loading="creating" @click="createCanvas">
          <IconPlus :size="16" />新建画布
        </el-button>
        <el-button :loading="importing" @click="jsonInput?.click()">
          <IconFileImport :size="16" />导入画布
        </el-button>
      </div>
    </div>

    <div v-else-if="!filteredCanvases.length" class="canvas-hub-empty">
      <strong>没有找到匹配的画布</strong>
      <p>换个关键词试试，或清空筛选查看全部画布。</p>
      <el-button @click="keyword = ''">清空搜索</el-button>
    </div>

    <div v-else class="canvas-hub-grid" role="list">
      <article v-for="item in filteredCanvases" :key="item.id" class="canvas-hub-card" role="listitem">
        <button type="button" class="canvas-hub-card-main" @click="openCanvas(item.id)">
          <div class="canvas-hub-cover" :class="{ 'is-empty': !hasCover(item) }">
            <img v-if="hasCover(item)" :src="item.cover" :alt="item.title" loading="lazy" @error="onCoverError(item.id)" />
            <span v-else class="canvas-hub-cover-empty" aria-hidden="true">
              <IconLayoutGrid :size="22" />
            </span>
          </div>
          <div class="canvas-hub-card-body">
            <div class="canvas-hub-card-head">
              <h2 :title="item.title">{{ item.title }}</h2>
              <span class="canvas-hub-card-enter" aria-hidden="true"><IconArrowRight :size="15" /></span>
            </div>
            <div class="canvas-hub-card-meta">
              <span>{{ item.nodes || 0 }} 张卡片</span>
              <span v-if="item.edges">· {{ item.edges }} 条连线</span>
            </div>
            <time class="canvas-hub-card-time">{{ formatTime(item.updated || item.created) }}</time>
          </div>
        </button>
        <div class="canvas-hub-card-ops">
          <ElTooltip content="重命名">
            <button type="button" class="canvas-hub-op" aria-label="重命名画布" @click="renameCanvas(item)">
              <IconPencil :size="15" />
            </button>
          </ElTooltip>
          <ElTooltip content="删除画布">
            <button type="button" class="canvas-hub-op is-danger" aria-label="删除画布" @click="removeCanvas(item)">
              <IconTrash :size="15" />
            </button>
          </ElTooltip>
        </div>
      </article>
    </div>
  </section>
</template>
