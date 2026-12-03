<script setup>
import { ref, computed } from 'vue'
import { IconSparkles, IconDeviceFloppy, IconCopy, IconPhoto, IconUpload, IconChevronDown, IconChevronUp } from '@tabler/icons-vue'

const props = defineProps({
  project: { type: Object, required: true },
  directorCards: { type: Array, default: () => [] },
  busyStyle: Boolean,
  busyLookdev: Boolean,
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

const emit = defineEmits(['generate-style', 'save-style', 'select-card', 'generate-lookdev', 'upload-lookdev', 'copy', 'preview'])

const styleInstruction = ref('')
const showDetailRules = ref(false)
const uploadInput = ref(null)

const activeCard = computed(() => (
  props.directorCards.find(c => c.id === props.project.locks?.directorCardId) || props.directorCards[0] || null
))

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
</script>

<template>
  <div class="drama-lookdev-layout">
    <!-- 左栏：老李创作基准锁 + 导演卡 + 高级美术规则 -->
    <section class="drama-panel">
      <div class="drama-panel-head">
        <div>
          <h3>导演锁与画风</h3>
          <span class="ds-muted-sub">改动会自动保存；之后提取角色、拆分镜都按这里的设定生成</span>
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

      <!-- 场景方案对比示意卡片：消除 45°等轴测 vs 五宫格 心智落差 -->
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

      <!-- 导演画风卡网格 -->
      <div class="drama-field">
        <div class="drama-panel-head">
          <label style="font-size:12.5px;font-weight:500;color:var(--color-muted)">导演画风卡（点击切换；支持一键套用到细则）</label>
          <el-button size="small" plain @click="emit('select-card', project.locks.directorCardId, true)">
            将当前卡写入详细定调
          </el-button>
        </div>
        <div class="ds-card-picker">
          <button
            v-for="card in directorCards"
            :key="card.id"
            type="button"
            class="ds-style-chip"
            :class="{ 'is-active': project.locks.directorCardId === card.id }"
            @click="emit('select-card', card.id, false)"
          >
            <strong>{{ card.name }}</strong>
            <small>{{ card.base }}</small>
          </button>
        </div>
        <span v-if="activeCard" class="ds-muted-sub" style="margin-top:4px">
          美学短语：{{ activeCard.phrase }}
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
  </div>
</template>
