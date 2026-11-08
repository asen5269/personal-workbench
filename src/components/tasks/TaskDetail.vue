<script setup>
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import { ElTimeSelect } from 'element-plus'
import { IconCheck, IconStar, IconStarFilled, IconCalendarEvent, IconFlag, IconRepeat, IconHash, IconX, IconTrash, IconPlus, IconListCheck, IconAlignLeft, IconClockPlay } from '@tabler/icons-vue'
import { startFocus, focus } from '../../state/focus.js'
import { focusOpen } from '../../state/ui.js'
function focusOn(t) { startFocus(t); focusOpen.value = true }
import { REPEAT_RULES, LIMITS, listNames, localDay, addDays, weekdayOf, dayLabel, repeatLabel } from '../../utils/task-rules.js'
import { taskStore, updateTask, setDone, removeTask, useTaskClock } from '../../state/tasks.js'

const props = defineProps({ id: { type: String, required: true } })
const emit = defineEmits(['close'])
const today = useTaskClock()
const task = computed(() => taskStore.items.find(t => t.id === props.id) || taskStore.done.items.find(t => t.id === props.id))

/* 标题与备注：本地草稿，停止输入片刻后保存，切换任务或关闭前立即保存 */
const title = ref(''), note = ref(''), titleInput = ref(null)
let titleTimer, noteTimer
function flush() {
  clearTimeout(titleTimer); clearTimeout(noteTimer)
  const t = task.value
  if (!t) return
  const nextTitle = title.value.trim()
  if (nextTitle && nextTitle !== t.title) updateTask(t.id, { title: nextTitle })
  if (note.value !== t.note) updateTask(t.id, { note: note.value })
}
watch(() => props.id, (id, old) => {
  if (old) flush()
  title.value = task.value?.title || ''
  note.value = task.value?.note || ''
}, { immediate: true })
watch(title, () => { clearTimeout(titleTimer); titleTimer = setTimeout(flush, 700) })
watch(note, () => { clearTimeout(noteTimer); noteTimer = setTimeout(flush, 700) })
function restoreEmptyTitle() { if (!title.value.trim()) title.value = task.value?.title || '' ; flush() }
onBeforeUnmount(flush)
defineExpose({ flush })

/* 属性 */
const patch = values => updateTask(props.id, values)
const plannedOn = computed({
  get: () => task.value?.plannedOn || null,
  set: value => patch(!value && !task.value.deadline && task.value.repeat ? { plannedOn: null, repeat: null } : { plannedOn: value || null }),
})
const time = computed({ get: () => task.value?.time || null, set: value => patch({ time: value || null }) })
const deadline = computed({
  get: () => task.value?.deadline || null,
  set: value => patch(!value && !task.value.plannedOn && task.value.repeat ? { deadline: null, repeat: null } : { deadline: value || null }),
})
const repeat = computed({
  get: () => task.value?.repeat?.rule || '',
  set: rule => {
    if (!rule) return patch({ repeat: null })
    // 重复需要一个起点，没有日期时从今天开始
    patch(task.value.plannedOn || task.value.deadline ? { repeat: { rule } } : { repeat: { rule }, plannedOn: today.value })
  },
})
const list = computed({
  get: () => task.value?.list || '',
  set: value => patch({ list: String(value || '').replace(/[#＃]/g, '').trim().slice(0, LIMITS.list) }),
})
const lists = computed(() => listNames([...taskStore.items, ...taskStore.done.items]))
const dayShortcuts = computed(() => {
  const t = today.value, toMonday = (8 - weekdayOf(t)) % 7 || 7
  return [
    { text: '今天', value: () => new Date(t + 'T00:00') },
    { text: '明天', value: () => new Date(addDays(t, 1) + 'T00:00') },
    { text: '下周一', value: () => new Date(addDays(t, toMonday) + 'T00:00') },
  ]
})
const disablePast = date => localDay(date) < today.value

/* 步骤 */
const newStep = ref('')
const steps = computed(() => task.value?.checklist || [])
const stepProgress = computed(() => (steps.value.length ? `${steps.value.filter(s => s.done).length}/${steps.value.length}` : ''))
const saveSteps = checklist => patch({ checklist })
function toggleStep(index) { saveSteps(steps.value.map((s, i) => (i === index ? { ...s, done: !s.done } : s))) }
function renameStep(index, value) {
  const text = value.trim()
  if (!text) return removeStep(index)
  if (text !== steps.value[index].title) saveSteps(steps.value.map((s, i) => (i === index ? { ...s, title: text } : s)))
}
function removeStep(index) { saveSteps(steps.value.filter((_, i) => i !== index)) }
async function addStep(event) {
  if (event?.isComposing || event?.keyCode === 229) return
  const text = newStep.value.trim()
  if (!text || steps.value.length >= LIMITS.checklist) return
  newStep.value = ''
  saveSteps([...steps.value, { id: crypto.randomUUID(), title: text, done: false }])
}
function stepKey(event, index) {
  if (event.isComposing || event.keyCode === 229) return
  event.target.blur()
}

/* 其他 */
const dateText = stamp => { const d = new Date(stamp), day = localDay(d); return `${dayLabel(day, today.value)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
async function remove() {
  flush()
  emit('close')
  await nextTick()
  removeTask(props.id)
}
function blurOnEnter(event) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  event.target.blur()
}
</script>

<template>
  <article v-if="task" class="task-detail" :class="{ done: task.doneAt }">
    <header class="task-detail-head">
      <button type="button" class="task-check large" role="checkbox" :aria-checked="!!task.doneAt" :aria-label="task.doneAt ? '标记为未完成' : '完成任务'" @click="setDone(task.id, !task.doneAt)">
        <IconCheck :size="15" :stroke-width="3" aria-hidden="true" />
      </button>
      <textarea
        ref="titleInput"
        v-model="title"
        data-bare
        class="task-detail-title"
        rows="1"
        :maxlength="LIMITS.title"
        aria-label="任务标题"
        @keydown.enter="blurOnEnter"
        @blur="restoreEmptyTitle"
      />
      <button type="button" class="task-icon-button" :class="{ on: task.important }" :aria-pressed="task.important" :aria-label="task.important ? '取消重要' : '标为重要'" @click="patch({ important: !task.important })">
        <IconStarFilled v-if="task.important" :size="18" aria-hidden="true" /><IconStar v-else :size="18" aria-hidden="true" />
      </button>
      <button type="button" class="task-icon-button" aria-label="关闭" @click="flush(); emit('close')"><IconX :size="18" aria-hidden="true" /></button>
    </header>

    <dl class="task-props">
      <div>
        <dt><IconCalendarEvent :size="16" aria-hidden="true" />安排</dt>
        <dd class="task-prop-pair">
          <el-date-picker v-model="plannedOn" type="date" value-format="YYYY-MM-DD" class="is-bare" format="M月D日" placeholder="哪天做" :shortcuts="dayShortcuts" aria-label="安排日期" />
          <ElTimeSelect v-model="time" start="06:00" end="23:30" step="00:30" class="is-bare" placeholder="时间" :disabled="!task.plannedOn" aria-label="安排时间" />
        </dd>
      </div>
      <div>
        <dt><IconFlag :size="16" aria-hidden="true" />截止</dt>
        <dd><el-date-picker v-model="deadline" type="date" value-format="YYYY-MM-DD" class="is-bare" format="M月D日" placeholder="最晚哪天" :shortcuts="dayShortcuts" :disabled-date="task.deadline ? undefined : disablePast" aria-label="截止日期" /></dd>
      </div>
      <div>
        <dt><IconRepeat :size="16" aria-hidden="true" />重复</dt>
        <dd>
          <el-select v-model="repeat" class="is-bare" placeholder="不重复" aria-label="重复">
            <el-option label="不重复" value="" />
            <el-option v-for="(label, rule) in REPEAT_RULES" :key="rule" :label="rule === 'monthly' && task.repeat?.day ? repeatLabel({ rule, day: task.repeat.day }) : label" :value="rule" />
          </el-select>
        </dd>
      </div>
      <div>
        <dt><IconHash :size="16" aria-hidden="true" />清单</dt>
        <dd>
          <el-select v-model="list" class="is-bare" filterable allow-create default-first-option clearable placeholder="不放进清单" aria-label="清单">
            <el-option v-for="name in lists" :key="name" :label="name" :value="name" />
          </el-select>
        </dd>
      </div>
    </dl>

    <section class="task-section" aria-labelledby="task-steps-title">
      <h3 id="task-steps-title"><IconListCheck :size="16" aria-hidden="true" />步骤<span v-if="stepProgress">{{ stepProgress }}</span></h3>
      <ul class="task-steps">
        <li v-for="(step, index) in steps" :key="step.id" :class="{ done: step.done }">
          <button type="button" class="task-check small" role="checkbox" :aria-checked="step.done" :aria-label="(step.done ? '取消完成：' : '完成步骤：') + step.title" @click="toggleStep(index)"><IconCheck :size="10" :stroke-width="3" aria-hidden="true" /></button>
          <input data-bare :value="step.title" :maxlength="LIMITS.title" :aria-label="'步骤 ' + (index + 1)" @keydown.enter="stepKey($event, index)" @blur="renameStep(index, $event.target.value)" />
          <button type="button" class="task-step-remove" :aria-label="'删除步骤：' + step.title" @click="removeStep(index)"><IconX :size="14" aria-hidden="true" /></button>
        </li>
        <li v-if="steps.length < LIMITS.checklist" class="task-step-new">
          <IconPlus :size="14" aria-hidden="true" />
          <input v-model="newStep" data-bare :maxlength="LIMITS.title" placeholder="添加步骤，回车确认" aria-label="添加步骤" @keydown.enter.prevent="addStep" />
        </li>
      </ul>
    </section>

    <section class="task-section">
      <h3><IconAlignLeft :size="16" aria-hidden="true" />备注</h3>
      <el-input v-model="note" class="is-bare" type="textarea" :autosize="{ minRows: 4, maxRows: 14 }" :maxlength="LIMITS.note" placeholder="补充细节、链接或想法" aria-label="备注" />
    </section>

    <footer class="task-detail-foot">
      <span>创建于 {{ dateText(task.createdAt) }}<template v-if="task.doneAt"> · 完成于 {{ dateText(task.doneAt) }}</template></span>
      <button v-if="!task.doneAt" type="button" class="task-focus" :disabled="focus.phase !== 'idle'" @click="focusOn(task)"><IconClockPlay :size="15" aria-hidden="true" />{{ focus.phase !== 'idle' && focus.taskId === task.id ? '专注中' : '专注' }}</button>
      <button type="button" class="task-delete" @click="remove"><IconTrash :size="15" aria-hidden="true" />删除</button>
    </footer>
  </article>
  <div v-else class="task-detail-missing">
    <p>这个任务已不存在。</p>
    <el-button @click="emit('close')">关闭</el-button>
  </div>
</template>
