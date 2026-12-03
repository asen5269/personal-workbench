<script setup>
import { ref, computed, watch } from 'vue'
import { IconSparkles, IconListNumbers, IconPlus, IconTrash, IconArrowRight } from '@tabler/icons-vue'
import { isImeEnter } from '../../utils/ime.js'

const props = defineProps({
  project: { type: Object, required: true },
  episodes: { type: Array, default: () => [] },
  busy: Boolean,
  busyApply: Boolean,
})

const emit = defineEmits(['generate', 'apply', 'open-episode'])

const plan = computed(() => props.project.series_plan)
const totalEpisodes = ref(Math.max(props.project.series_plan?.episodes?.length || 0, props.episodes.length, 10))
watch(() => props.project.id, () => {
  totalEpisodes.value = Math.max(plan.value?.episodes?.length || 0, props.episodes.length, 10)
})
const instruction = ref('')

const episodeByNo = computed(() => new Map(props.episodes.map(e => [e.ep_no, e])))
const missingCount = computed(() => (plan.value?.episodes || []).filter(e => !episodeByNo.value.has(e.ep_no)).length)

function runGenerate() {
  if (props.busy) return
  emit('generate', { total: totalEpisodes.value, instruction: instruction.value })
}
function onInstructionEnter(event) {
  if (isImeEnter(event)) return
  runGenerate()
}

function addRow() {
  const list = plan.value.episodes
  const next = list.length ? Math.max(...list.map(e => e.ep_no)) + 1 : 1
  list.push({ ep_no: next, title: '', goal: '', hook: '', cliffhanger: '' })
}
function removeRow(idx) {
  plan.value.episodes.splice(idx, 1)
}
</script>

<template>
  <div class="ds-plan">
    <div class="ds-toolbar">
      <div class="ds-toolbar-main">
        <h3 class="ds-toolbar-title">全剧规划</h3>
        <div class="ds-duration">
          <span>共</span>
          <el-input-number v-model="totalEpisodes" :min="1" :max="200" size="small" aria-label="规划集数" />
          <span>集</span>
        </div>
        <el-input
          v-model="instruction"
          class="ds-instruction-input"
          placeholder="规划要求（可选）"
          aria-label="规划要求"
          @keydown.enter="onInstructionEnter"
        />
      </div>
      <div class="ds-toolbar-actions">
        <el-button
          v-if="plan.episodes.length"
          :loading="busyApply"
          :disabled="busy"
          :title="missingCount ? `新建 ${missingCount} 个还没有的分集，已有分集只补默认标题和空摘要` : '已有分集只补默认标题和空摘要'"
          @click="emit('apply')"
        >
          <IconListNumbers v-if="!busyApply" :size="15" />{{ missingCount ? `按规划补齐 ${missingCount} 集` : '把规划填进分集' }}
        </el-button>
        <el-button type="primary" :loading="busy" @click="runGenerate">
          <IconSparkles v-if="!busy" :size="15" />{{ busy ? '正在规划…' : plan.episodes.length ? 'AI 重新规划' : 'AI 规划全剧' }}
        </el-button>
      </div>
    </div>

    <section class="drama-panel ds-plan-core" aria-label="全剧主线">
      <div class="drama-field">
        <label>一句话梗概</label>
        <el-input
          v-model="plan.logline"
          type="textarea"
          :autosize="{ minRows: 1, maxRows: 3 }"
          placeholder="谁、想要什么、被什么挡住、最大的反差在哪"
        />
      </div>
      <div class="ds-plan-core-grid">
        <div class="drama-field">
          <label>主线与阶段</label>
          <el-input
            v-model="plan.arcs"
            type="textarea"
            :autosize="{ minRows: 3, maxRows: 10 }"
            placeholder="如：第 1~3 集 开局受辱立人设；第 4~10 集 第一次反击……"
          />
        </div>
        <div class="drama-field">
          <label>终局爆点</label>
          <el-input
            v-model="plan.payoff"
            type="textarea"
            :autosize="{ minRows: 3, maxRows: 10 }"
            placeholder="最后怎么收：谁彻底翻盘，谁付出代价"
          />
        </div>
      </div>
    </section>

    <section class="drama-panel" aria-label="分集规划">
      <div class="ds-section-head">
        <h3>分集规划</h3>
        <span class="ds-muted-sub">
          {{ plan.episodes.length ? `${plan.episodes.length} 集；写剧本时 AI 会参考本集和前后集的规划` : '还没有规划' }}
        </span>
        <el-button text size="small" class="ds-head-end" @click="addRow"><IconPlus :size="14" />加一集</el-button>
      </div>

      <div v-if="!plan.episodes.length" class="drama-empty" style="padding:32px 16px">
        <p>定好集数后点「AI 规划全剧」，会按故事灵感和原著章节排出每集的目标、开场钩子和集尾断章。</p>
      </div>

      <ol v-else class="ds-plan-list">
        <li v-for="(row, idx) in plan.episodes" :key="row.ep_no + '-' + idx" class="ds-plan-row">
          <div class="ds-plan-row-head">
            <span class="ds-ep-code">EP{{ String(row.ep_no).padStart(3, '0') }}</span>
            <el-input v-model="row.title" class="ds-title-input" placeholder="本集标题" aria-label="本集标题" />
            <el-button
              v-if="episodeByNo.has(row.ep_no)"
              text
              size="small"
              @click="emit('open-episode', episodeByNo.get(row.ep_no).id)"
            >
              打开<IconArrowRight :size="14" />
            </el-button>
            <span v-else class="ds-plan-missing">未建</span>
            <el-button
              text
              class="ds-icon-btn is-danger"
              title="删除这一集的规划"
              aria-label="删除这一集的规划"
              @click="removeRow(idx)"
            >
              <IconTrash :size="14" />
            </el-button>
          </div>
          <div class="ds-plan-row-body">
            <div class="drama-field">
              <label>本集目标</label>
              <el-input v-model="row.goal" type="textarea" :autosize="{ minRows: 1, maxRows: 4 }" placeholder="主角要拿下或失去什么，谁当场吃瘪" />
            </div>
            <div class="drama-field">
              <label>开场钩子</label>
              <el-input v-model="row.hook" type="textarea" :autosize="{ minRows: 1, maxRows: 3 }" placeholder="开场 3 秒的冲突画面" />
            </div>
            <div class="drama-field">
              <label>集尾断章</label>
              <el-input v-model="row.cliffhanger" type="textarea" :autosize="{ minRows: 1, maxRows: 3 }" placeholder="停在悬念最高点的一个画面" />
            </div>
          </div>
        </li>
      </ol>
    </section>
  </div>
</template>
