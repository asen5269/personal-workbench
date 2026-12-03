<script setup>
// AI 创作资产库：上传、分类管理与搜索常用参考图；在无限画布、图片生成、视频生成页面输入 @ 即可直接引用。
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox, ElTooltip } from 'element-plus'
import { IconUpload, IconSearch, IconPencil, IconTrash, IconDownload, IconPhoto, IconZoomIn } from '@tabler/icons-vue'
import AppDialog from '../components/AppDialog.vue'
import { readFileAsDataUrl } from '../state/canvas.js'
import { ASSET_CATEGORIES, categoryLabel, aiAssets, loadAiAssets, uploadAiAsset, updateAiAsset, deleteAiAsset } from '../state/ai-assets.js'

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const MAX_BYTES = 20 * 1024 * 1024

const loading = ref(true)
const uploading = ref(false)
const dragging = ref(false)
const activeCategory = ref('all')
const keyword = ref('')
const fileInput = ref(null)

const preview = reactive({ open: false, url: '', name: '' })
const editDialog = reactive({ open: false, id: '', name: '', category: 'other', tags: '', saving: false })

const uploadCategory = computed(() => (activeCategory.value === 'all' ? 'other' : activeCategory.value))
const filtered = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return aiAssets.value.filter(item => {
    if (activeCategory.value !== 'all' && item.category !== activeCategory.value) return false
    if (q && !String(item.name || '').toLowerCase().includes(q) && !String(item.tags || '').toLowerCase().includes(q)) return false
    return true
  })
})

function formatSize(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

async function handleFiles(files) {
  const list = [...(files || [])]
  if (!list.length) return
  uploading.value = true
  let ok = 0
  try {
    for (const file of list) {
      if (!IMAGE_TYPES.includes(file.type)) { ElMessage.warning(`「${file.name}」不是 PNG、JPG 或 WebP 图片`); continue }
      if (file.size > MAX_BYTES) { ElMessage.warning(`「${file.name}」超过 20MB`); continue }
      try {
        const dataUrl = await readFileAsDataUrl(file)
        const baseName = file.name.replace(/\.[^.]+$/, '') || '未命名资产'
        await uploadAiAsset({ name: baseName, category: uploadCategory.value, dataUrl })
        ok++
      } catch (error) {
        ElMessage.error(`「${file.name}」上传失败：${error.message}`)
      }
    }
    if (ok) ElMessage.success(`已上传 ${ok} 项资产，可在画布与生图/生视频页输入 @ 直接引用`)
  } finally {
    uploading.value = false
  }
}

function onPick(event) {
  handleFiles(event.target.files)
  event.target.value = ''
}

function onDrop(event) {
  dragging.value = false
  handleFiles(event.dataTransfer?.files)
}

function openPreview(item) {
  preview.url = item.url
  preview.name = item.name
  preview.open = true
}

function openEdit(item) {
  editDialog.id = item.id
  editDialog.name = item.name
  editDialog.category = item.category || 'other'
  editDialog.tags = item.tags || ''
  editDialog.open = true
}

async function saveEdit() {
  const name = editDialog.name.trim()
  if (!name) return ElMessage.warning('资产名称不能为空')
  editDialog.saving = true
  try {
    await updateAiAsset(editDialog.id, { name, category: editDialog.category, tags: editDialog.tags.trim() })
    editDialog.open = false
    ElMessage.success('已更新资产信息')
  } catch (error) {
    ElMessage.error('保存失败：' + error.message)
  } finally {
    editDialog.saving = false
  }
}

async function removeItem(item) {
  try {
    await ElMessageBox.confirm(`删除资产「${item.name}」？本地图片文件也会一并删除，无法恢复。`, '删除资产', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  try {
    await deleteAiAsset(item.id)
    ElMessage.success('已删除资产')
  } catch (error) {
    ElMessage.error('删除失败：' + error.message)
  }
}

onMounted(async () => {
  loading.value = true
  try {
    await loadAiAssets({ force: true })
  } catch (error) {
    ElMessage.error('读取资产库失败：' + error.message)
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <section
    class="ai-assets-page"
    :class="{ 'is-dragging': dragging }"
    aria-label="AI 创作资产库"
    @dragover.prevent="dragging = true"
    @dragleave.self="dragging = false"
    @drop.prevent="onDrop"
  >
    <header class="ai-assets-bar">
      <div class="ai-assets-intro">
        <h1>资产库</h1>
        <span>{{ aiAssets.length }} 项素材 · 在无限画布、图片生成、视频生成页输入 @ 可直接引用</span>
      </div>
      <div class="ai-assets-actions">
        <el-input
          v-model="keyword"
          class="ai-assets-search"
          clearable
          placeholder="搜索资产名称或标签…"
          aria-label="搜索资产"
        >
          <template #prefix><IconSearch :size="15" /></template>
        </el-input>
        <el-button type="primary" :loading="uploading" @click="fileInput?.click()">
          <IconUpload :size="16" />上传资产
        </el-button>
        <input ref="fileInput" hidden type="file" accept="image/png,image/jpeg,image/webp" multiple @change="onPick" />
      </div>
    </header>

    <div class="ai-assets-cats" role="tablist" aria-label="资产分类">
      <button
        v-for="cat in ASSET_CATEGORIES"
        :key="cat.value"
        type="button"
        role="tab"
        :aria-selected="activeCategory === cat.value"
        :class="{ active: activeCategory === cat.value }"
        @click="activeCategory = cat.value"
      >
        {{ cat.label }}
      </button>
    </div>

    <div v-if="loading" class="ai-assets-empty">正在读取资产库…</div>

    <div v-else-if="!aiAssets.length" class="ai-assets-empty">
      <IconPhoto :size="36" />
      <strong>资产库还是空的</strong>
      <p>上传常用角色、场景、道具或风格参考图（支持拖拽多图上传），在无限画布、图片生成、视频生成中输入 @ 即可直接调用。</p>
      <el-button type="primary" :loading="uploading" @click="fileInput?.click()">
        <IconUpload :size="16" />上传第一张资产
      </el-button>
    </div>

    <div v-else-if="!filtered.length" class="ai-assets-empty">
      <strong>没有找到匹配的资产</strong>
      <p>换个分类或关键词试试。</p>
      <el-button @click="keyword = ''; activeCategory = 'all'">查看全部</el-button>
    </div>

    <div v-else class="ai-assets-grid" role="list">
      <article v-for="item in filtered" :key="item.id" class="ai-asset-card" role="listitem">
        <button type="button" class="ai-asset-thumb" :aria-label="`预览 ${item.name}`" @click="openPreview(item)">
          <img :src="item.url" :alt="item.name" loading="lazy" />
          <span class="ai-asset-zoom" aria-hidden="true"><IconZoomIn :size="16" /></span>
        </button>
        <div class="ai-asset-body">
          <div class="ai-asset-head">
            <strong :title="item.name">{{ item.name }}</strong>
            <span class="ai-asset-cat">{{ categoryLabel(item.category) }}</span>
          </div>
          <div class="ai-asset-foot">
            <small>{{ formatSize(item.bytes) }}<template v-if="item.tags"> · {{ item.tags }}</template></small>
            <div class="ai-asset-ops">
              <ElTooltip content="编辑信息">
                <button type="button" class="ai-asset-op" aria-label="编辑资产" @click="openEdit(item)"><IconPencil :size="14" /></button>
              </ElTooltip>
              <ElTooltip content="下载">
                <a class="ai-asset-op" :href="item.url + '?download=1'" download aria-label="下载资产"><IconDownload :size="14" /></a>
              </ElTooltip>
              <ElTooltip content="删除">
                <button type="button" class="ai-asset-op is-danger" aria-label="删除资产" @click="removeItem(item)"><IconTrash :size="14" /></button>
              </ElTooltip>
            </div>
          </div>
        </div>
      </article>
    </div>

    <AppDialog v-model="editDialog.open" title="编辑资产" :width="440">
      <el-form label-position="top">
        <el-form-item label="资产名称（@ 引用时显示）">
          <el-input v-model="editDialog.name" maxlength="100" placeholder="例如：项云峰、雨夜骑楼" />
        </el-form-item>
        <el-form-item label="分类">
          <el-select v-model="editDialog.category" style="width: 100%">
            <el-option v-for="c in ASSET_CATEGORIES.filter(x => x.value !== 'all')" :key="c.value" :value="c.value" :label="c.label" />
          </el-select>
        </el-form-item>
        <el-form-item label="标签（可选，用于搜索）">
          <el-input v-model="editDialog.tags" maxlength="200" placeholder="例如：主角, 写实, 1980年代" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editDialog.open = false">取消</el-button>
        <el-button type="primary" :loading="editDialog.saving" @click="saveEdit">保存</el-button>
      </template>
    </AppDialog>

    <AppDialog v-model="preview.open" :title="preview.name || '查看资产'" :width="860">
      <img class="ai-asset-preview-large" :src="preview.url" :alt="preview.name" />
    </AppDialog>
  </section>
</template>

<style scoped>
.ai-assets-page { display: flex; flex-direction: column; gap: 18px; min-height: 100%; color: var(--color-ink); }
.ai-assets-page.is-dragging { outline: 2px dashed var(--color-accent); outline-offset: -4px; border-radius: var(--radius-card); }
.ai-assets-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 14px; }
.ai-assets-intro { display: flex; align-items: baseline; flex-wrap: wrap; gap: 12px; min-width: 0; }
.ai-assets-intro h1 { margin: 0; font-size: 22px; font-weight: 700; letter-spacing: -.01em; }
.ai-assets-intro span { color: var(--color-muted); font-size: 13px; }
.ai-assets-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.ai-assets-search { width: 220px; }
.ai-assets-actions .el-button { display: inline-flex; align-items: center; gap: 6px; }
.ai-assets-cats { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.ai-assets-cats button { height: 32px; padding: 0 14px; border: 1px solid var(--color-line); border-radius: 999px; background: var(--color-surface); color: var(--color-ink-2); font: inherit; font-size: 13px; cursor: pointer; transition: background var(--duration) var(--ease), color var(--duration) var(--ease), border-color var(--duration) var(--ease); }
.ai-assets-cats button:hover { border-color: var(--color-accent-line); color: var(--color-ink); }
.ai-assets-cats button.active { border-color: var(--color-accent); background: var(--color-accent-soft); color: var(--color-accent-strong); font-weight: 600; }
.ai-assets-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; }
.ai-asset-card { display: flex; flex-direction: column; overflow: hidden; border: 1px solid var(--color-line); border-radius: var(--radius-card); background: var(--color-surface); transition: border-color var(--duration) var(--ease), box-shadow var(--duration) var(--ease), transform var(--duration) var(--ease); }
.ai-asset-card:hover { border-color: var(--color-accent-line); box-shadow: 0 8px 24px color-mix(in srgb, var(--color-ink) 8%, transparent); transform: translateY(-2px); }
.ai-asset-thumb { position: relative; aspect-ratio: 4 / 3; width: 100%; padding: 0; overflow: hidden; border: 0; border-bottom: 1px solid var(--color-line-soft); background: var(--color-sunken); cursor: pointer; }
.ai-asset-thumb img { display: block; width: 100%; height: 100%; object-fit: cover; transition: transform .3s var(--ease); }
.ai-asset-card:hover .ai-asset-thumb img { transform: scale(1.03); }
.ai-asset-zoom { position: absolute; right: 8px; bottom: 8px; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: rgba(20, 20, 24, .55); color: #fff; opacity: 0; transition: opacity var(--duration) var(--ease); }
.ai-asset-thumb:hover .ai-asset-zoom { opacity: 1; }
.ai-asset-body { display: flex; flex-direction: column; gap: 8px; padding: 12px 14px; }
.ai-asset-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ai-asset-head strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; font-weight: 600; }
.ai-asset-cat { flex-shrink: 0; padding: 2px 8px; border-radius: 999px; background: var(--color-sunken); color: var(--color-muted); font-size: 11.5px; }
.ai-asset-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ai-asset-foot small { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-faint); font-size: 12px; font-variant-numeric: tabular-nums; }
.ai-asset-ops { display: flex; align-items: center; gap: 2px; flex-shrink: 0; }
.ai-asset-op { display: grid; place-items: center; width: 26px; height: 26px; padding: 0; border: 0; border-radius: var(--radius-small); background: transparent; color: var(--color-muted); text-decoration: none; cursor: pointer; transition: background var(--duration) var(--ease), color var(--duration) var(--ease); }
.ai-asset-op:hover { background: var(--color-accent-soft); color: var(--color-accent-strong); }
.ai-asset-op.is-danger:hover { background: color-mix(in srgb, var(--color-danger) 12%, transparent); color: var(--color-danger); }
.ai-assets-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; min-height: 300px; padding: 36px 20px; border: 1px dashed var(--color-line); border-radius: var(--radius-card); background: var(--color-surface); color: var(--color-muted); text-align: center; }
.ai-assets-empty strong { color: var(--color-ink); font-size: 16px; }
.ai-assets-empty p { max-width: 440px; margin: 0 0 6px; font-size: 13.5px; line-height: 1.7; }
.ai-asset-preview-large { display: block; max-width: 100%; max-height: 74vh; margin: 0 auto; border-radius: 10px; }
@media (max-width: 720px) { .ai-assets-search { width: 100%; } }
</style>
