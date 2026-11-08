<script setup>
import { computed, onMounted } from 'vue'
import { IconChecklist } from '@tabler/icons-vue'
import TaskItem from './tasks/TaskItem.vue'
import TaskQuickAdd from './tasks/TaskQuickAdd.vue'
import TaskToast from './tasks/TaskToast.vue'
import { taskStore, loadTasks, useTaskClock, OUTDATED } from '../state/tasks.js'
import { buildGroups, viewCounts, isUpcoming, firstDate, compareTasks, localDay, dayLabel } from '../utils/task-rules.js'
import '../css/tasks.css'

// 总览里的「今日待办」：今天要做的事、完成进度、随手添加。
const emit = defineEmits(['navigate'])
const props = defineProps({ limit: { type: Number, default: 5 } })
const today = useTaskClock()
onMounted(() => loadTasks())

const todays = computed(() => buildGroups('today', taskStore.items, today.value, taskStore.keep).flatMap(g => g.tasks))
const visible = computed(() => todays.value.slice(0, props.limit))
const hidden = computed(() => todays.value.length - visible.value.length)
const overdue = computed(() => viewCounts(taskStore.items, today.value).overdue)
const doneCount = computed(() => taskStore.items.filter(t => t.doneAt && localDay(new Date(t.doneAt)) === today.value).length)
const total = computed(() => doneCount.value + todays.value.filter(t => !t.doneAt).length)
const percent = computed(() => (total.value ? Math.round((doneCount.value / total.value) * 100) : 0))
const nextUp = computed(() => taskStore.items.filter(t => isUpcoming(t, today.value)).sort((a, b) => (firstDate(a) < firstDate(b) ? -1 : firstDate(a) > firstDate(b) ? 1 : compareTasks(a, b)))[0])

function open(id) {
  taskStore.focusId = id
  emit('navigate', 'tasks')
}
</script>

<template>
  <section class="ov-card tasks-card" aria-labelledby="ov-tasks-title">
    <div class="ov-card-head">
      <h2 id="ov-tasks-title" class="ov-card-title">
        <IconChecklist :size="17" aria-hidden="true" />
        今日待办
      </h2>
      <div class="ov-card-actions">
        <el-button text type="primary" @click="emit('navigate', 'tasks')">查看全部 →</el-button>
      </div>
    </div>

    <div v-if="total" class="tasks-card-progress">
      <p>
        <strong>{{ doneCount }}</strong><span>/ {{ total }} 已完成</span>
        <em v-if="overdue" class="tasks-card-overdue">{{ overdue }} 项逾期</em>
      </p>
      <div class="tasks-card-bar" role="progressbar" aria-label="今日完成进度" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100">
        <i :style="{ width: percent + '%' }" />
      </div>
    </div>

    <p v-if="taskStore.outdated" class="tasks-feedback is-warning" role="alert">{{ OUTDATED }}</p>
    <TaskQuickAdd v-else compact :defaults="{ plannedOn: today }" placeholder="今天要做什么？回车添加" />

    <div v-if="taskStore.error" class="ov-empty" role="alert">
      <span>{{ taskStore.error }}</span>
      <el-button text type="primary" @click="loadTasks(true)">重试</el-button>
    </div>
    <p v-else-if="!taskStore.loaded" class="ov-empty" role="status">正在读取…</p>
    <template v-else-if="visible.length">
      <TransitionGroup tag="div" name="task-row" class="tasks-list tasks-card-list">
        <TaskItem v-for="task in visible" :key="task.id" :task="task" :today="today" compact in-today @open="open" />
      </TransitionGroup>
      <button v-if="hidden > 0" type="button" class="tasks-card-more" @click="emit('navigate', 'tasks')">还有 {{ hidden }} 项 →</button>
    </template>
    <div v-else class="ov-empty tasks-card-empty">
      <strong>{{ doneCount ? '今天的事都做完了' : '今天没有安排' }}</strong>
      <button v-if="nextUp" type="button" class="tasks-card-next" @click="open(nextUp.id)">下一项：{{ dayLabel(firstDate(nextUp), today) }} · {{ nextUp.title }}</button>
      <span v-else>想到什么，就在上面记下来。</span>
    </div>
    <TaskToast />
  </section>
</template>
