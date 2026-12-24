<script setup>
// 画布区域分组框（Section / Group）：
// - 置于卡片底层（zIndex: -10），支持自由缩放、改标题、换主题底色
// - 选中多个卡片按 ⌘G 或由 Agent 一次铺入 ≥2 张卡片时自动套组，让大画布井井有条
import { inject } from 'vue'
import { NodeResizer } from '@vue-flow/node-resizer'
import { IconFolder, IconTrash } from '@tabler/icons-vue'
import CanvasNodeToolbar from './CanvasNodeToolbar.vue'
import { TEXT_COLORS } from '../../state/canvas.js'

defineOptions({ inheritAttrs: false })
const props = defineProps({ id: String, data: Object, selected: Boolean })
const canvas = inject('canvas')
const set = patch => canvas.patch(props.id, patch)
</script>

<template>
  <div class="canvas-group-frame" :data-color="data?.color || 'blue'" :class="{ 'is-selected': selected }">
    <NodeResizer :is-visible="selected" :min-width="260" :min-height="200" />
    <CanvasNodeToolbar :selected="selected">
      <div class="canvas-toolbar" role="toolbar" aria-label="分组框操作">
        <button
          v-for="[c, label] in TEXT_COLORS"
          :key="c || 'default'"
          type="button"
          class="canvas-color-dot"
          :data-color="c || 'default'"
          :class="{ active: (data?.color || '') === c }"
          :title="`分组颜色：${label}`"
          @click="set({ color: c })"
        />
        <button
          v-if="canvas.removeNode"
          type="button"
          class="is-danger"
          title="仅删除分组框（保留框内卡片）"
          @click="canvas.removeNode(id)"
        >
          <IconTrash :size="15" />解散分组
        </button>
      </div>
    </CanvasNodeToolbar>

    <div class="canvas-group-header">
      <IconFolder :size="14" class="canvas-group-icon" />
      <input
        data-bare
        class="canvas-group-title nodrag nopan"
        :value="data?.title || '未命名分组'"
        maxlength="60"
        placeholder="输入分组标题…"
        @input="set({ title: $event.target.value })"
      />
    </div>
  </div>
</template>
