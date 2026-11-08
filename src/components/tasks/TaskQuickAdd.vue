<script setup>
import { ref, computed } from 'vue'
import { ElMessage } from 'element-plus'
import { IconPlus, IconCornerDownLeft } from '@tabler/icons-vue'
import { parseQuickAdd, quickAddTokens } from '../../utils/task-rules.js'
import { createTask, useTaskClock } from '../../state/tasks.js'

const props = defineProps({
  defaults: { type: Object, default: () => ({}) }, // 当前视图的默认值，如 { plannedOn } / { list } / { important }
  placeholder: { type: String, default: '添加任务，试试「明天下午3点 交周报 #工作 !」' },
  compact: Boolean,
})
const emit = defineEmits(['created'])
const today = useTaskClock()
const text = ref(''), saving = ref(false), input = ref(null)

const fields = computed(() => {
  if (!text.value.trim()) return null
  const parsed = parseQuickAdd(text.value, today.value), d = props.defaults
  const dated = parsed.plannedOn || parsed.deadline
  return { ...parsed, plannedOn: dated ? parsed.plannedOn : d.plannedOn || null, list: parsed.list || d.list || '', important: parsed.important || !!d.important }
})
const tokens = computed(() => (fields.value ? quickAddTokens(fields.value, today.value) : []))
const renamed = computed(() => fields.value && fields.value.title !== text.value.trim())

async function submit() {
  if (!fields.value || saving.value) return
  saving.value = true
  try {
    const { title, plannedOn, time, deadline, list, important, repeat } = fields.value
    const task = await createTask({ title, plannedOn, time, deadline, list, important, repeat, note: '', checklist: [] })
    text.value = ''
    emit('created', task)
  } catch (error) { ElMessage.error(error.message) }
  finally { saving.value = false; input.value?.focus() }
}
function onEnter(event) {
  if (event.isComposing || event.keyCode === 229) return // 输入法上屏，不提交
  event.preventDefault()
  submit()
}
defineExpose({ focus: () => input.value?.focus() })
</script>

<template>
  <form class="task-quickadd" :class="{ compact, active: text.trim() }" @submit.prevent="submit">
    <div class="task-quickadd-row">
      <IconPlus class="task-quickadd-icon" :size="compact ? 16 : 18" aria-hidden="true" />
      <input
        ref="input"
        v-model="text"
        data-bare
        :placeholder="placeholder"
        maxlength="300"
        aria-label="添加任务"
        enterkeyhint="done"
        autocomplete="off"
        @keydown.enter="onEnter"
        @keydown.esc="text = ''"
      />
      <button v-if="text.trim()" type="submit" class="task-quickadd-submit" :disabled="saving" aria-label="添加">
        <IconCornerDownLeft :size="15" aria-hidden="true" />
      </button>
    </div>
    <div v-if="tokens.length || renamed" class="task-quickadd-preview" aria-live="polite">
      <span v-for="token in tokens" :key="token.kind" class="task-token" :class="'is-' + token.kind">{{ token.text }}</span>
      <span v-if="renamed" class="task-quickadd-title">「{{ fields.title }}」</span>
    </div>
  </form>
</template>
