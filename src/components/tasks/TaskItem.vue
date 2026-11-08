<script setup>
import { computed } from 'vue'
import { IconCheck, IconStar, IconStarFilled, IconRepeat, IconAlignLeft, IconListCheck, IconHash, IconFlag, IconCalendarEvent } from '@tabler/icons-vue'
import { dateBadges } from '../../utils/task-rules.js'
import { setDone, updateTask } from '../../state/tasks.js'

const props = defineProps({
  task: { type: Object, required: true },
  today: { type: String, required: true },
  compact: Boolean,
  selected: Boolean,
  showList: { type: Boolean, default: true },
  // 在「今天」语境里，「今天」二字是多余的，只保留时间
  inToday: Boolean,
})
defineEmits(['open'])

const done = computed(() => !!props.task.doneAt)
const badges = computed(() => dateBadges(props.task, props.today).flatMap(badge => {
  if (!props.inToday || badge.kind !== 'today' || props.task.plannedOn !== props.today) return [badge]
  return props.task.time ? [{ ...badge, text: props.task.time }] : []
}))
const steps = computed(() => {
  const list = props.task.checklist
  return list.length ? `${list.filter(s => s.done).length}/${list.length}` : ''
})
const hasMeta = computed(() => badges.value.length || props.task.repeat || steps.value || props.task.note || (props.showList && props.task.list))
</script>

<template>
  <div class="task-item" :class="{ done, selected, compact, important: task.important }">
    <button
      type="button"
      class="task-check"
      role="checkbox"
      :aria-checked="done"
      :aria-label="(done ? '标记为未完成：' : '完成：') + task.title"
      @click="setDone(task.id, !done)"
    >
      <IconCheck :size="12" :stroke-width="3" aria-hidden="true" />
    </button>
    <button type="button" class="task-body" :aria-label="'打开任务：' + task.title" @click="$emit('open', task.id)">
      <span class="task-title">{{ task.title }}</span>
      <span v-if="hasMeta" class="task-meta">
        <span v-for="badge in badges" :key="badge.kind + badge.text" class="task-badge" :class="'is-' + badge.kind">
          <IconFlag v-if="badge.kind === 'deadline' || badge.kind === 'overdue'" :size="12" aria-hidden="true" />
          <IconCalendarEvent v-else :size="12" aria-hidden="true" />{{ badge.text }}
        </span>
        <span v-if="task.repeat" class="task-badge" title="重复任务"><IconRepeat :size="12" aria-label="重复" /></span>
        <span v-if="steps" class="task-badge" title="步骤"><IconListCheck :size="12" aria-hidden="true" />{{ steps }}</span>
        <span v-if="task.note" class="task-badge" title="有备注"><IconAlignLeft :size="12" aria-label="有备注" /></span>
        <span v-if="showList && task.list" class="task-badge is-list"><IconHash :size="12" aria-hidden="true" />{{ task.list }}</span>
      </span>
    </button>
    <button
      type="button"
      class="task-star"
      :aria-pressed="task.important"
      :aria-label="(task.important ? '取消重要：' : '标为重要：') + task.title"
      @click="updateTask(task.id, { important: !task.important })"
    >
      <IconStarFilled v-if="task.important" :size="16" aria-hidden="true" />
      <IconStar v-else :size="16" aria-hidden="true" />
    </button>
  </div>
</template>
