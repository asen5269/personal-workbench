<script setup>
import { reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { IconSparkles, IconCheck } from '@tabler/icons-vue'
import AppDialog from '../AppDialog.vue'
import { readModelConfig, isConfigured } from '../../state/model-config.js'
import { openSettings } from '../../state/ui.js'
import { NOVEL_GENRE_GROUPS, findGenrePreset } from '../../utils/novel-genres.js'

const props = defineProps({ modelValue: Boolean })
const emit = defineEmits(['update:modelValue', 'created'])

const step = ref(1)
const busy = ref('')
const titleCandidates = ref([])
const biblePreview = ref(null)

const PREFS_KEY = 'workbench-novel-prefs'
const DEFAULT_PREFS = {
  genre: '都市异能',
  platform: '起点',
  pov: '第三人称有限视角',
  tone: '克制硬核、节奏紧凑、带悬疑感',
  target_words: 300000,
  chapter_words: 3000,
}

function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null')
    return saved && typeof saved === 'object' ? { ...DEFAULT_PREFS, ...saved } : { ...DEFAULT_PREFS }
  } catch { return { ...DEFAULT_PREFS } }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({
      genre: form.genre,
      platform: form.platform,
      pov: form.pov,
      tone: form.tone,
      target_words: form.target_words,
      chapter_words: form.chapter_words,
    }))
  } catch {}
}

const initialPrefs = loadPrefs()
const hasSavedPrefs = ref(Boolean(localStorage.getItem(PREFS_KEY)))

const form = reactive({
  title: '',
  subtitle: '',
  premise: '',
  ...initialPrefs,
})

const PLATFORMS = ['起点', '番茄', '晋江', '七猫', '刺猬猫', '知乎盐言', '出版文学']
const POVS = ['第三人称有限视角', '第一人称视角', '第三人称全知视角', '双主角交替视角']

function onGenreChange(val) {
  const preset = findGenrePreset(val)
  if (preset && (!form.tone || NOVEL_GENRE_GROUPS.some(g => g.items.some(i => i.tone === form.tone)) || form.tone === DEFAULT_PREFS.tone)) {
    form.tone = preset.tone
  }
}

function reset() {
  step.value = 1
  busy.value = ''
  titleCandidates.value = []
  biblePreview.value = null
  Object.assign(form, { title: '', subtitle: '', premise: '', ...loadPrefs() })
}

function clearSavedPrefs() {
  try { localStorage.removeItem(PREFS_KEY) } catch {}
  hasSavedPrefs.value = false
  Object.assign(form, DEFAULT_PREFS)
  ElMessage.success('已恢复默认开书偏好')
}

function close() {
  emit('update:modelValue', false)
}

function getChatConfig() {
  const cfg = readModelConfig('chat')
  if (!isConfigured(cfg)) {
    ElMessage.warning('请先在「设置 → 模型配置」中填写语言模型')
    openSettings('models', 'chat')
    return null
  }
  return cfg
}

async function generateTitles() {
  if (!form.premise.trim()) return ElMessage.warning('请先写下你的核心创意或主角设定')
  const config = getChatConfig()
  if (!config) return
  busy.value = 'titles'
  try {
    const res = await fetch('/api/novels/ai/wizard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, step: 'titles', ...form }),
    })
    const body = await res.json()
    if (!res.ok) throw new Error(body.error || '生成候选书名失败')
    titleCandidates.value = body.titles || []
    if (titleCandidates.value.length && !form.title) {
      form.title = titleCandidates.value[0].title
      form.subtitle = titleCandidates.value[0].subtitle || ''
    }
  } catch (e) {
    ElMessage.error(e.message || '生成失败')
  } finally {
    busy.value = ''
  }
}

function pickTitle(item) {
  form.title = item.title
  form.subtitle = item.subtitle || ''
}

async function generateBible() {
  if (!form.title.trim()) return ElMessage.warning('请先确定书名')
  const config = getChatConfig()
  if (!config) return
  busy.value = 'bible'
  try {
    const res = await fetch('/api/novels/ai/wizard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, step: 'bible', ...form }),
    })
    const body = await res.json()
    if (!res.ok) throw new Error(body.error || '生成设定集失败')
    biblePreview.value = body
    ElMessage.success('已生成世界观、角色档案与黄金三章细纲')
  } catch (e) {
    ElMessage.error(e.message || '生成失败')
  } finally {
    busy.value = ''
  }
}

async function createNovel() {
  if (!form.title.trim()) return ElMessage.warning('请填写书名')
  busy.value = 'create'
  try {
    const genrePreset = findGenrePreset(form.genre)
    const defaultStyleRules = genrePreset?.styleRules || ''
    const payload = {
      ...form,
      style_rules: biblePreview.value?.style_rules || defaultStyleRules,
      ...(biblePreview.value ? {
        world_summary: biblePreview.value.world_summary || '',
        outline: biblePreview.value.outline || '',
        worldEntries: biblePreview.value.worldEntries || [],
        characters: biblePreview.value.characters || [],
        initialVolume: biblePreview.value.initialVolume || null,
        chapters: biblePreview.value.chapters || [],
      } : {}),
    }
    const res = await fetch('/api/novels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const created = await res.json()
    if (!res.ok) throw new Error(created.error || '创建失败')
    savePrefs()
    hasSavedPrefs.value = true
    ElMessage.success(`《${created.title}》开书成功`)
    emit('created', created)
    reset()
    close()
  } catch (e) {
    ElMessage.error(e.message || '创建失败')
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <AppDialog
    :model-value="props.modelValue"
    title="向导式开书"
    description="三步搭好长篇小说工程骨架：定位题材、敲定书名、可选 AI 一键生成世界观/角色/黄金三章细纲。"
    :width="720"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="nw-steps">
      <button type="button" :class="{ active: step === 1, done: step > 1 }" @click="step = 1"><span>1</span>核心定位</button>
      <button type="button" :class="{ active: step === 2, done: step > 2 }" @click="step = 2"><span>2</span>书名与规格</button>
      <button type="button" :class="{ active: step === 3 }" @click="step = 3"><span>3</span>初始设定骨架</button>
    </div>

    <!-- Step 1 -->
    <div v-if="step === 1" class="nw-pane">
      <div v-if="hasSavedPrefs" class="nw-pref-bar">
        <span>已自动带入你上次的创作偏好（题材 / 平台 / 视角 / 字数规格）</span>
        <el-button text size="small" @click="clearSavedPrefs">恢复默认</el-button>
      </div>
      <div class="nw-row-2">
        <label class="nw-field">
          <span>题材类型（可搜索或自定义输入）</span>
          <el-select v-model="form.genre" filterable allow-create default-first-option @change="onGenreChange">
            <el-option-group v-for="group in NOVEL_GENRE_GROUPS" :key="group.label" :label="group.label">
              <el-option v-for="item in group.items" :key="item.value" :label="item.value" :value="item.value" />
            </el-option-group>
          </el-select>
        </label>
        <label class="nw-field">
          <span>目标平台</span>
          <el-select v-model="form.platform">
            <el-option v-for="p in PLATFORMS" :key="p" :label="p" :value="p" />
          </el-select>
        </label>
      </div>
      <div class="nw-row-2">
        <label class="nw-field">
          <span>叙事视角</span>
          <el-select v-model="form.pov">
            <el-option v-for="v in POVS" :key="v" :label="v" :value="v" />
          </el-select>
        </label>
        <label class="nw-field">
          <span>文风基调</span>
          <el-input v-model="form.tone" placeholder="例如：克制冷峻、幽默反差、细腻写实" />
        </label>
      </div>
      <label class="nw-field">
        <span>核心创意 / 主角身份 / 核心矛盾</span>
        <el-input
          v-model="form.premise"
          type="textarea"
          :rows="4"
          placeholder="写下你的脑洞、金手指、主角核心困境与第一卷想讲的故事……"
        />
      </label>
    </div>

    <!-- Step 2 -->
    <div v-else-if="step === 2" class="nw-pane">
      <div class="nw-ai-bar">
        <span>还没有敲定书名？让 AI 根据你的核心创意给出 4 个差异化候选。</span>
        <el-button type="primary" plain :loading="busy === 'titles'" @click="generateTitles">
          <IconSparkles :size="15" />AI 生成候选书名
        </el-button>
      </div>
      <div v-if="titleCandidates.length" class="nw-candidates">
        <button
          v-for="(c, idx) in titleCandidates"
          :key="idx"
          type="button"
          class="nw-cand"
          :class="{ selected: form.title === c.title }"
          @click="pickTitle(c)"
        >
          <strong>《{{ c.title }}》</strong>
          <small>{{ c.subtitle }}</small>
          <span v-if="c.hook">{{ c.hook }}</span>
        </button>
      </div>
      <div class="nw-row-2">
        <label class="nw-field">
          <span>小说书名 *</span>
          <el-input v-model="form.title" maxlength="60" placeholder="输入最终书名" />
        </label>
        <label class="nw-field">
          <span>一句话简介 / 卖点</span>
          <el-input v-model="form.subtitle" maxlength="120" placeholder="可选，用于书架展示与封面提示" />
        </label>
      </div>
      <div class="nw-row-2">
        <label class="nw-field">
          <span>全书目标字数</span>
          <el-input-number v-model="form.target_words" :min="10000" :max="5000000" :step="50000" />
        </label>
        <label class="nw-field">
          <span>单章目标字数</span>
          <el-input-number v-model="form.chapter_words" :min="1000" :max="12000" :step="500" />
        </label>
      </div>
    </div>

    <!-- Step 3 -->
    <div v-else class="nw-pane">
      <div class="nw-ai-bar">
        <span>可选：让 AI 一次性搭好《{{ form.title || '新书' }}》的世界观、3-4 位核心角色与黄金三章细纲；也可以跳过直接空白开书。</span>
        <el-button type="primary" :loading="busy === 'bible'" @click="generateBible">
          <IconSparkles :size="15" />{{ biblePreview ? '重新生成设定包' : 'AI 一键搭骨架' }}
        </el-button>
      </div>
      <div v-if="biblePreview" class="nw-bible-preview">
        <div class="nw-bp-block">
          <strong>世界观总览</strong>
          <p>{{ biblePreview.world_summary }}</p>
        </div>
        <div class="nw-bp-block">
          <strong>角色档案（{{ biblePreview.characters?.length || 0 }} 人）</strong>
          <ul>
            <li v-for="c in biblePreview.characters || []" :key="c.name">
              <b>{{ c.name }}</b>（{{ c.archetype || c.role }}）：{{ c.personality }}
            </li>
          </ul>
        </div>
        <div class="nw-bp-block">
          <strong>黄金三章细纲（{{ biblePreview.chapters?.length || 0 }} 章）</strong>
          <ul>
            <li v-for="ch in biblePreview.chapters || []" :key="ch.idx">
              <b>第{{ ch.idx }}章《{{ ch.title }}》</b>：{{ ch.outline }}
            </li>
          </ul>
        </div>
      </div>
      <p v-else class="nw-hint">点击上方「AI 一键搭骨架」自动生成初始设定，或直接点击右下角「立即开书」进入工作台手动搭建。</p>
    </div>

    <template #footer>
      <el-button @click="close">取消</el-button>
      <el-button v-if="step > 1" @click="step--">上一步</el-button>
      <el-button v-if="step < 3" type="primary" @click="step++">下一步</el-button>
      <el-button v-else type="primary" :loading="busy === 'create'" @click="createNovel">
        <IconCheck :size="15" />立即开书
      </el-button>
    </template>
  </AppDialog>
</template>
