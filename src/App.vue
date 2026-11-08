<script setup>
import { ref, computed, onMounted, nextTick, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElSubMenu } from 'element-plus'
import OverviewPanel from './pages/OverviewPanel.vue'
import TasksPage from './pages/TasksPage.vue'
import CalendarPage from './pages/CalendarPage.vue'
import FileToolsPage from './pages/FileToolsPage.vue'
import TestVideoPage from './pages/TestVideoPage.vue'
import UniversalConvertPage from './pages/UniversalConvertPage.vue'
import ToolboxPage from './pages/ToolboxPage.vue'
import DailyNotes from './pages/DailyNotes.vue'
import LibraryPage from './pages/LibraryPage.vue'
import BookshelfPage from './pages/BookshelfPage.vue'
import InfoPage from './pages/InfoPage.vue'
import MediaParserPage from './pages/MediaParserPage.vue'
import WorkspaceHeader from './components/WorkspaceHeader.vue'
import MusicPage from './pages/MusicPage.vue'
import MusicMiniPlayer from './components/MusicMiniPlayer.vue'
import { initMusic } from './state/music.js'
import './css/music.css'
import { branding } from './state/branding.js'
import { vault, loadVault } from './state/vault.js'
import { jump } from './state/ui.js'
import CommandPalette from './components/CommandPalette.vue'
import { startClientSettingsSync } from './state/client-settings.js'
import { startReminders } from './state/reminders.js'
import { records, loadRecords } from './state/records.js'
const route=useRoute(), router=useRouter()
const tab=computed({get:()=>route.name,set:name=>router.push({name})})
const menuCollapsed=ref(false), sidebar=ref(null), content=ref(null)
async function toggleMenu(){
  const nodes=[sidebar.value,content.value], before=nodes.map(el=>el.getBoundingClientRect())
  menuCollapsed.value=!menuCollapsed.value
  await nextTick()
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return
  const style=getComputedStyle(document.documentElement)
  nodes.forEach((el,i)=>{const after=el.getBoundingClientRect();el.animate([{transform:`translateX(${before[i].x-after.x}px) scaleX(${before[i].width/after.width})`},{transform:'none'}],{duration:parseFloat(style.getPropertyValue('--duration')),easing:style.getPropertyValue('--ease').trim()})})
}
const tabs=[['overview','总览','M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z'],['parse','自媒体解析','M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2']]
tabs.push(['music','音乐','M9 18V5l12-2v13 M9 8l12-2 M9 18a3 3 0 1 1-3-3c2 0 3 1 3 3 M21 16a3 3 0 1 1-3-3c2 0 3 1 3 3'])
tabs.push(['notes','每日笔记','M5 3h14v18H5z M9 8h6 M9 12h6 M9 16h4'])
tabs.push(['library','资料库','M3 7h18v13H3z M3 7V4h6l3 3 M8 12h8 M8 16h5'])
tabs.push(['bookshelf','书架','M4 3h6v18H4z M14 3h6v18h-6z'])
tabs.push(['image-tools','图片处理','M4 4h16v16H4z M4 16l5-5 4 4 3-3 4 4 M8 8h.01'],['file-tools','文件转换','M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 17h5'])
tabs.push(['test-video','测试视频生成','M3 5h18v14H3z M10 9l5 3-5 3z'])
tabs.push(['food','今天吃什么？','M4 3v7h5V3 M6.5 10v11 M17 3v18 M17 3c-4 4-4 9 0 9'])
tabs.push(['calendar','日历','M4 5h16v15H4z M4 10h16 M8 3v4 M16 3v4 M8 14h2 M14 14h2 M8 17h2'])
tabs.push(['tasks','待办任务','M9 5h12 M9 12h12 M9 19h12 M3 5l1 1 2-2 M3 12l1 1 2-2 M3 19l1 1 2-2'])
tabs.push(['info','信息管理','M4 4h16v16H4z M8 9h8 M8 13h8 M8 17h5'])
// 信息管理的记录给总览、日历和续费提醒用；主密码变化后重新读取（密文会变）
watch(()=>vault.meta,(next,prev)=>{if(next!==prev&&prev!==undefined)loadRecords()})
onMounted(() => { loadRecords(); initMusic(); loadVault().catch(()=>{}); startClientSettingsSync(); startReminders({ getEntries: () => records.loaded ? records.items : null, navigate: (name, query) => router.push({ name, query }) }) })
</script>
<template>
  <div class="shell">
    <aside ref="sidebar" :class="{'is-collapsed':menuCollapsed}">
      <div class="sidebar-brand-row">
      <div class="brand"><span class="brand-mark"><img v-if="branding.logo" :src="branding.logo" alt=""/><svg v-else viewBox="0 0 24 24"><path d="M12 2v20M2 12h20M5 5l14 14M19 5 5 19"/></svg></span><div><strong>{{branding.name}}</strong></div></div></div>
      <nav id="workspace-menu" class="workspace-nav"><el-menu :default-active="tab" :default-openeds="['personal-space']" :collapse="menuCollapsed" :collapse-transition="false" @select="tab=$event">
        <template v-for="t in tabs" :key="t[0]">
          <ElSubMenu v-if="t[0]==='food'" index="toolbox" class="archives-menu"><template #title><svg class="nav-icon" viewBox="0 0 24 24"><path d="M4 7h16v14H4z M9 7V3h6v4 M4 12h16 M10 12v3h4v-3"/></svg><span>工具箱</span></template><el-menu-item v-for="child in tabs.filter(x=>['food','image-tools','file-tools','test-video'].includes(x[0]))" :key="child[0]" :index="child[0]"><svg class="nav-icon" viewBox="0 0 24 24"><path :d="child[2]"/></svg><template #title>{{child[1]}}</template></el-menu-item></ElSubMenu>
          <ElSubMenu v-else-if="t[0]==='music'" index="personal-space" class="archives-menu"><template #title><svg class="nav-icon" viewBox="0 0 24 24"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21v-2c0-4 3-6 8-6s8 2 8 6v2"/></svg><span>个人空间</span></template>
            <el-menu-item v-for="name in ['tasks','calendar','notes','info','music','bookshelf','library']" :key="name" :index="name" :aria-label="tabs.find(x=>x[0]===name)[1]"><svg class="nav-icon" viewBox="0 0 24 24"><path :d="tabs.find(x=>x[0]===name)[2]"/></svg><template #title><span>{{tabs.find(x=>x[0]===name)[1]}}</span></template></el-menu-item>
          </ElSubMenu>
          <el-menu-item v-else-if="!['tasks','calendar','info','notes','bookshelf','library','image-tools','file-tools','test-video'].includes(t[0])" :index="t[0]" :aria-label="t[1]"><svg class="nav-icon" viewBox="0 0 24 24"><path :d="t[2]"/></svg><template #title><span>{{t[1]}}</span></template></el-menu-item>
        </template>
      </el-menu></nav>
      <div class="aside-bottom"><span class="status-dot"></span>本地工作空间<small>所有资料保存在这台设备</small></div>
    </aside>
    <div ref="content" class="workspace-content">
      <WorkspaceHeader :menu-collapsed="menuCollapsed" @toggle-menu="toggleMenu" />
    <main>
      <ToolboxPage v-if="tab==='food'" :key="tab" :mode="tab"/><DailyNotes v-else-if="tab==='notes'" :key="'notes'+jump" />
      <OverviewPanel v-else-if="tab==='overview'" @navigate="tab=$event" />
      <TasksPage v-else-if="tab==='tasks'" />
      <CalendarPage v-else-if="tab==='calendar'" />
      <MusicPage v-else-if="tab==='music'" />
      <MediaParserPage v-else-if="tab==='parse'" />
      <FileToolsPage v-else-if="tab==='image-tools'" />
      <TestVideoPage v-else-if="tab==='test-video'" />
      <UniversalConvertPage v-else-if="tab==='file-tools'" />
      <LibraryPage v-else-if="tab==='library'" :key="'library'+jump" />
      <BookshelfPage v-else-if="tab==='bookshelf'" :key="'bookshelf'+jump" />
      <InfoPage v-else-if="tab==='info'" />
    </main>
    <MusicMiniPlayer />
    <CommandPalette />
    </div>
  </div>
</template>




