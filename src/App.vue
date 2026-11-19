<script setup>
import { ref, nextTick, watch, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { useRoute, useRouter } from 'vue-router'
import { ElSubMenu } from 'element-plus'
import WorkspaceHeader from './components/WorkspaceHeader.vue'
import MusicMiniPlayer from './components/MusicMiniPlayer.vue'
import CommandPalette from './components/CommandPalette.vue'
import { initMusic } from './state/music.js'
import './page-styles.js'
import './css/music.css'
import { branding } from './state/branding.js'
import { vault, loadVault } from './state/vault.js'
import { jump } from './state/ui.js'
import { startClientSettingsSync } from './state/client-settings.js'
import { startReminders } from './state/reminders.js'
import { records, loadRecords } from './state/records.js'
import { routeTitle } from './router.js'
import { navTree, navIcons } from './nav.js'
const route = useRoute(), router = useRouter()
const go = name => router.push({ name })
// 从全局搜索跳转时，这几个页面要重新挂载才会读取 URL 里的定位参数
const remountOnJump = ['notes', 'library', 'bookshelf']
const pageKey = current => remountOnJump.includes(current.name) ? current.name + jump.value : undefined
const menuCollapsed = ref(false), sidebar = ref(null), content = ref(null)
async function toggleMenu(){
  const nodes=[sidebar.value,content.value], before=nodes.map(el=>el.getBoundingClientRect())
  menuCollapsed.value=!menuCollapsed.value
  await nextTick()
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return
  const style=getComputedStyle(document.documentElement)
  nodes.forEach((el,i)=>{const after=el.getBoundingClientRect();el.animate([{transform:`translateX(${before[i].x-after.x}px) scaleX(${before[i].width/after.width})`},{transform:'none'}],{duration:parseFloat(style.getPropertyValue('--duration')),easing:style.getPropertyValue('--ease').trim()})})
}
// 信息管理的记录给总览、日历和续费提醒用；主密码变化后重新读取（密文会变）
watch(()=>vault.meta,(next,prev)=>{if(next!==prev&&prev!==undefined)loadRecords()})
// 桌面端：用户在「存储为」里选好位置、保存完成后由桌面壳通知，这里弹提示（浏览器里由浏览器自己显示下载）
function onDesktopDownload(event){const {success,name,folder}=event.detail||{};const where=String(folder||'').split(/[\\/]/).filter(Boolean).pop();if(success)ElMessage.success(name?`已保存${where?`到「${where}」`:''}：${name}`:'已保存');else ElMessage.error(name?`下载失败：${name}`:'下载失败，请重试')}
if(window.__WORKBENCH_DESKTOP__)window.addEventListener('workbench-download',onDesktopDownload)
onMounted(() => { loadRecords(); initMusic(); loadVault().catch(()=>{}); startClientSettingsSync(); startReminders({ getEntries: () => records.loaded ? records.items : null, navigate: (name, query) => router.push({ name, query }) }) })
</script>
<template>
  <div class="shell">
    <!-- data-tauri-drag-region：桌面端 macOS 没有标题栏，按住侧栏顶部、侧栏空白处和顶部工具栏可以拖动窗口（浏览器里没有作用） -->
    <aside ref="sidebar" :class="{'is-collapsed':menuCollapsed}" data-tauri-drag-region>
      <div class="sidebar-brand-row" data-tauri-drag-region="deep">
      <div class="brand"><span class="brand-mark"><img v-if="branding.logo" :src="branding.logo" alt=""/><svg v-else viewBox="0 0 24 24"><path d="M12 2v20M2 12h20M5 5l14 14M19 5 5 19"/></svg></span><div><strong>{{branding.name}}</strong></div></div></div>
      <nav id="workspace-menu" class="workspace-nav"><el-menu :default-active="route.name" :default-openeds="['personal-space']" :collapse="menuCollapsed" :collapse-transition="false" @select="go">
        <template v-for="item in navTree" :key="item.id||item.name">
          <ElSubMenu v-if="item.children" :index="item.id" class="archives-menu"><template #title><svg class="nav-icon" viewBox="0 0 24 24"><path :d="item.icon"/></svg><span>{{item.title}}</span></template>
            <el-menu-item v-for="name in item.children" :key="name" :index="name" :aria-label="routeTitle(name)"><svg class="nav-icon" viewBox="0 0 24 24"><path :d="navIcons[name]"/></svg><template #title><template v-if="item.id==='toolbox'">{{routeTitle(name)}}</template><span v-else>{{routeTitle(name)}}</span></template></el-menu-item>
          </ElSubMenu>
          <el-menu-item v-else :index="item.name" :aria-label="routeTitle(item.name)"><svg class="nav-icon" viewBox="0 0 24 24"><path :d="navIcons[item.name]"/></svg><template #title><span>{{routeTitle(item.name)}}</span></template></el-menu-item>
        </template>
      </el-menu></nav>
      <div class="aside-bottom"><span class="status-dot"></span>本地工作空间<small>所有资料保存在这台设备</small></div>
    </aside>
    <div ref="content" class="workspace-content">
      <WorkspaceHeader :menu-collapsed="menuCollapsed" @toggle-menu="toggleMenu" />
    <main>
      <router-view v-slot="{ Component, route: current }">
        <component :is="Component" :key="pageKey(current)" v-on="current.name==='overview'?{navigate:go}:{}" />
      </router-view>
    </main>
    <MusicMiniPlayer />
    <CommandPalette />
    </div>
  </div>
</template>




