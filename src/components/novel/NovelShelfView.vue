<script setup>
import { ref, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { IconPlus, IconBook, IconSparkles, IconDownload, IconTrash, IconFeather, IconBookmark, IconUpload } from '@tabler/icons-vue'
import NovelWizardDialog from './NovelWizardDialog.vue'
import { readModelConfig, isConfigured } from '../../state/model-config.js'
import { openSettings } from '../../state/ui.js'
import { generateNovelCoverUrl } from '../../utils/novel-cover.js'
import { decodeNovelFile, splitTxtChapters } from '../../utils/novel-txt.js'

const emit = defineEmits(['open'])

const novels = ref([])
const loading = ref(true)
const wizardOpen = ref(false)
const coverBusyId = ref('')
const txtPicker = ref(null)
const importingTxt = ref(false)

const fmtWords = n => {
  const v = Number(n) || 0
  if (v >= 1e4) return (v / 1e4).toFixed(1) + ' 万字'
  return v.toLocaleString('zh-CN') + ' 字'
}

async function load() {
  loading.value = true
  try {
    const res = await fetch('/api/novels')
    if (!res.ok) throw new Error('读取作品失败')
    novels.value = await res.json()
  } catch (e) {
    ElMessage.error(e.message || '读取作品失败')
  } finally {
    loading.value = false
  }
}

async function generateCover(novel) {
  const config = readModelConfig('image')
  if (!isConfigured(config)) {
    ElMessage.warning('请先在「设置 → 模型配置」中配置图片模型')
    openSettings('models', 'image')
    return
  }
  coverBusyId.value = novel.id
  try {
    const url = await generateNovelCoverUrl(novel, config)
    const saveRes = await fetch(`/api/novels/${novel.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cover_url: url }),
    })
    if (!saveRes.ok) throw new Error('保存封面失败')
    novel.cover_url = url
    ElMessage.success('已生成并更新小说封面')
  } catch (e) {
    ElMessage.error(e.message || '生成封面失败')
  } finally {
    coverBusyId.value = ''
  }
}

function exportBook(novel, format) {
  window.open(`/api/novels/${encodeURIComponent(novel.id)}/export?format=${format}`, '_blank')
}

async function removeNovel(novel) {
  try {
    await ElMessageBox.confirm(`确定删除《${novel.title}》及其全部大纲、设定、章节与检查点吗？此操作不可撤销。`, '删除作品', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning',
    })
    const res = await fetch(`/api/novels/${novel.id}`, { method: 'DELETE' })
    if (!res.ok) throw new Error('删除失败')
    novels.value = novels.value.filter(x => x.id !== novel.id)
    ElMessage.success('已删除作品')
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message || '删除失败')
  }
}

async function importTxtToShelf(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  if (!/\.(txt|md)$/i.test(file.name) || !file.size || file.size > 20 * 1024 ** 2) {
    return ElMessage.warning('仅支持 20MB 以内的非空 TXT / MD 小说文件')
  }
  importingTxt.value = true
  try {
    const text = await decodeNovelFile(file)
    if (!text) return ElMessage.warning('文件内容为空')
    const title = file.name.replace(/\.(txt|md)$/i, '')
    const chapters = splitTxtChapters(text, title).slice(0, 300)
    const res = await fetch('/api/novels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        genre: '导入作品',
        premise: text.slice(0, 300),
        chapters: chapters.map(c => ({ idx: c.idx, title: c.title, content: c.content })),
      }),
    })
    const created = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(created.error || '导入失败')
    await load()
    ElMessage.success(`已导入《${title}》（${chapters.length} 章），现可在「剧本工坊」直接选择改编`)
    emit('open', created.id)
  } catch (e) {
    ElMessage.error(e.message || '导入失败')
  } finally {
    importingTxt.value = false
  }
}

function onCreated(novel) {
  load()
  emit('open', novel.id)
}

onMounted(load)
</script>

<template>
  <section class="ns-shelf">
    <div class="ns-shelf-bar">
      <div class="ns-shelf-intro">
        <h2>我的小说书架</h2>
        <span>{{ novels.length }} 部作品 · 设定集 / 三级大纲 / 最小上下文流式写作 / 去 AI 味体检 / 伏笔与双时间线</span>
      </div>
      <div style="display:flex;gap:10px;align-items:center">
        <el-button :loading="importingTxt" @click="txtPicker?.click()">
          <IconUpload :size="16" />导入 TXT 到书架
        </el-button>
        <input ref="txtPicker" type="file" accept=".txt,.md,text/plain" hidden @change="importTxtToShelf" />
        <el-button type="primary" @click="wizardOpen = true">
          <IconPlus :size="16" />新建小说（向导开书）
        </el-button>
      </div>
    </div>

    <div v-if="loading" class="ns-empty">正在读取作品书架…</div>
    <div v-else-if="!novels.length" class="ns-empty">
      <IconFeather :size="36" />
      <strong>还没有开始第一部长篇作品</strong>
      <p>支持 3 步向导式开书，自动搭建世界观、人物档案、卷纲、黄金三章细纲与连载追踪看板。</p>
      <el-button type="primary" @click="wizardOpen = true"><IconSparkles :size="15" />立即向导开书</el-button>
    </div>

    <div v-else class="ns-book-grid">
      <article v-for="n in novels" :key="n.id" class="ns-book-card" @click="emit('open', n.id)">
        <div class="ns-book-cover">
          <img v-if="n.cover_url" :src="n.cover_url" :alt="n.title" />
          <div v-else class="ns-cover-placeholder">
            <IconBook :size="28" />
            <strong>{{ n.title }}</strong>
            <small>{{ n.genre || '长篇连载' }}</small>
          </div>
          <el-button
            class="ns-cover-gen"
            size="small"
            :loading="coverBusyId === n.id"
            title="AI 生成 3:4 竖版封面"
            @click.stop="generateCover(n)"
          >
            <IconSparkles v-if="coverBusyId !== n.id" :size="13" />封面
          </el-button>
        </div>

        <div class="ns-book-body">
          <div class="ns-book-head">
            <h3>{{ n.title }}</h3>
            <span class="ns-tag">{{ n.platform }}</span>
          </div>
          <p class="ns-book-sub">{{ n.subtitle || n.premise || '点击进入创作工作台，继续完善世界观与章节' }}</p>

          <div class="ns-book-stats">
            <span>{{ fmtWords(n.total_words) }}</span>
            <span>{{ n.chapter_count }} 章</span>
            <span v-if="n.active_foreshadowing"><IconBookmark :size="12" /> {{ n.active_foreshadowing }} 活跃伏笔</span>
          </div>

          <div class="ns-book-foot" @click.stop>
            <el-button size="small" type="primary" plain @click="emit('open', n.id)">进入写作</el-button>
            <div class="ns-book-ops">
              <el-button text size="small" title="导出 TXT 整书" @click="exportBook(n, 'txt')"><IconDownload :size="14" />TXT</el-button>
              <el-button text size="small" title="导出 Markdown 工程（含设定/伏笔）" @click="exportBook(n, 'md')">MD</el-button>
              <el-button text size="small" type="danger" title="删除作品" @click="removeNovel(n)"><IconTrash :size="14" /></el-button>
            </div>
          </div>
        </div>
      </article>
    </div>

    <NovelWizardDialog v-model="wizardOpen" @created="onCreated" />
  </section>
</template>
