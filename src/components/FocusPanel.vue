<script setup>
import { ref, computed, onMounted } from 'vue'
import { IconPlayerPlayFilled, IconPlayerPauseFilled, IconPlayerStopFilled, IconPlayerSkipForwardFilled, IconListCheck } from '@tabler/icons-vue'
import { focus, focusSettings, sessions, remaining, progress, clock, startFocus, pause, resume, stop, skip, setTask, dailyMinutes, loadSessions } from '../state/focus.js'
import { taskStore, loadTasks, useTaskClock } from '../state/tasks.js'
import { buildGroups, localDay } from '../utils/task-rules.js'

// 番茄钟面板：顶栏弹出层和总览卡片共用。
defineProps({ compact: Boolean })
const today = useTaskClock()
onMounted(() => { loadTasks(); if (!sessions.loaded) loadSessions() })

const options = computed(() => {
  const list = buildGroups('today', taskStore.items, today.value).flatMap(g => g.tasks).filter(t => !t.doneAt)
  if (focus.taskId && !list.some(t => t.id === focus.taskId)) list.unshift({ id: focus.taskId, title: focus.title })
  return list
})
const taskId = computed({ get: () => focus.taskId || '', set: id => setTask(options.value.find(t => t.id === id) || null) })
const week = computed(() => dailyMinutes(sessions.items, today.value))
const todayStat = computed(() => week.value[week.value.length - 1])
const max = computed(() => Math.max(25, ...week.value.map(d => d.minutes)))
const label = computed(() => (focus.phase === 'break' ? '休息中' : focus.phase === 'focus' ? (focus.running ? '专注中' : '已暂停') : '准备专注'))
const dayName = day => (day === today.value ? '今' : '日一二三四五六'[new Date(day + 'T00:00:00').getDay()])
const durations = [15, 25, 45, 60]
const ring = computed(() => 2 * Math.PI * 52)
// 卡片很窄时（总览小卡片区）任务选择框默认收起，点「关联任务」才展开
const pickTask = ref(false)
</script>

<template>
  <div class="focus-panel" :class="['is-' + focus.phase, { compact }]">
    <div class="focus-main">
      <div class="focus-ring" role="timer" :aria-label="label + ' ' + clock(remaining)">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle cx="60" cy="60" r="52" class="focus-ring-track" />
          <circle cx="60" cy="60" r="52" class="focus-ring-value" :stroke-dasharray="ring" :stroke-dashoffset="ring * (1 - progress)" />
        </svg>
        <span class="focus-time">{{ clock(remaining) }}</span>
        <span class="focus-label">{{ label }}</span>
      </div>
      <div class="focus-side">
        <el-select v-model="taskId" class="focus-task" :class="{ 'is-open': pickTask || focus.taskId }" clearable filterable placeholder="专注于哪件事？（可不选）" size="default" :disabled="focus.phase === 'break'" aria-label="专注的任务">
          <el-option v-for="t in options" :key="t.id" :label="t.title" :value="t.id" />
        </el-select>
        <div v-if="focus.phase === 'idle'" class="focus-durations" role="group" aria-label="专注时长">
          <button v-for="m in durations" :key="m" type="button" :class="{ selected: focusSettings.focus === m }" :aria-pressed="focusSettings.focus === m" @click="focusSettings.focus = m">{{ m }} 分钟</button>
        </div>
        <div class="focus-controls">
          <el-button v-if="focus.phase === 'idle'" type="primary" @click="startFocus()"><IconPlayerPlayFilled :size="14" />开始专注</el-button>
          <template v-else>
            <el-button v-if="focus.running" type="primary" @click="pause"><IconPlayerPauseFilled :size="14" />暂停</el-button>
            <el-button v-else type="primary" @click="resume"><IconPlayerPlayFilled :size="14" />继续</el-button>
            <el-button :aria-label="focus.phase === 'break' ? '跳过休息' : '提前结束并记录'" @click="skip"><IconPlayerSkipForwardFilled :size="14" />{{ focus.phase === 'break' ? '跳过休息' : '完成' }}</el-button>
            <el-button text aria-label="放弃本轮" @click="stop"><IconPlayerStopFilled :size="14" /></el-button>
          </template>
          <el-button v-if="focus.phase !== 'break' && !focus.taskId" text class="focus-task-toggle" :aria-pressed="pickTask" aria-label="关联任务" title="关联任务" @click="pickTask = !pickTask"><IconListCheck :size="16" /></el-button>
        </div>
      </div>
    </div>
    <div class="focus-stats">
      <p>今天专注 <strong>{{ todayStat.count }}</strong> 次，共 <strong>{{ todayStat.minutes }}</strong> 分钟</p>
      <div class="focus-week" role="img" :aria-label="'最近 7 天专注分钟：' + week.map(d => d.minutes).join('、')">
        <span v-for="d in week" :key="d.day" class="focus-week-day" :title="`${d.day}：${d.minutes} 分钟，${d.count} 次`">
          <span class="focus-week-bar"><i :style="{ transform: `scaleY(${d.minutes / max})` }" /></span>
          <small>{{ dayName(d.day) }}</small>
        </span>
      </div>
    </div>
  </div>
</template>
