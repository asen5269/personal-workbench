<script setup>
import { ref, computed, nextTick, watch, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { useRoute, useRouter } from 'vue-router'
import WorkspaceHeader from './components/WorkspaceHeader.vue'
import './page-styles.js'
import { branding } from './state/branding.js'
import { vault, loadVault } from './state/vault.js'
import { startClientSettingsSync } from './state/client-settings.js'
import { startReminders } from './state/reminders.js'
import { records, loadRecords } from './state/records.js'
import { routeTitle } from './router.js'
import { topNavDomains, domainForRoute, navIcons } from './nav.js'

const route = useRoute(), router = useRouter()
const go = name => router.push({ name })

const activeNav = computed(() => route.meta.nav || route.name)
const activeDomain = computed(() => domainForRoute(activeNav.value))
const sidebarItems = computed(() =>
  activeDomain.value?.children?.length
    ? activeDomain.value.children
    : activeDomain.value?.route
      ? [activeDomain.value.route]
      : [],
)

// 记住每个多页域上次访问的子页面，顶部切回来时无缝回到原处
const lastRouteByDomain = {}
watch(activeNav, name => {
  const domain = domainForRoute(name)
  if (domain?.children?.includes(name)) lastRouteByDomain[domain.id] = name
}, { immediate: true })

function selectDomain(domain) {
  if (domain.route) {
    go(domain.route)
  } else {
    go(lastRouteByDomain[domain.id] || domain.defaultRoute || domain.children[0])
  }
}

const menuCollapsed = ref(false), sidebar = ref(null), content = ref(null)
async function toggleMenu() {
  if (!sidebar.value || !content.value) { menuCollapsed.value = !menuCollapsed.value; return }
  const nodes = [sidebar.value, content.value], before = nodes.map(el => el.getBoundingClientRect())
  menuCollapsed.value = !menuCollapsed.value
  await nextTick()
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const style = getComputedStyle(document.documentElement)
  nodes.forEach((el, i) => {
    const after = el.getBoundingClientRect()
    el.animate(
      [{ transform: `translateX(${before[i].x - after.x}px) scaleX(${before[i].width / after.width})` }, { transform: 'none' }],
      { duration: parseFloat(style.getPropertyValue('--duration')), easing: style.getPropertyValue('--ease').trim() },
    )
  })
}

watch(() => vault.meta, (next, prev) => { if (next !== prev && prev !== undefined) loadRecords() })

function onDesktopDownload(event) {
  const { success, name, folder } = event.detail || {}
  const where = String(folder || '').split(/[\\/]/).filter(Boolean).pop()
  if (success) ElMessage.success(name ? `已保存${where ? `到「${where}」` : ''}：${name}` : '已保存')
  else ElMessage.error(name ? `下载失败：${name}` : '下载失败，请重试')
}
if (window.__WORKBENCH_DESKTOP__) window.addEventListener('workbench-download', onDesktopDownload)

onMounted(() => {
  loadRecords()
  loadVault().catch(() => {})
  startClientSettingsSync()
  startReminders({ getEntries: () => records.loaded ? records.items : null, navigate: (name, query) => router.push({ name, query }) })
})
</script>

<template>
  <div class="shell">
    <!-- 始终保留左侧栏，保证各页面骨架与 macOS 顶部按钮位置一致 -->
    <aside ref="sidebar" :class="{ 'is-collapsed': menuCollapsed }" data-tauri-drag-region>
      <div class="sidebar-brand-row" data-tauri-drag-region="deep">
        <div class="brand">
          <span class="brand-mark">
            <img v-if="branding.logo" :src="branding.logo" alt="" />
            <svg v-else viewBox="0 0 24 24"><path d="M12 2v20M2 12h20M5 5l14 14M19 5 5 19" /></svg>
          </span>
          <div><strong>{{ branding.name }}</strong></div>
        </div>
      </div>

      <div v-if="!menuCollapsed" class="sidebar-domain-label">{{ activeDomain.title }}</div>

      <nav id="workspace-menu" class="workspace-nav">
        <el-menu :default-active="activeNav" :collapse="menuCollapsed" :collapse-transition="false" @select="go">
          <el-menu-item v-for="name in sidebarItems" :key="name" :index="name" :aria-label="routeTitle(name)">
            <svg class="nav-icon" viewBox="0 0 24 24"><path :d="navIcons[name]" /></svg>
            <template #title><span>{{ routeTitle(name) }}</span></template>
          </el-menu-item>
        </el-menu>
      </nav>
      <div class="aside-bottom"><span class="status-dot"></span>本地工作空间<small>所有资料保存在这台设备</small></div>
    </aside>

    <div ref="content" class="workspace-content">
      <WorkspaceHeader
        :menu-collapsed="menuCollapsed"
        :domains="topNavDomains"
        :active-domain-id="activeDomain.id"
        @toggle-menu="toggleMenu"
        @select-domain="selectDomain"
      />
      <main :class="{ 'is-canvas-main': route.name === 'canvas-editor' || route.name === 'agent-studio', 'is-media-main': activeDomain.id === 'media-master' || route.name === 'knowledge' }">
        <router-view v-slot="{ Component, route: current }">
          <component :is="Component" v-on="current.name === 'overview' ? { navigate: go } : {}" />
        </router-view>
      </main>
    </div>
  </div>
</template>
