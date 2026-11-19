<script setup>
import { computed } from 'vue'

// 快捷菜单的图标字形：iOS 风格的实心白色图形，画在 24×24 的格子里。
// 需要“镂空”的地方（对勾、笔记横线、播放三角……）用底板的深色（--to）填，这样不需要蒙版就有挖空的效果。
// calendar 是特例：像 iOS 日历一样显示今天是星期几和几号。
const props = defineProps({ name: { type: String, required: true }, size: { type: Number, default: 24 } })

const today = new Date()
const weekday = '周' + '日一二三四五六'[today.getDay()]
const day = today.getDate()
const calendarWeek = computed(() => ({ fontSize: props.size * 0.17 + 'px', marginTop: props.size * 0.02 + 'px' }))
const calendarDay = computed(() => ({ fontSize: props.size * 0.54 + 'px', marginTop: props.size * 0.01 + 'px' }))
</script>

<template>
  <span v-if="name === 'calendar'" class="glyph-calendar" :style="{ width: size + 'px', height: size + 'px' }" aria-hidden="true">
    <i :style="calendarWeek">{{ weekday }}</i><b :style="calendarDay">{{ day }}</b>
  </span>
  <svg v-else class="glyph" :width="size" :height="size" viewBox="0 0 24 24" aria-hidden="true">
    <!-- 工作台：四个小组件 -->
    <template v-if="name === 'overview'">
      <rect x="3.2" y="3.2" width="7.6" height="7.6" rx="2.3" />
      <rect x="13.2" y="3.2" width="7.6" height="7.6" rx="2.3" opacity=".72" />
      <rect x="3.2" y="13.2" width="7.6" height="7.6" rx="2.3" opacity=".72" />
      <rect x="13.2" y="13.2" width="7.6" height="7.6" rx="2.3" />
    </template>
    <!-- 待办：圆形加对勾 -->
    <template v-else-if="name === 'tasks'">
      <circle cx="12" cy="12" r="9" />
      <path class="cut-line" d="M7.9 12.3l2.9 2.9 5.4-5.8" stroke-width="2.3" />
    </template>
    <!-- 笔记：一页纸和横线 -->
    <template v-else-if="name === 'notes'">
      <rect x="4.6" y="2.8" width="14.8" height="18.4" rx="3.2" />
      <rect x="8" y="7.4" width="8" height="1.9" rx=".95" class="cut" opacity=".85" />
      <rect x="8" y="11.2" width="8" height="1.9" rx=".95" class="cut" opacity=".85" />
      <rect x="8" y="15" width="4.8" height="1.9" rx=".95" class="cut" opacity=".85" />
    </template>
    <!-- 资料库：文件夹 -->
    <template v-else-if="name === 'library'">
      <path d="M3 8.2A3.2 3.2 0 0 1 6.2 5h3c.6 0 1.2.3 1.6.8l.9 1.2H17.8A3.2 3.2 0 0 1 21 10.2v6.6a3.2 3.2 0 0 1-3.2 3.2H6.2A3.2 3.2 0 0 1 3 16.8z" />
      <path class="cut-line" d="M3 10.4h18" stroke-width="1.4" opacity=".28" />
    </template>
    <!-- 书架：翻开的书 -->
    <template v-else-if="name === 'bookshelf'">
      <path d="M11.2 6.3C9.6 5 7.2 4.4 4.4 4.7 3.6 4.8 3 5.5 3 6.3v10.9c0 .9.8 1.6 1.7 1.5 2.7-.3 4.8.2 6.5 1.5z" />
      <path d="M12.8 6.3c1.6-1.3 4-1.9 6.8-1.6.8.1 1.4.8 1.4 1.6v10.9c0 .9-.8 1.6-1.7 1.5-2.7-.3-4.8.2-6.5 1.5z" opacity=".78" />
    </template>
    <!-- 音乐：连音符 -->
    <template v-else-if="name === 'music'">
      <path d="M9 5.2c0-.6.5-1.1 1.1-1l8.4 1.5c.6.1 1 .6 1 1.2V16a3.1 3.1 0 1 1-1.9-2.8V8.2L10.9 7v10.2a3.1 3.1 0 1 1-1.9-2.8z" />
    </template>
    <!-- 自媒体解析：带播放键的屏幕 -->
    <template v-else-if="name === 'parse'">
      <rect x="2.8" y="5" width="18.4" height="14" rx="3.6" />
      <path d="M10.2 9.3v5.4l4.7-2.7z" class="cut" />
    </template>
    <!-- 稿子转写：闪光 -->
    <template v-else-if="name === 'rewrite'">
      <path d="M10 4.2l1.9 5.4 5.4 1.9-5.4 1.9-1.9 5.4-1.9-5.4-5.4-1.9 5.4-1.9z" />
      <path d="M18.2 2.8l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z" opacity=".85" />
      <circle cx="18.4" cy="17.6" r="1.5" opacity=".7" />
    </template>
    <!-- 图片生成：风景 -->
    <template v-else-if="name === 'image-studio'">
      <rect x="2.8" y="4.4" width="18.4" height="15.2" rx="3.6" />
      <circle cx="8.6" cy="9.4" r="1.9" class="cut" />
      <path d="M2.8 16.6l4.6-4.4c.7-.7 1.8-.7 2.5 0l3.2 3.1 1.9-1.8c.7-.7 1.8-.7 2.5 0l3.7 3.5V16c0 2-.5 3.6-3.6 3.6H6.4C3.3 19.6 2.8 18.6 2.8 16.6z" class="cut" opacity=".9" />
    </template>
    <!-- 视频生成：摄像机 -->
    <template v-else-if="name === 'video-studio'">
      <rect x="2.6" y="6.2" width="13.6" height="11.6" rx="3.4" />
      <path d="M17.6 10.4l3.2-2.2c.6-.4 1.4 0 1.4.8v6c0 .8-.8 1.2-1.4.8l-3.2-2.2z" opacity=".85" />
    </template>
    <!-- 发布中心：纸飞机 -->
    <template v-else-if="name === 'media-jobs'">
      <path d="M3.5 10.9l16.7-7.2c.9-.4 1.8.5 1.4 1.4l-7.4 16.6c-.4.9-1.7.8-2-.1l-1.8-5.2-5.2-1.8c-.9-.3-1-1.6-.1-1.9z" />
      <path class="cut-line" d="M10.7 14.3l9-9.4" stroke-width="1.6" />
    </template>
    <!-- 图片处理：调节滑块 -->
    <template v-else-if="name === 'image-tools'">
      <rect x="3" y="5.2" width="18" height="2.4" rx="1.2" opacity=".55" />
      <rect x="3" y="10.8" width="18" height="2.4" rx="1.2" opacity=".55" />
      <rect x="3" y="16.4" width="18" height="2.4" rx="1.2" opacity=".55" />
      <circle cx="8" cy="6.4" r="3" />
      <circle cx="16.5" cy="12" r="3" />
      <circle cx="10.5" cy="17.6" r="3" />
    </template>
    <!-- 文件转换：上下对调的箭头 -->
    <template v-else-if="name === 'file-tools'">
      <path d="M8.2 3.2l4 4.4H9.5V16H6.9V7.6H4.2z" />
      <path d="M15.8 20.8l-4-4.4h2.7V8h2.6v8.4h2.7z" opacity=".78" />
    </template>
    <!-- 信息管理：钥匙 -->
    <template v-else-if="name === 'info'">
      <path fill-rule="evenodd" d="M15.4 2.8a5.8 5.8 0 0 0-5.5 7.6L3.4 16.9v3.7h3.7v-1.9h1.9v-1.9h1.9l1.5-1.5a5.8 5.8 0 1 0 3-12.5zm1.3 3.1a1.9 1.9 0 1 1 0 3.8 1.9 1.9 0 0 1 0-3.8z" />
    </template>
    <!-- 速记：写字板和铅笔 -->
    <template v-else-if="name === 'capture'">
      <path d="M5.5 3.8h8.2l-2.4 2.4H6.4c-.5 0-.9.4-.9.9v10.9c0 .5.4.9.9.9h10.9c.5 0 .9-.4.9-.9v-4.9l2.4-2.4v7.3c0 1.9-1.4 3.3-3.3 3.3H5.9c-1.9 0-3.3-1.4-3.3-3.3V7.1c0-1.9 1.4-3.3 2.9-3.3z" opacity=".82" />
      <path d="M19.6 2.9c.8-.8 2-.8 2.8 0s.8 2 0 2.8l-8.1 8.1-3.7 1 1-3.7z" />
    </template>
    <!-- 其他：圆点 -->
    <circle v-else cx="12" cy="12" r="5" />
  </svg>
</template>

<style scoped>
.glyph { display: block; fill: currentColor; stroke: none; }
/* 镂空：用底板的颜色填，样式写在这里而不是属性里，免得被全局的 svg 样式盖掉 */
.glyph .cut { fill: var(--c); }
.glyph .cut-line { fill: none; stroke: var(--c); stroke-linecap: round; stroke-linejoin: round; }
.glyph-calendar { display: flex; flex-direction: column; align-items: center; justify-content: center; line-height: 1; }
.glyph-calendar i { font-style: normal; font-weight: 700; color: #ff3b30; letter-spacing: .02em; }
.glyph-calendar b { color: #1c1c1e; font-weight: 600; letter-spacing: -.02em; }
</style>
