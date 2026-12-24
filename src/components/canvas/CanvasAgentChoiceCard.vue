<script setup>
// 画布 Agent 交互式逐步选择卡（Step-by-Step Choice Wizard）：
// - 每次仅展示当前 1 题（多题时自动分步 1/N → 2/N → …），单选点击后自动进入下一题，最后一题点击直接提交
// - 每一题选项列表末尾均固定附带「其他（自己输入）」选项（常见 4 个推荐项 + 第 5 项自定义输入）
// - 作答完成后自动折叠为紧凑的「已选择」摘要条，持久化到后端，不占满对话高度
import { ref, computed, watch, nextTick } from 'vue'
import {
  IconCheck, IconChevronRight, IconChevronLeft, IconPencil, IconSend2, IconSparkles,
} from '@tabler/icons-vue'

const props = defineProps({
  choices: { type: Object, required: true },
  disabled: { type: Boolean, default: false },
})

const emit = defineEmits(['submit'])

const questions = computed(() => (Array.isArray(props.choices?.questions) ? props.choices.questions : []))
const isAnswered = computed(() => Boolean(props.choices?.answered))
const totalSteps = computed(() => questions.value.length)

const stepIndex = ref(0)
const draft = ref({})       // { [qid]: string[] } 预设选项选中集合
const customOpen = ref({})  // { [qid]: boolean } 是否展开「其他（自己输入）」
const customTexts = ref({}) // { [qid]: string } 各题自定义输入内容
const customInputRef = ref(null)

const currentQ = computed(() => questions.value[stepIndex.value] || questions.value[0] || null)
const isLastStep = computed(() => stepIndex.value >= totalSteps.value - 1)

watch(
  () => props.choices,
  val => {
    if (val?.answered && val.answers && typeof val.answers === 'object') {
      draft.value = { ...val.answers }
    } else if (!val?.answered) {
      stepIndex.value = 0
      draft.value = {}
      customOpen.value = {}
      customTexts.value = {}
    }
  },
  { immediate: true },
)

function presetSelected(qid) {
  const src = isAnswered.value ? (props.choices?.answers || {}) : draft.value
  const list = src[qid]
  return Array.isArray(list) ? list : []
}

function isPresetPicked(qid, label) {
  return presetSelected(qid).includes(label)
}

function isCustomActive(qid) {
  return Boolean(customOpen.value[qid])
}

function stepSummary(q) {
  const picked = [...presetSelected(q.id)]
  const custom = !isAnswered.value && isCustomActive(q.id) ? String(customTexts.value[q.id] || '').trim() : ''
  if (custom && !picked.includes(custom)) picked.push(custom)
  return picked
}

function collectAllAnswers() {
  const answers = {}
  const customParts = []
  for (const q of questions.value) {
    const picked = [...(Array.isArray(draft.value[q.id]) ? draft.value[q.id] : [])]
    const custom = isCustomActive(q.id) ? String(customTexts.value[q.id] || '').trim() : ''
    if (custom) {
      if (!picked.includes(custom)) picked.push(custom)
      customParts.push(custom)
    }
    if (picked.length) answers[q.id] = picked
  }
  return { answers, customNote: customParts.join('；') }
}

function formatAnswerPrompt(answersMap) {
  const parts = []
  for (const q of questions.value) {
    const picked = answersMap[q.id] || []
    if (!picked.length) continue
    if (questions.value.length === 1 && picked.length === 1) {
      const opt = q.options.find(o => o.label === picked[0])
      if (opt) {
        parts.push(opt.desc ? `我选择「${opt.label}」（${opt.desc}）` : `我选择「${opt.label}」`)
      } else {
        parts.push(`我自定义：${picked[0]}`)
      }
    } else {
      const cleanQ = q.question.replace(/[？?：:]+$/, '')
      parts.push(`${cleanQ}：${picked.join('、')}`)
    }
  }
  return parts.join('；')
}

function submitAll() {
  if (isAnswered.value || props.disabled) return
  const { answers, customNote } = collectAllAnswers()
  const promptText = formatAnswerPrompt(answers)
  if (!promptText) return
  emit('submit', { answers, customNote, promptText })
}

function advanceOrSubmit() {
  if (isLastStep.value) {
    submitAll()
  } else {
    stepIndex.value = Math.min(totalSteps.value - 1, stepIndex.value + 1)
  }
}

function onPickPreset(q, opt) {
  if (isAnswered.value || props.disabled) return
  if (q.multiple) {
    const cur = Array.isArray(draft.value[q.id]) ? [...draft.value[q.id]] : []
    const idx = cur.indexOf(opt.label)
    if (idx >= 0) cur.splice(idx, 1)
    else cur.push(opt.label)
    draft.value = { ...draft.value, [q.id]: cur }
    return
  }
  // 单选：立即记录并进入下一步（最后一题直接提交）
  draft.value = { ...draft.value, [q.id]: [opt.label] }
  customOpen.value = { ...customOpen.value, [q.id]: false }
  advanceOrSubmit()
}

function onActivateCustom(q) {
  if (isAnswered.value || props.disabled) return
  if (q.multiple) {
    const nextOpen = !isCustomActive(q.id)
    customOpen.value = { ...customOpen.value, [q.id]: nextOpen }
    if (nextOpen) nextTick(() => customInputRef.value?.focus())
    return
  }
  // 单选点「其他（自己输入）」：取消预设勾选并展开输入框
  draft.value = { ...draft.value, [q.id]: [] }
  customOpen.value = { ...customOpen.value, [q.id]: true }
  nextTick(() => customInputRef.value?.focus())
}

const currentHasSelection = computed(() => {
  const q = currentQ.value
  if (!q) return false
  const hasPreset = (draft.value[q.id] || []).length > 0
  const hasCustom = isCustomActive(q.id) && Boolean(String(customTexts.value[q.id] || '').trim())
  return hasPreset || hasCustom
})

function onConfirmCurrentStep() {
  if (!currentHasSelection.value || isAnswered.value || props.disabled) return
  advanceOrSubmit()
}

function goPrevStep() {
  if (stepIndex.value > 0) stepIndex.value -= 1
}

function jumpToStep(idx) {
  if (isAnswered.value || props.disabled) return
  if (idx >= 0 && idx < totalSteps.value && idx <= stepIndex.value) {
    stepIndex.value = idx
  }
}

// 展示前面步骤已选过的轻量面包屑
const priorSteps = computed(() =>
  questions.value.slice(0, stepIndex.value).map((q, idx) => ({
    idx,
    question: q.question.replace(/[？?：:]+$/, ''),
    picked: stepSummary(q).join('、'),
  })).filter(item => item.picked),
)
</script>

<template>
  <!-- 已作答态：折叠成紧凑摘要卡片，不占满对话高度 -->
  <div
    v-if="isAnswered"
    class="cag-choice-card is-answered"
    role="group"
    aria-label="已完成的创意选择"
  >
    <div class="cag-choice-head">
      <span class="cag-choice-done-title">已确认方向</span>
      <span class="cag-choice-badge is-done">
        <IconCheck :size="11" />
        已选择
      </span>
    </div>
    <div class="cag-choice-summary-list">
      <div v-for="(q, idx) in questions" :key="q.id" class="cag-choice-summary-row">
        <span class="cag-choice-summary-q">
          <template v-if="totalSteps > 1">{{ idx + 1 }}. </template>{{ q.question.replace(/[？?：:]+$/, '') }}
        </span>
        <span class="cag-choice-summary-val">{{ (choices.answers?.[q.id] || []).join('、') || '已跳过' }}</span>
      </div>
    </div>
  </div>

  <!-- 待作答态：每次只呈现当前 1 题，逐步点选前进 -->
  <div
    v-else-if="currentQ"
    class="cag-choice-card"
    role="group"
    aria-label="逐步创意选择框"
  >
    <!-- 多题进度条 & 前序已选项回顾（点击可跳回修改） -->
    <div v-if="totalSteps > 1" class="cag-choice-stepper">
      <div class="cag-choice-dots" :aria-label="`第 ${stepIndex + 1} 步，共 ${totalSteps} 步`">
        <button
          v-for="(q, idx) in questions"
          :key="q.id"
          type="button"
          class="cag-choice-dot"
          :class="{
            'is-current': idx === stepIndex,
            'is-done': idx < stepIndex,
          }"
          :disabled="idx > stepIndex || disabled"
          :title="idx < stepIndex ? `返回修改第 ${idx + 1} 题` : `第 ${idx + 1} 题`"
          @click="jumpToStep(idx)"
        />
      </div>
      <span class="cag-choice-step-count">{{ stepIndex + 1 }} / {{ totalSteps }}</span>
    </div>

    <div v-if="priorSteps.length" class="cag-choice-crumbs">
      <button
        v-for="item in priorSteps"
        :key="item.idx"
        type="button"
        class="cag-choice-crumb"
        :disabled="disabled"
        title="点击返回修改该项"
        @click="jumpToStep(item.idx)"
      >
        <IconCheck :size="11" />
        <span>{{ item.picked }}</span>
      </button>
    </div>

    <div class="cag-choice-section">
      <div class="cag-choice-head">
        <span class="cag-choice-q">
          <span v-if="totalSteps > 1" class="cag-choice-idx">{{ stepIndex + 1 }}.</span>
          {{ currentQ.question }}
        </span>
        <span v-if="currentQ.multiple" class="cag-choice-badge">可多选</span>
        <span v-else class="cag-choice-badge">{{ isLastStep ? '点击即选' : '点选下一步' }}</span>
      </div>

      <div class="cag-choice-options">
        <!-- 预设选项（最多 4 个） -->
        <button
          v-for="opt in currentQ.options"
          :key="opt.label"
          type="button"
          class="cag-choice-opt"
          :class="{ 'is-selected': isPresetPicked(currentQ.id, opt.label) }"
          :disabled="disabled"
          :aria-pressed="isPresetPicked(currentQ.id, opt.label)"
          @click="onPickPreset(currentQ, opt)"
        >
          <span class="cag-choice-indicator" :class="{ 'is-multi': currentQ.multiple }">
            <IconCheck v-if="isPresetPicked(currentQ.id, opt.label)" :size="11" />
          </span>

          <span class="cag-choice-opt-body">
            <span class="cag-choice-opt-top">
              <strong class="cag-choice-opt-label">{{ opt.label }}</strong>
              <span v-if="opt.recommended" class="cag-choice-rec">
                <IconSparkles :size="10" />推荐
              </span>
            </span>
            <span v-if="opt.desc" class="cag-choice-opt-desc">{{ opt.desc }}</span>
          </span>

          <IconChevronRight
            v-if="!currentQ.multiple"
            :size="14"
            class="cag-choice-arrow"
          />
        </button>

        <!-- 第 5 项（末项）：供用户自己输入的自定义选项 -->
        <div
          class="cag-choice-opt is-custom-opt"
          :class="{ 'is-selected': isCustomActive(currentQ.id) }"
          role="button"
          tabindex="0"
          :aria-pressed="isCustomActive(currentQ.id)"
          @click="!isCustomActive(currentQ.id) && onActivateCustom(currentQ)"
          @keydown.enter.self.prevent="onActivateCustom(currentQ)"
        >
          <span
            class="cag-choice-indicator"
            :class="{ 'is-multi': currentQ.multiple }"
            @click.stop="onActivateCustom(currentQ)"
          >
            <IconCheck v-if="isCustomActive(currentQ.id)" :size="11" />
          </span>

          <span class="cag-choice-opt-body">
            <span class="cag-choice-opt-top" @click.stop="onActivateCustom(currentQ)">
              <strong class="cag-choice-opt-label">其他（自己输入）</strong>
              <IconPencil :size="12" class="cag-choice-pencil" />
            </span>

            <span v-if="!isCustomActive(currentQ.id)" class="cag-choice-opt-desc">
              以上都不太合适？点此输入你自己的想法
            </span>

            <div v-else class="cag-choice-inline-custom" @click.stop>
              <input
                ref="customInputRef"
                v-model="customTexts[currentQ.id]"
                data-bare
                type="text"
                class="cag-choice-input"
                :disabled="disabled"
                placeholder="输入你的具体想法，按回车确认…"
                @keydown.enter.prevent="onConfirmCurrentStep"
              />
              <button
                v-if="!currentQ.multiple"
                type="button"
                class="cag-choice-send-mini"
                :disabled="disabled || !String(customTexts[currentQ.id] || '').trim()"
                :title="isLastStep ? '提交选择' : '进入下一步'"
                :aria-label="isLastStep ? '提交选择' : '进入下一步'"
                @click="onConfirmCurrentStep"
              >
                <IconSend2 v-if="isLastStep" :size="13" />
                <IconChevronRight v-else :size="14" />
              </button>
            </div>
          </span>
        </div>
      </div>
    </div>

    <!-- 底部导航栏：上一步（第 2 题起） + 多选确认/下一步按钮 -->
    <div v-if="stepIndex > 0 || currentQ.multiple" class="cag-choice-nav">
      <button
        v-if="stepIndex > 0"
        type="button"
        class="cag-btn is-ghost cag-choice-prev"
        :disabled="disabled"
        @click="goPrevStep"
      >
        <IconChevronLeft :size="14" />
        上一步
      </button>
      <span v-else />

      <button
        v-if="currentQ.multiple"
        type="button"
        class="cag-btn is-primary cag-choice-next"
        :disabled="disabled || !currentHasSelection"
        @click="onConfirmCurrentStep"
      >
        <template v-if="isLastStep">
          <IconCheck :size="14" />
          确认选择并继续
        </template>
        <template v-else>
          下一步
          <IconChevronRight :size="14" />
        </template>
      </button>
    </div>
  </div>
</template>
