<script setup>
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { IconLayoutDashboard } from '@tabler/icons-vue'
import WeatherCard from '../components/WeatherCard.vue'
import DateTimeCard from '../components/DateTimeCard.vue'
import BookmarkBar from '../components/BookmarkBar.vue'
import AppCard from '../components/AppCard.vue'
import TasksWidget from '../components/TasksWidget.vue'
import CountdownCard from '../components/CountdownCard.vue'
import FeedCard from '../components/FeedCard.vue'
import NotesCard from '../components/overview/NotesCard.vue'
import KnowledgeCard from '../components/overview/KnowledgeCard.vue'
import ToolsCard from '../components/overview/ToolsCard.vue'
import ArchiveHubCard from '../components/overview/ArchiveHubCard.vue'
import MediaMetricsCard from '../components/overview/MediaMetricsCard.vue'
import FinanceCard from '../components/overview/FinanceCard.vue'
import LayoutEditor from '../components/overview/LayoutEditor.vue'
import WebSearchCard from '../components/WebSearchCard.vue'
import HabitsCard from '../components/HabitsCard.vue'
import SnippetsCard from '../components/SnippetsCard.vue'
import { overviewLayout } from '../state/overview-layout.js'
import '../css/overview-fixed.css'
import '../css/overview-modern.css'

// 总览：顶部固定天气与书签，下面的卡片按「自定义总览」里的布局排列。
const emit = defineEmits(['navigate'])
const router = useRouter()
const editing = ref(false)
// 内容不多的小卡片：总览变成单列时两两并排，避免拉得太宽
const COMPACT = new Set(['countdown', 'snippets', 'habits', 'tools', 'media', 'finance'])
const cards = { websearch: WebSearchCard, habits: HabitsCard, snippets: SnippetsCard, tasks: TasksWidget, notes: NotesCard, feed: FeedCard, countdown: CountdownCard, knowledge: KnowledgeCard, tools: ToolsCard, hub: ArchiveHubCard, media: MediaMetricsCard, finance: FinanceCard }

function navigate(name, query) {
  if (query) router.push({ name, query })
  else emit('navigate', name)
}
</script>

<template>
  <div class="overview-modern">
    <div class="overview-top-row">
      <AppCard class="overview-widgets overview-fixed-weather">
        <WeatherCard />
        <DateTimeCard />
      </AppCard>
      <div class="overview-fixed-bookmarks">
        <BookmarkBar />
      </div>
    </div>

    <div v-if="overviewLayout.strip.length" class="ov-strip">
      <component :is="cards[id]" v-for="id in overviewLayout.strip" :key="id" @navigate="navigate" />
    </div>
    <div v-if="overviewLayout.left.length || overviewLayout.right.length" class="ov-main-grid" :class="{ 'is-single': !overviewLayout.left.length || !overviewLayout.right.length }">
      <div v-for="column in ['left', 'right']" v-show="overviewLayout[column].length" :key="column" class="ov-col">
        <component :is="cards[id]" v-for="id in overviewLayout[column]" :key="id" :class="{ 'ov-compact': COMPACT.has(id) }" @navigate="navigate" />
      </div>
    </div>
    <component :is="cards[id]" v-for="id in overviewLayout.bottom" :key="id" @navigate="navigate" />

    <div class="ov-layout-bar">
      <el-button text @click="editing = true"><IconLayoutDashboard :size="15" aria-hidden="true" />自定义总览</el-button>
    </div>
    <LayoutEditor v-model="editing" />
  </div>
</template>
