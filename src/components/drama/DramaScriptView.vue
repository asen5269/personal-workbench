<script setup>
import { ref, computed, watch } from 'vue'
import {
  IconSparkles, IconCheck, IconTrash, IconChevronDown, IconChevronUp,
  IconLayoutSidebarLeftCollapse, IconLayoutSidebarLeftExpand
} from '@tabler/icons-vue'
import { isImeEnter } from '../../utils/ime.js'

const props = defineProps({
  project: { type: Object, required: true },
  episode: { type: Object, required: true },
  canDeleteEpisode: Boolean,
  busy: Boolean,
  planEntry: { type: Object, default: null },
})

const emit = defineEmits(['generate', 'save', 'auto-fill', 'delete-episode', 'open-plan'])

const instruction = ref('')
function onInstructionEnter(event) {
  if (isImeEnter(event) || props.busy) return
  emit('generate', instruction.value)
}
const showWorldAnchor = ref(false)
// 已有剧本时默认收起原著，让剧本编辑区占满；还没写剧本时默认展开，方便对照改编
const showSource = ref(!props.episode?.script_md?.trim())
watch(() => props.episode?.id, () => {
  showSource.value = !props.episode?.script_md?.trim()
  showWorldAnchor.value = false
})

const sourceLabel = computed(() => (props.project.source_type === 'novel' ? '原著素材' : '灵感与梗概'))
const sourceChars = computed(() => String(props.episode?.source_text || '').replace(/\s/g, '').length)

const spokenStats = computed(() => {
  const md = String(props.episode?.script_md || '')
  const chars = md.replace(/[#>*`\-\s]/g, '').length
  const estSec = Math.max(0, Math.round(chars / 7))
  return { chars, estSec }
})
const overTarget = computed(() => (
  Boolean(props.episode?.target_seconds) && spokenStats.value.estSec > props.episode.target_seconds * 1.3
))

const anchorFilledCount = computed(() => {
  const a = props.episode?.world_anchor || {}
  return ['era', 'must_elements', 'forbidden_elements', 'causality'].filter(k => String(a[k] || '').trim()).length
})
</script>

<template>
  <div class="ds-script">
    <!-- 本集工具栏：标识与时长在左，所有操作收拢在右 -->
    <div class="ds-toolbar">
      <div class="ds-toolbar-main">
        <span class="ds-ep-code">EP{{ String(episode.ep_no).padStart(3, '0') }}</span>
        <el-input v-model="episode.title" class="ds-title-input" placeholder="本集标题" aria-label="本集标题" />
        <div class="ds-duration">
          <el-input-number
            v-model="episode.target_seconds"
            :min="15"
            :max="600"
            :step="15"
            :value-on-clear="null"
            placeholder="不限"
            size="small"
            aria-label="目标时长（秒）"
          />
          <span>秒</span>
        </div>
      </div>

      <div class="ds-toolbar-actions">
        <button
          type="button"
          class="ds-toggle"
          :class="{ 'is-on': showSource }"
          :aria-pressed="showSource"
          @click="showSource = !showSource"
        >
          <component :is="showSource ? IconLayoutSidebarLeftCollapse : IconLayoutSidebarLeftExpand" :size="15" />
          {{ sourceLabel }}
        </button>
        <el-button
          v-if="canDeleteEpisode"
          text
          class="ds-icon-btn is-danger"
          title="删除本集"
          aria-label="删除本集"
          @click="emit('delete-episode')"
        >
          <IconTrash :size="15" />
        </el-button>
        <el-button @click="emit('save')"><IconCheck :size="15" />保存</el-button>
        <el-button type="primary" :loading="busy" @click="emit('generate', instruction)">
          <IconSparkles v-if="!busy" :size="15" />{{ busy ? '正在改编…' : 'AI 改编剧本' }}
        </el-button>
      </div>
    </div>

    <div class="ds-script-workspace" :class="{ 'has-source': showSource }">
      <!-- 原著素材：可收起的参考栏 -->
      <section v-if="showSource" class="drama-panel ds-script-source" :aria-label="sourceLabel">
        <div class="ds-section-head">
          <h3>{{ sourceLabel }}</h3>
          <span class="ds-muted-sub">{{ sourceChars ? `${sourceChars} 字` : '仅作改编参考' }}</span>
          <el-button
            v-if="project.source_novel_id && !episode.source_text?.trim()"
            size="small"
            text
            type="primary"
            class="ds-head-end"
            @click="emit('auto-fill')"
          >
            填入第 {{ episode.ep_no }} 章原文
          </el-button>
        </div>

        <el-input
          v-model="episode.source_text"
          type="textarea"
          class="ds-source-text"
          :autosize="{ minRows: 12, maxRows: 26 }"
          placeholder="粘贴小说章节正文，或写下一段创意灵感…"
        />

        <div class="drama-field">
          <label>改编要求（可选）</label>
          <el-input
            v-model="instruction"
            placeholder="如：开场 5 秒强钩子，心理独白改成动作与对白"
            @keydown.enter="onInstructionEnter"
          />
        </div>
      </section>

      <!-- 本集剧本：页面主角 -->
      <section class="drama-panel ds-script-editor" aria-label="本集剧本">
        <button
          v-if="planEntry && (planEntry.goal || planEntry.cliffhanger)"
          type="button"
          class="ds-plan-hint"
          title="AI 改编时会参考这条规划；点这里去全剧规划修改"
          @click="emit('open-plan')"
        >
          <strong>本集规划</strong>
          <span>{{ planEntry.goal }}<template v-if="planEntry.cliffhanger"> · 断章：{{ planEntry.cliffhanger }}</template></span>
        </button>
        <div class="drama-field">
          <label>剧情摘要与集尾钩子</label>
          <el-input
            v-model="episode.summary"
            type="textarea"
            :autosize="{ minRows: 1, maxRows: 4 }"
            placeholder="一句话写清本集冲突和集尾钩子"
          />
        </div>

        <div class="ds-collapse-strip">
          <button
            type="button"
            class="ds-collapse-trigger"
            :aria-expanded="showWorldAnchor"
            @click="showWorldAnchor = !showWorldAnchor"
          >
            <strong>世界锚与因果链</strong>
            <span class="ds-anchor-meter" :class="{ 'is-full': anchorFilledCount === 4 }">{{ anchorFilledCount }}/4</span>
            <small v-if="!showWorldAnchor && episode.world_anchor?.era">{{ episode.world_anchor.era }}</small>
            <component :is="showWorldAnchor ? IconChevronUp : IconChevronDown" :size="16" class="ds-head-end" />
          </button>
          <div v-if="showWorldAnchor" class="ds-collapse-body">
            <div class="drama-form-grid">
              <div class="drama-field">
                <label>时代与地域</label>
                <el-input v-model="episode.world_anchor.era" placeholder="如：2010 年代末，二线城市重点高中" />
              </div>
              <div class="drama-field">
                <label>必须出现的物件</label>
                <el-input v-model="episode.world_anchor.must_elements" placeholder="如：蓝白拉链校服、纸质数学卷" />
              </div>
              <div class="drama-field">
                <label>不能出现的元素</label>
                <el-input v-model="episode.world_anchor.forbidden_elements" placeholder="如：触屏白板、全面屏手机" />
              </div>
              <div class="drama-field">
                <label>核心因果与落败方</label>
                <el-input v-model="episode.world_anchor.causality" placeholder="谁挑衅，谁当场吃瘪" />
              </div>
            </div>
          </div>
        </div>

        <div class="drama-field ds-script-field">
          <label>分场剧本</label>
          <el-input
            v-model="episode.script_md"
            type="textarea"
            class="ds-script-text"
            :autosize="{ minRows: 18 }"
            placeholder="点右上角「AI 改编剧本」生成，或按「## EP001-SC001 内 · 地点 · 时间」逐场编写"
          />
        </div>

        <footer class="ds-foot-bar">
          <span>{{ spokenStats.chars }} 字 · 约 {{ spokenStats.estSec }} 秒（按每秒 7 字估算）</span>
          <span v-if="overTarget" class="ds-warn">比目标 {{ episode.target_seconds }} 秒长不少，拆分镜时可以压一压节奏</span>
          <span v-else>{{ episode.target_seconds ? `目标 ${episode.target_seconds} 秒` : '不限时长，按剧情展开' }}</span>
        </footer>
      </section>
    </div>
  </div>
</template>
