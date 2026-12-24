<script setup>
import { ref, computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import {
  IconAdjustmentsHorizontal, IconSparkles, IconPhoto, IconDatabaseExport,
  IconCpu, IconShieldLock, IconBell, IconLayoutDashboard, IconPaw,
  IconX, IconArrowsMaximize, IconArrowsMinimize, IconPlugConnected,
} from '@tabler/icons-vue'
import BasicSettings from './BasicSettings.vue'
import ModelSettings from './ModelSettings.vue'
import McpSettings from './McpSettings.vue'
import WallpaperSettings from './WallpaperSettings.vue'
import BackupSettings from './BackupSettings.vue'
import EngineSettings from './EngineSettings.vue'
import VaultSettings from './VaultSettings.vue'
import ReminderSettings from './ReminderSettings.vue'
import IslandSettings from './IslandSettings.vue'
import PetSettings from './PetSettings.vue'
import { settingsRequest } from '../../state/ui.js'

const open = defineModel({ type: Boolean, default: false })
const isDesktop = Boolean(window.__WORKBENCH_DESKTOP__)
const isFullscreen = ref(false)
const activeTab = ref('basic')
const modelFocus = ref(null)

const navGroups = [
  {
    label: '常规',
    items: [
      { id: 'basic', label: '基础配置', desc: '自定义工作台名称与品牌标识', icon: IconAdjustmentsHorizontal },
      { id: 'wallpaper', label: '壁纸', desc: '选择背景壁纸、遮罩强度与模糊效果', icon: IconPhoto },
      { id: 'reminders', label: '提醒', desc: '配置待办到点提醒、每日汇总与系统通知', icon: IconBell },
    ],
  },
  {
    label: 'AI 与引擎',
    items: [
      { id: 'models', label: '模型配置', desc: '管理语言、图片与视频模型接口，支持 OpenAI 协议与本地 MCP 桥接', icon: IconSparkles },
      { id: 'mcp', label: 'MCP 服务', desc: '接入外部 stdio / HTTP / SSE MCP Server（含 Google Flow 媒体桥接）', icon: IconPlugConnected },
      { id: 'engines', label: '转换引擎', desc: '管理文档、音视频与 PDF 离线转换引擎包', icon: IconCpu },
    ],
  },
  {
    label: '数据与安全',
    items: [
      { id: 'backup', label: '数据备份', desc: '导出与恢复工作台数据，查看本机自动备份记录', icon: IconDatabaseExport },
      { id: 'vault', label: '密码加密', desc: '使用主密码加密信息管理中的账号密码与密钥', icon: IconShieldLock },
    ],
  },
  ...(isDesktop
    ? [{
        label: '桌面端',
        items: [
          { id: 'island', label: '灵动岛', desc: '调整屏幕顶部灵动岛的外观、交互与快捷入口', icon: IconLayoutDashboard },
          { id: 'pet', label: '桌宠', desc: '设置桌面宠物的大小、走动行为与动作素材', icon: IconPaw },
        ],
      }]
    : []),
]

const allItems = navGroups.flatMap(g => g.items)
const tabIds = allItems.map(item => item.id)
const currentItem = computed(() => allItems.find(item => item.id === activeTab.value) || allItems[0])

function selectTab(id) {
  if (activeTab.value === id) return
  activeTab.value = id
}

watch(open, value => {
  if (!value) {
    isFullscreen.value = false
    modelFocus.value = null
  }
})

// 从设置里点链接跳到别的页面时，顺手把设置收起来
const route = useRoute()
watch(() => route.path, () => { open.value = false })

// 'api' 是旧名字，指向模型配置；focus 是要直接展开的那一类（chat / image / video）
watch(settingsRequest, request => {
  if (!request) return
  const tab = request.tab === 'api' ? 'models' : request.tab
  activeTab.value = tabIds.includes(tab) ? tab : 'basic'
  modelFocus.value = request.focus ? { kind: request.focus, at: request.at } : null
  open.value = true
})
</script>

<template>
  <el-dialog
    v-model="open"
    width="min(980px, 92vw)"
    :fullscreen="isFullscreen"
    :show-close="false"
    align-center
    append-to-body
    destroy-on-close
    :close-on-click-modal="false"
    class="workspace-settings-dialog"
    aria-label="设置"
  >
    <div class="stg-shell">
      <aside class="stg-sidebar" aria-label="设置分类">
        <div class="stg-sidebar-head">
          <h2>设置</h2>
        </div>
        <nav class="stg-nav">
          <div v-for="group in navGroups" :key="group.label" class="stg-nav-group">
            <div class="stg-nav-group-label">{{ group.label }}</div>
            <button
              v-for="item in group.items"
              :key="item.id"
              type="button"
              class="stg-nav-item"
              :class="{ 'is-active': activeTab === item.id }"
              :aria-current="activeTab === item.id ? 'page' : undefined"
              @click="selectTab(item.id)"
            >
              <component :is="item.icon" :size="17" class="stg-nav-icon" aria-hidden="true" />
              <span>{{ item.label }}</span>
            </button>
          </div>
        </nav>
      </aside>

      <div class="stg-main">
        <header class="stg-main-head">
          <div class="stg-main-heading">
            <h3>{{ currentItem.label }}</h3>
            <p>{{ currentItem.desc }}</p>
          </div>
          <div class="stg-main-actions">
            <button
              type="button"
              class="stg-icon-btn"
              :title="isFullscreen ? '还原窗口大小' : '最大化弹窗'"
              :aria-label="isFullscreen ? '还原窗口大小' : '最大化弹窗'"
              @click="isFullscreen = !isFullscreen"
            >
              <component :is="isFullscreen ? IconArrowsMinimize : IconArrowsMaximize" :size="15" />
            </button>
            <button
              type="button"
              class="stg-icon-btn is-close"
              title="关闭设置"
              aria-label="关闭设置"
              @click="open = false"
            >
              <IconX :size="16" />
            </button>
          </div>
        </header>

        <div class="stg-body">
          <section :key="activeTab" class="stg-pane">
            <BasicSettings v-if="activeTab === 'basic'" />
            <ModelSettings v-else-if="activeTab === 'models'" :focus="modelFocus" />
            <McpSettings v-else-if="activeTab === 'mcp'" />
            <WallpaperSettings v-else-if="activeTab === 'wallpaper'" />
            <BackupSettings v-else-if="activeTab === 'backup'" />
            <EngineSettings v-else-if="activeTab === 'engines'" />
            <VaultSettings v-else-if="activeTab === 'vault'" />
            <ReminderSettings v-else-if="activeTab === 'reminders'" />
            <IslandSettings v-else-if="activeTab === 'island'" />
            <PetSettings v-else-if="activeTab === 'pet'" />
          </section>
        </div>
      </div>
    </div>
  </el-dialog>
</template>
