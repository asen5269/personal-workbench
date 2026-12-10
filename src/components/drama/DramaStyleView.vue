<script setup>
import { ref, reactive, computed, watch } from 'vue'
import {
  IconSparkles, IconDeviceFloppy, IconCopy, IconPhoto, IconUpload,
  IconChevronDown, IconChevronUp, IconPlus, IconWand
} from '@tabler/icons-vue'
import AppDialog from '../AppDialog.vue'
import DramaStyleCardGrid from './DramaStyleCardGrid.vue'
import { isImeEnter } from '../../utils/ime.js'

const props = defineProps({
  project: { type: Object, required: true },
  directorCards: { type: Array, default: () => [] },
  previewBusyIds: { type: Array, default: () => [] },
  batchPreview: {
    type: Object,
    default: () => ({ running: false, cancelled: false, total: 0, done: 0, failed: 0, currentName: '' }),
  },
  busyStyle: Boolean,
  busyLookdev: Boolean,
  busyRecommend: Boolean,
  recommendResult: { type: Object, default: null },
  visualForms: { type: Array, required: true },
  aspectRatios: { type: Array, required: true },
  promptLangs: { type: Array, required: true },
  videoModels: { type: Array, required: true },
  segmentTransitions: { type: Array, required: true },
  combatTiers: { type: Array, default: () => [] },
  charLayouts: { type: Array, required: true },
  sceneSchemes: { type: Array, required: true },
  visualBases: { type: Array, required: true },
})

const emit = defineEmits([
  'generate-style', 'save-style', 'select-card', 'generate-lookdev',
  'upload-lookdev', 'copy', 'preview', 'recommend', 'save-custom-card', 'delete-custom-card',
  'generate-card-preview', 'batch-generate-previews', 'stop-batch-previews', 'upload-card-preview',
])

const styleInstruction = ref('')
const showDetailRules = ref(false)
const uploadInput = ref(null)

const recommendQuery = ref(props.project?.idea_text || '')
watch(() => props.project?.id, () => {
  recommendQuery.value = props.project?.idea_text || ''
})

const activeCard = computed(() => (
  props.directorCards.find(c => c.id === props.project.locks?.directorCardId) || props.directorCards[0] || null
))

const cardPreviewMap = computed(() => {
  const map = new Map()
  for (const c of props.directorCards) map.set(c.id, c.previewImageUrl || '')
  return map
})

const COMBAT_HINTS = {
  auto: '有打斗时由 AI 按题材定档',
  none: '拆分镜和投喂稿不加打戏规则',
  R1: '写实格斗、追逐、暗杀：真实受力，不加特效',
  R2: '多数商业短剧：开局硬撞、高潮定格',
  R3: '仙侠玄幻：法术对轰、特效拉满',
}
const combatHint = computed(() => COMBAT_HINTS[props.project.locks?.combatTier] || COMBAT_HINTS.auto)

function pickUpload(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (file) emit('upload-lookdev', file)
}

function runRecommend() {
  if (props.busyRecommend) return
  emit('recommend', {
    query: recommendQuery.value || props.project.idea_text || props.project.title || '',
    visual_base: '',
  })
}

function onRecommendEnter(e) {
  if (isImeEnter(e)) return
  runRecommend()
}

// 自定义风格卡弹窗
const customOpen = ref(false)
const customForm = reactive({
  name: '',
  base: '真人实拍质感',
  phrase: '',
  eraHint: '',
  artDirection: '',
  lighting: '',
  palette: '',
  cameraRules: '',
  fixedRules: '',
  pitfall: '',
  fight: 1,
  vfx: 1,
})

function openCustomDialog() {
  const sb = props.project.style_bible || {}
  customForm.name = ''
  customForm.base = props.project.locks?.visualBase || '真人实拍质感'
  customForm.phrase = [sb.artDirection, sb.lighting, sb.palette].filter(Boolean).join('·').slice(0, 120)
  customForm.eraHint = sb.era || ''
  customForm.artDirection = sb.artDirection || ''
  customForm.lighting = sb.lighting || ''
  customForm.palette = sb.palette || ''
  customForm.cameraRules = sb.cameraRules || ''
  customForm.fixedRules = sb.fixedRules || ''
  customForm.pitfall = ''
  customForm.fight = 1
  customForm.vfx = 1
  customOpen.value = true
}

function submitCustomCard() {
  if (!customForm.name.trim()) return
  emit('save-custom-card', { ...customForm })
  customOpen.value = false
}

const stars = n => (Number(n) > 0 ? '★'.repeat(Math.min(3, Number(n))) : '—')
</script>

<template>
  <div class="drama-lookdev-layout">
    <!-- 左栏：创作基准锁 + 导演卡 + 智能推荐 + 高级美术规则 -->
    <section class="drama-panel">
      <div class="drama-panel-head">
        <div>
          <h3>导演锁与画风</h3>
          <span class="ds-muted-sub">改动会自动保存；内置 {{ directorCards.length }} 组风格卡，支持按题材推荐与自定义</span>
        </div>
        <div class="drama-head-actions">
          <el-button :loading="busyStyle" type="primary" plain @click="emit('generate-style', styleInstruction)">
            <IconSparkles :size="15" />AI 提炼风格定调
          </el-button>
          <el-button type="primary" @click="emit('save-style')">
            <IconDeviceFloppy :size="15" />保存锁与风格
          </el-button>
        </div>
      </div>

      <!-- 场景方案对比示意卡片 -->
      <div class="ds-scheme-group">
        <label class="ds-group-label">场景工程方案（决定场景参考图的出图形态）</label>
        <div class="ds-scheme-cards">
          <button
            type="button"
            class="ds-scheme-card"
            :class="{ 'is-active': project.locks.sceneScheme === '二合一方案C++' }"
            @click="project.locks.sceneScheme = '二合一方案C++'"
          >
            <svg viewBox="0 0 88 50" class="ds-scheme-svg" aria-hidden="true">
              <polygon points="44,6 76,18 44,30 12,18" fill="currentColor" opacity="0.12" stroke="currentColor" stroke-width="1.5" />
              <polygon points="12,18 44,30 44,44 12,32" fill="currentColor" opacity="0.06" stroke="currentColor" stroke-width="1.5" />
              <polygon points="76,18 44,30 44,44 76,32" fill="currentColor" opacity="0.18" stroke="currentColor" stroke-width="1.5" />
              <circle cx="36" cy="21" r="3" fill="#3b82f6" />
              <circle cx="52" cy="22" r="3" fill="#f97316" />
            </svg>
            <div>
              <strong>二合一方案 C++</strong>
              <span>单幅 45° 等轴测空间 + 彩棋站位（1张同时锁空间与人物走位，偏 3D 沙盘感）</span>
            </div>
          </button>

          <button
            type="button"
            class="ds-scheme-card"
            :class="{ 'is-active': project.locks.sceneScheme === '双图方案C+' }"
            @click="project.locks.sceneScheme = '双图方案C+'"
          >
            <svg viewBox="0 0 88 50" class="ds-scheme-svg" aria-hidden="true">
              <rect x="4" y="6" width="52" height="38" rx="3" fill="currentColor" opacity="0.12" stroke="currentColor" stroke-width="1.5" />
              <rect x="60" y="6" width="24" height="8" rx="1.5" fill="currentColor" opacity="0.18" />
              <rect x="60" y="16" width="24" height="8" rx="1.5" fill="currentColor" opacity="0.18" />
              <rect x="60" y="26" width="24" height="8" rx="1.5" fill="currentColor" opacity="0.18" />
              <rect x="60" y="36" width="24" height="8" rx="1.5" fill="currentColor" opacity="0.18" />
            </svg>
            <div>
              <strong>双图方案 C+（五宫格多视角）</strong>
              <span>左 2/3 高角全景 + 右 1/3 正/背/左/右四向无人空镜（实拍剧推荐使用）</span>
            </div>
          </button>
        </div>
      </div>

      <!-- 基础参数格 -->
      <div class="drama-form-grid">
        <div class="drama-field">
          <label>生成模型版本</label>
          <el-select v-model="project.locks.videoModel">
            <el-option v-for="m in videoModels" :key="m.value" :value="m.value" :label="m.label" />
          </el-select>
        </div>
        <div class="drama-field">
          <label>目标画幅</label>
          <el-select v-model="project.aspect_ratio">
            <el-option v-for="r in aspectRatios" :key="r.value" :value="r.value" :label="r.label" />
          </el-select>
        </div>
        <div class="drama-field">
          <label>影像基底</label>
          <el-select v-model="project.locks.visualBase">
            <el-option v-for="b in visualBases" :key="b" :value="b" :label="b" />
          </el-select>
        </div>
        <div class="drama-field">
          <label>角色资产板式</label>
          <el-select v-model="project.locks.charLayout">
            <el-option v-for="c in charLayouts" :key="c" :value="c" :label="c" />
          </el-select>
        </div>
        <div class="drama-field">
          <label>段缝衔接策略</label>
          <el-select v-model="project.locks.segmentTransition">
            <el-option v-for="t in segmentTransitions" :key="t" :value="t" :label="t" />
          </el-select>
        </div>
        <div v-if="combatTiers.length" class="drama-field">
          <label>打戏档位</label>
          <el-select v-model="project.locks.combatTier">
            <el-option v-for="t in combatTiers" :key="t.value" :value="t.value" :label="t.label" />
          </el-select>
          <small class="ds-field-hint">{{ combatHint }}</small>
        </div>
        <div class="drama-field">
          <label>提示词语言</label>
          <el-select v-model="project.prompt_language">
            <el-option v-for="l in promptLangs" :key="l.value" :value="l.value" :label="l.label" />
          </el-select>
        </div>
      </div>

      <!-- 按题材智能推荐 -->
      <div class="ds-recommend-box">
        <div class="ds-recommend-bar">
          <el-input
            v-model="recommendQuery"
            size="small"
            clearable
            placeholder="输入题材或画面氛围，如：2000年代盗墓写实纪录片、仙侠打斗、都市悬疑…"
            @keydown.enter="onRecommendEnter"
          />
          <el-button size="small" type="primary" plain :loading="busyRecommend" @click="runRecommend">
            <IconWand :size="14" />按题材推荐
          </el-button>
        </div>

        <div v-if="recommendResult" class="ds-recommend-panel">
          <div class="ds-recommend-meta">
            <span>判定：{{ recommendResult.combat ? '含打斗' : '偏文戏/非动作' }}（{{ recommendResult.combatReason }}）</span>
            <span v-if="recommendResult.vfxHigh">· 高特效</span>
            <span v-if="recommendResult.routeKeyword">· 命中「{{ recommendResult.routeKeyword }}」</span>
            <span v-if="recommendResult.excluded?.length" class="ds-muted-sub">· 已排除 {{ recommendResult.excluded.length }} 组不适配卡</span>
          </div>
          <div class="ds-recommend-list">
            <button
              v-for="c in recommendResult.candidates"
              :key="c.id"
              type="button"
              class="ds-rec-card"
              :class="{ 'is-active': project.locks.directorCardId === c.id }"
              @click="emit('select-card', c.id, true)"
            >
              <div v-if="cardPreviewMap.get(c.id)" class="ds-rec-thumb">
                <img :src="cardPreviewMap.get(c.id)" :alt="c.name" loading="lazy" />
              </div>
              <div class="ds-rec-head">
                <strong>{{ c.name }}</strong>
                <span class="drama-badge is-muted">{{ c.base }}</span>
              </div>
              <small>打斗 {{ stars(c.fight) }} · 特效 {{ stars(c.vfx) }} · 落地度 {{ c.readiness || 'A' }}</small>
              <small v-if="c.pitfall" class="ds-rec-warn">避坑：{{ c.pitfall }}</small>
            </button>
          </div>
        </div>
      </div>

      <!-- 导演画风卡可视化缩略图网格 -->
      <div class="drama-field">
        <div class="drama-panel-head">
          <label style="font-size:12.5px;font-weight:500;color:var(--color-muted)">
            导演与视觉风格卡（共 {{ directorCards.length }} 组 · 看图对比光影与质感）
          </label>
          <div class="drama-head-actions">
            <el-button size="small" plain @click="openCustomDialog">
              <IconPlus :size="14" />存为自定义卡
            </el-button>
            <el-button size="small" plain @click="emit('select-card', project.locks.directorCardId, true)">
              将当前卡写入详细定调
            </el-button>
          </div>
        </div>

        <DramaStyleCardGrid
          :cards="directorCards"
          :selected-id="project.locks.directorCardId"
          :visual-bases="visualBases"
          :preview-busy-ids="previewBusyIds"
          :batch-preview="batchPreview"
          @select="id => emit('select-card', id, false)"
          @generate-preview="payload => emit('generate-card-preview', payload)"
          @batch-generate="list => emit('batch-generate-previews', list)"
          @stop-batch="emit('stop-batch-previews')"
          @upload-preview="payload => emit('upload-card-preview', payload)"
          @preview-image="url => emit('preview', url)"
          @delete-custom="card => emit('delete-custom-card', card)"
        />
        <span v-if="activeCard" class="ds-muted-sub" style="margin-top:4px">
          当前已选「{{ activeCard.name }}」· 美学短语：{{ activeCard.phrase }}
          <template v-if="activeCard.pitfall">（避坑：{{ activeCard.pitfall }}）</template>
        </span>
      </div>

      <div class="drama-field">
        <label>AI 定调补充要求（可选）</label>
        <el-input v-model="styleInstruction" placeholder="如：九十年代末东北严冬冷清实拍感、室内保留煤炉暖光…" />
      </div>

      <!-- 折叠高级美术细节 -->
      <div class="ds-collapse-strip">
        <button type="button" class="ds-collapse-trigger" @click="showDetailRules = !showDetailRules">
          <span>
            <strong>展开全剧美术规范细则（时代 / 画风 / 光影 / 色调 / 跨镜固定项）</strong>
            <small>{{ project.style_bible.era ? project.style_bible.era.slice(0, 22) : '待提炼或手动填写' }}</small>
          </span>
          <component :is="showDetailRules ? IconChevronUp : IconChevronDown" :size="16" />
        </button>
        <div v-if="showDetailRules" class="ds-collapse-body">
          <div class="drama-form-grid">
            <div class="drama-field">
              <label>制作形态标签</label>
              <el-select v-model="project.visual_form">
                <el-option v-for="f in visualForms" :key="f" :value="f" :label="f" />
              </el-select>
            </div>
            <div class="drama-field">
              <label>时代背景与器物边界</label>
              <el-input v-model="project.style_bible.era" />
            </div>
            <div class="drama-field is-full">
              <label>整体画风与模型质感</label>
              <el-input v-model="project.style_bible.artDirection" type="textarea" :rows="2" />
            </div>
            <div class="drama-field">
              <label>光影基调</label>
              <el-input v-model="project.style_bible.lighting" type="textarea" :rows="2" />
            </div>
            <div class="drama-field">
              <label>色彩方案</label>
              <el-input v-model="project.style_bible.palette" type="textarea" :rows="2" />
            </div>
            <div class="drama-field">
              <label>机位与焦段规则</label>
              <el-input v-model="project.style_bible.cameraRules" type="textarea" :rows="2" />
            </div>
            <div class="drama-field">
              <label>随场次微调项</label>
              <el-input v-model="project.style_bible.variableRules" type="textarea" :rows="2" />
            </div>
            <div class="drama-field is-full">
              <label>跨镜固定项（防止换镜漂移）</label>
              <el-input v-model="project.style_bible.fixedRules" type="textarea" :rows="2" />
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 右栏：Lookdev 定调测试图 -->
    <section class="drama-panel">
      <div class="drama-panel-head">
        <h3>风格定调测试图（Lookdev Frame）</h3>
        <div class="drama-head-actions">
          <el-button size="small" @click="uploadInput?.click()"><IconUpload :size="14" />上传</el-button>
          <input ref="uploadInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="pickUpload" />
          <el-button size="small" @click="emit('copy', project.style_bible.lookdevPrompt, '定调提示词')"><IconCopy :size="14" />复制</el-button>
          <el-button size="small" type="primary" :loading="busyLookdev" @click="emit('generate-lookdev')">
            <IconPhoto :size="14" />生成定调图
          </el-button>
        </div>
      </div>

      <div class="drama-preview-box" :class="{ 'is-portrait': project.aspect_ratio === '9:16' }">
        <img v-if="project.style_bible.lookdevImageUrl" :src="project.style_bible.lookdevImageUrl" alt="风格定调图" @click="emit('preview', project.style_bible.lookdevImageUrl)" />
        <span v-else>点击「生成定调图」或上传外部风格样张<br />后续出图会自动挂为风格参考</span>
      </div>

      <div class="drama-field">
        <label>定调测试图提示词</label>
        <el-input v-model="project.style_bible.lookdevPrompt" type="textarea" :rows="7" placeholder="点击左栏「AI 提炼风格定调」或「将当前卡写入详细定调」会自动填入；也可手写后点上方「生成定调图」直接出图…" />
      </div>
    </section>

    <!-- 存为自定义风格卡弹窗 -->
    <AppDialog v-model="customOpen" title="保存自定义风格卡" width="560px">
      <div class="drama-form-grid">
        <div class="drama-field">
          <label>风格卡名称</label>
          <el-input v-model="customForm.name" placeholder="如：千禧年北方刑侦DV纪实" />
        </div>
        <div class="drama-field">
          <label>影像基底</label>
          <el-select v-model="customForm.base">
            <el-option v-for="b in visualBases" :key="b" :value="b" :label="b" />
          </el-select>
        </div>
        <div class="drama-field is-full">
          <label>核心美学短语（直接进提示词）</label>
          <el-input v-model="customForm.phrase" placeholder="如：2000年代DV纪实·CCD深景深·现场可用光…" />
        </div>
        <div class="drama-field is-full">
          <label>时代与器物基准</label>
          <el-input v-model="customForm.eraHint" />
        </div>
        <div class="drama-field is-full">
          <label>画风与渲染质感</label>
          <el-input v-model="customForm.artDirection" type="textarea" :rows="2" />
        </div>
        <div class="drama-field">
          <label>光影基调</label>
          <el-input v-model="customForm.lighting" type="textarea" :rows="2" />
        </div>
        <div class="drama-field">
          <label>色彩方案</label>
          <el-input v-model="customForm.palette" type="textarea" :rows="2" />
        </div>
        <div class="drama-field">
          <label>打斗适配（0~3星）</label>
          <el-input-number v-model="customForm.fight" :min="0" :max="3" style="width:100%" />
        </div>
        <div class="drama-field">
          <label>特效承载（0~3星）</label>
          <el-input-number v-model="customForm.vfx" :min="0" :max="3" style="width:100%" />
        </div>
        <div class="drama-field is-full">
          <label>易跑偏避坑提示（可选）</label>
          <el-input v-model="customForm.pitfall" placeholder="如：禁现代滤镜与大光圈浅景深" />
        </div>
      </div>
      <template #footer>
        <el-button @click="customOpen = false">取消</el-button>
        <el-button type="primary" :disabled="!customForm.name.trim()" @click="submitCustomCard">保存风格卡</el-button>
      </template>
    </AppDialog>
  </div>
</template>
