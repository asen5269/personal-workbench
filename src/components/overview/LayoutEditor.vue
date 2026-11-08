<script setup>
import { ref, watch, nextTick, onBeforeUnmount } from 'vue'
import Sortable from 'sortablejs'
import { IconGripVertical, IconArrowUp, IconArrowDown } from '@tabler/icons-vue'
import AppDialog from '../AppDialog.vue'
import { overviewLayout, OVERVIEW_CARDS, COLUMNS, moveCard, resetLayout } from '../../state/overview-layout.js'

// 自定义总览：拖动卡片到不同的列，或用每行的按钮移动、选择位置（键盘也能用）。
const props = defineProps({ modelValue: Boolean })
const emit = defineEmits(['update:modelValue'])
const lists = ref({}), sortables = []
const nameOf = id => OVERVIEW_CARDS.find(c => c.id === id)?.name || id

watch(() => props.modelValue, async open => {
  sortables.splice(0).forEach(s => s.destroy())
  if (!open) return
  await nextTick()
  for (const { id: column } of COLUMNS) {
    const el = lists.value[column]
    if (!el) continue
    sortables.push(Sortable.create(el, {
      group: 'overview-layout', handle: '.layout-grip', animation: 160, dataIdAttr: 'data-id', ghostClass: 'is-ghost',
      onEnd(event) {
        const { from, to, oldIndex, newIndex, item } = event
        // 先把 DOM 还原，再改数据，让 Vue 自己重新渲染
        item.remove()
        from.insertBefore(item, from.children[oldIndex] || null)
        if (from === to && oldIndex === newIndex) return
        moveCard(item.dataset.id, to.dataset.column, newIndex)
      },
    }))
  }
}, { flush: 'post' })
onBeforeUnmount(() => sortables.forEach(s => s.destroy()))

function step(column, index, delta) {
  const id = overviewLayout[column][index]
  moveCard(id, column, index + delta)
}
</script>

<template>
  <AppDialog :model-value="modelValue" title="自定义总览" description="拖动卡片调整顺序和位置，或用每行右侧的按钮。小卡片区一行放多张，适合内容不多的卡片；天气与书签栏固定在顶部。" :width="720" @update:model-value="emit('update:modelValue', $event)">
    <div class="layout-editor">
      <section v-for="column in COLUMNS" :key="column.id" class="layout-column" :class="'is-' + column.id">
        <h3>{{ column.name }}<small>{{ overviewLayout[column.id].length }}</small></h3>
        <ul :ref="el => (lists[column.id] = el)" :data-column="column.id" class="layout-list" :aria-label="column.name">
          <li v-for="(id, index) in overviewLayout[column.id]" :key="id" :data-id="id" class="layout-item">
            <span class="layout-grip" aria-hidden="true"><IconGripVertical :size="16" /></span>
            <span class="layout-name">{{ nameOf(id) }}</span>
            <span class="layout-controls">
              <el-button text size="small" :disabled="index === 0" :aria-label="'上移 ' + nameOf(id)" @click="step(column.id, index, -1)"><IconArrowUp :size="14" /></el-button>
              <el-button text size="small" :disabled="index === overviewLayout[column.id].length - 1" :aria-label="'下移 ' + nameOf(id)" @click="step(column.id, index, 1)"><IconArrowDown :size="14" /></el-button>
              <el-select :model-value="column.id" size="small" class="layout-select" :aria-label="nameOf(id) + ' 的位置'" @update:model-value="moveCard(id, $event)">
                <el-option v-for="c in COLUMNS" :key="c.id" :label="c.name" :value="c.id" />
              </el-select>
            </span>
          </li>
        </ul>
      </section>
    </div>
    <template #footer>
      <el-button text class="layout-reset" @click="resetLayout">恢复默认</el-button>
      <el-button type="primary" @click="emit('update:modelValue', false)">完成</el-button>
    </template>
  </AppDialog>
</template>
