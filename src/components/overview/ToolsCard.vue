<script setup>
import { IconVideo, IconRefresh, IconPhoto, IconDice } from '@tabler/icons-vue'
const emit = defineEmits(['navigate'])
// 常用工具
const quickTools = [
  { id: 'parse', name: '自媒体解析', desc: '解析公开作品链接', icon: IconVideo },
  { id: 'file-tools', name: '文件转换', desc: '文档、表格、音视频格式', icon: IconRefresh },
  { id: 'image-tools', name: '图片处理', desc: '批量压缩、缩放与转格式', icon: IconPhoto },
  { id: 'food', name: '今天吃什么', desc: '随机决定下一顿', icon: IconDice },
]
</script>

<template>
  <section class="ov-card" aria-labelledby="ov-tools-title">
          <div class="ov-card-head">
            <h2 id="ov-tools-title" class="ov-card-title">常用工具</h2>
          </div>
          <div class="ov-tools-grid">
            <button v-for="tool in quickTools" :key="tool.id" type="button" class="ov-tool-btn" @click="emit('navigate', tool.id)">
              <span class="ov-tool-icon"><component :is="tool.icon" :size="18" aria-hidden="true" /></span>
              <span class="ov-tool-texts">
                <span class="ov-tool-name">{{ tool.name }}</span>
                <span class="ov-tool-desc">{{ tool.desc }}</span>
              </span>
            </button>
          </div>
        </section>
</template>
