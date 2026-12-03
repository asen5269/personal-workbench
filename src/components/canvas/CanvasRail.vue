<script setup>
// 画布左侧的工具条：选择/抓手、添加卡片、素材、撤销重做、运行。
import { ElTooltip } from 'element-plus'
import { IconPointer, IconHandStop, IconTypography, IconPhoto, IconMovie, IconNotebook, IconPhotoSearch, IconArrowBackUp, IconArrowForwardUp, IconPlayerPlay } from '@tabler/icons-vue'

defineProps({ mode: String, canUndo: Boolean, canRedo: Boolean, selectedGenerators: Number })
defineEmits(['mode', 'add', 'assets', 'notes', 'undo', 'redo', 'run'])
const adds = [['text', '文本', IconTypography, 'T'], ['image', '图片', IconPhoto, 'I'], ['video', '视频', IconMovie, 'V']]
</script>
<template>
  <nav class="canvas-rail" aria-label="画布工具">
    <ElTooltip content="选择模式：拖动框选卡片" placement="right"><button type="button" :class="{ active: mode === 'select' }" :aria-pressed="mode === 'select'" aria-label="选择" @click="$emit('mode', 'select')"><IconPointer :size="19" /></button></ElTooltip>
    <ElTooltip content="抓手模式：平移视口（也可随时按住空格拖拽）" placement="right"><button type="button" :class="{ active: mode === 'hand' }" :aria-pressed="mode === 'hand'" aria-label="抓手" @click="$emit('mode', 'hand')"><IconHandStop :size="19" /></button></ElTooltip>
    <hr />
    <ElTooltip v-for="[type, label, icon, key] in adds" :key="type" :content="`添加${label}卡 ${key}`" placement="right"><button type="button" :aria-label="`添加${label}卡`" @click="$emit('add', type)"><component :is="icon" :size="19" /></button></ElTooltip>
    <ElTooltip content="添加笔记 N" placement="right"><button type="button" aria-label="添加笔记" @click="$emit('notes')"><IconNotebook :size="19" /></button></ElTooltip>
    <ElTooltip content="素材：用 AI 生成过的图片" placement="right"><button type="button" aria-label="从 AI 图片素材里选" @click="$emit('assets')"><IconPhotoSearch :size="19" /></button></ElTooltip>
    <hr />
    <ElTooltip content="撤销 ⌘Z" placement="right"><button type="button" aria-label="撤销" :disabled="!canUndo" @click="$emit('undo')"><IconArrowBackUp :size="19" /></button></ElTooltip>
    <ElTooltip content="重做 ⇧⌘Z" placement="right"><button type="button" aria-label="重做" :disabled="!canRedo" @click="$emit('redo')"><IconArrowForwardUp :size="19" /></button></ElTooltip>
    <hr />
    <ElTooltip :content="selectedGenerators ? `运行选中的 ${selectedGenerators} 个生成卡 ⌘↵` : '运行全部生成卡 ⌘↵'" placement="right"><button type="button" class="is-run" :aria-label="selectedGenerators ? '运行选中的生成卡' : '运行全部生成卡'" @click="$emit('run')"><IconPlayerPlay :size="19" /></button></ElTooltip>
  </nav>
</template>
