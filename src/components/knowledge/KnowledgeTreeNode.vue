<script setup>
import { computed } from 'vue'
import { IconChevronRight, IconChevronDown, IconFolder, IconFolderOpen, IconFileText, IconFilePlus, IconPencil, IconTrash } from '@tabler/icons-vue'

defineOptions({ name: 'KnowledgeTreeNode' })

const props = defineProps({
  node: { type: Object, required: true },
  depth: { type: Number, default: 0 },
  activePath: { type: String, default: '' },
  expanded: { type: Object, required: true }, // Set<string>
})
const emit = defineEmits(['open', 'toggle', 'create-note', 'rename', 'delete'])

const isFolder = computed(() => props.node.type === 'folder')
const isOpen = computed(() => isFolder.value && props.expanded.has(props.node.path))
const isActive = computed(() => !isFolder.value && props.node.path === props.activePath)
</script>

<template>
  <div class="kb-tree-item">
    <div
      class="kb-tree-row"
      :class="{ 'is-active': isActive, 'is-folder': isFolder }"
      :style="{ paddingLeft: `${10 + depth * 14}px` }"
      @click="isFolder ? emit('toggle', node.path) : emit('open', node.path)"
    >
      <span class="kb-tree-caret">
        <component v-if="isFolder" :is="isOpen ? IconChevronDown : IconChevronRight" :size="13" />
      </span>
      <span class="kb-tree-icon">
        <component :is="isFolder ? (isOpen ? IconFolderOpen : IconFolder) : IconFileText" :size="15" />
      </span>
      <span class="kb-tree-label" :title="node.path">{{ isFolder ? node.name : node.title }}</span>
      <span class="kb-tree-ops" @click.stop>
        <button v-if="isFolder" type="button" title="在此新建笔记" @click="emit('create-note', node.path)"><IconFilePlus :size="13" /></button>
        <button type="button" title="重命名" @click="emit('rename', node)"><IconPencil :size="13" /></button>
        <button type="button" class="is-danger" title="删除" @click="emit('delete', node)"><IconTrash :size="13" /></button>
      </span>
    </div>

    <div v-if="isFolder && isOpen && node.children?.length" class="kb-tree-children">
      <KnowledgeTreeNode
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :depth="depth + 1"
        :active-path="activePath"
        :expanded="expanded"
        @open="emit('open', $event)"
        @toggle="emit('toggle', $event)"
        @create-note="emit('create-note', $event)"
        @rename="emit('rename', $event)"
        @delete="emit('delete', $event)"
      />
    </div>
  </div>
</template>

<style scoped>
.kb-tree-row {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding-right: 6px;
  border-radius: 7px;
  font-size: 13px;
  color: var(--color-ink-2);
  cursor: pointer;
  user-select: none;
  transition: background .12s, color .12s;
}
.kb-tree-row:hover { background: color-mix(in srgb, var(--color-accent-soft) 55%, transparent); color: var(--color-ink); }
.kb-tree-row.is-active { background: var(--color-accent-soft); color: var(--color-accent-strong); font-weight: 600; }
.kb-tree-caret { width: 14px; display: inline-flex; align-items: center; justify-content: center; flex: none; opacity: .7; }
.kb-tree-icon { display: inline-flex; align-items: center; flex: none; opacity: .82; }
.kb-tree-row.is-folder .kb-tree-icon { color: var(--color-accent); }
.kb-tree-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-tree-ops { display: none; align-items: center; gap: 2px; flex: none; }
.kb-tree-row:hover .kb-tree-ops { display: inline-flex; }
.kb-tree-ops button {
  display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; border: 0; border-radius: 5px;
  background: transparent; color: var(--color-muted); cursor: pointer;
}
.kb-tree-ops button:hover { background: var(--color-surface); color: var(--color-ink); }
.kb-tree-ops button.is-danger:hover { color: #dc2626; }
</style>
