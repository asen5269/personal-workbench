<script setup>
// 右键 / 双击空白处弹出的菜单。items: [{ key, label, icon?, hint?, danger?, disabled? } | 'sep']
import { onMounted, onBeforeUnmount, ref, nextTick, watch } from 'vue'

const props = defineProps({ x: Number, y: Number, items: Array })
const emit = defineEmits(['pick', 'close'])
const menu = ref(null)
const left = ref(props.x), top = ref(props.y)
let timer = 0
const close = () => emit('close')
const onKey = event => { if (event.key === 'Escape') close() }
// 右键按下（button === 2）由 contextmenu 负责更新菜单位置，不在这里抢先关闭
const onDown = event => { if (event.button === 2) return; if (!menu.value?.contains(event.target)) close() }

async function place() {
  left.value = props.x
  top.value = props.y
  await nextTick()
  // 靠近边缘时往回收，别让菜单被画布裁掉
  const parent = menu.value?.offsetParent?.getBoundingClientRect(), box = menu.value?.getBoundingClientRect()
  if (parent && box) {
    left.value = Math.max(8, Math.min(props.x, parent.width - box.width - 8))
    top.value = Math.max(8, Math.min(props.y, parent.height - box.height - 8))
  }
}

watch(() => [props.x, props.y, props.items], place)

onMounted(() => {
  document.addEventListener('keydown', onKey)
  // 延后注册 pointerdown 监听，避免当前触发菜单的那一次点击冒泡立刻把刚打开的菜单关掉
  timer = setTimeout(() => {
    document.addEventListener('pointerdown', onDown, true)
  }, 80)
  place()
})
onBeforeUnmount(() => {
  clearTimeout(timer)
  document.removeEventListener('keydown', onKey)
  document.removeEventListener('pointerdown', onDown, true)
})
</script>
<template>
  <ul ref="menu" class="canvas-menu" role="menu" :style="{ left: left + 'px', top: top + 'px' }" @contextmenu.prevent>
    <template v-for="(item, index) in items" :key="index">
      <li v-if="item === 'sep'" role="separator" />
      <li v-else role="none"><button type="button" role="menuitem" :class="{ 'is-danger': item.danger }" :disabled="item.disabled" @click="emit('pick', item.key)"><component :is="item.icon" v-if="item.icon" :size="16" /><span>{{ item.label }}</span><kbd v-if="item.hint">{{ item.hint }}</kbd></button></li>
    </template>
  </ul>
</template>
