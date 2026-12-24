<script setup>
import { ref } from 'vue'
import SettingsDialog from './settings/SettingsDialog.vue'
import { ElMessage, ElTooltip } from 'element-plus'
import AppDialog from './AppDialog.vue'
import { themes, currentTheme as selected, setTheme } from '../state/theme.js'
import { IconLayoutSidebarLeftCollapse, IconLayoutSidebarLeftExpand, IconLockOpen } from '@tabler/icons-vue'
import { vault, lock } from '../state/vault.js'
defineProps({
  menuCollapsed: Boolean,
  domains: { type: Array, default: () => [] },
  activeDomainId: { type: String, default: '' },
})
defineEmits(['toggle-menu', 'select-domain'])

const themeOpen = ref(false), settingsOpen = ref(false)
function choose(id) { try { setTheme(id) } catch { ElMessage.error('主题已切换，但无法保存，请检查浏览器存储权限') } }
function openSettings() { settingsOpen.value = true }
</script>

<template>
  <div class="workspace-header" aria-label="工作台工具栏" data-tauri-drag-region="deep">
    <div class="header-leading">
      <button class="header-icon-button menu-toggle-icon" :aria-label="menuCollapsed?'展开菜单':'收起菜单'" :aria-expanded="!menuCollapsed" aria-controls="workspace-menu" @click="$emit('toggle-menu')">
        <component :is="menuCollapsed?IconLayoutSidebarLeftExpand:IconLayoutSidebarLeftCollapse" :size="19"/>
      </button>
    </div>

    <nav class="header-top-nav" aria-label="一级导航">
      <button
        v-for="domain in domains"
        :key="domain.id"
        type="button"
        class="header-nav-item"
        :class="{ 'is-active': domain.id === activeDomainId }"
        :aria-current="domain.id === activeDomainId ? 'page' : undefined"
        @click="$emit('select-domain', domain)"
      >
        <svg class="header-nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="domain.icon" /></svg>
        <span>{{ domain.title }}</span>
      </button>
    </nav>

    <div class="workspace-header-actions">
      <ElTooltip v-if="vault.unlocked" content="密码已解锁，点击锁定" placement="bottom" :show-after="200"><button class="header-icon-button is-unlocked" aria-label="锁定密码" @click="lock()"><IconLockOpen :size="18"/></button></ElTooltip>
      <ElTooltip content="切换主题" placement="bottom" :show-after="200" :disabled="themeOpen"><button class="header-icon-button" aria-label="切换主题" @click="themeOpen=true"><svg viewBox="0 0 24 24" aria-hidden="true"><path :d="themes.find(t=>t.id===selected).icon" /></svg></button></ElTooltip>
      <ElTooltip content="设置" placement="bottom" :show-after="200" :disabled="settingsOpen"><button class="header-icon-button" aria-label="设置" @click="openSettings"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 3-1 3-3 1 1 3-2 2 2 2-1 3 3 1 1 3h6l1-3 3-1-1-3 2-2-2-2 1-3-3-1-1-3Z"/><circle cx="12" cy="12" r="3"/></svg></button></ElTooltip>
    </div>
  </div>
  <AppDialog v-model="themeOpen" title="让工作台，成为你的颜色" :description="`${themes.length} 套配色，即点即换。下次打开依然保留。`" :width="860">
    <div class="theme-options" role="group" aria-label="主题配色">
      <AppCard tag="button" v-for="t in themes" :key="t.id" class="theme-option" :data-theme="t.id" :class="{selected:selected===t.id}" :aria-pressed="selected===t.id" @click="choose(t.id)">
        <div class="theme-preview" aria-hidden="true"><div class="preview-sidebar"><svg viewBox="0 0 24 24"><path :d="t.icon"/></svg><i/><i/><i/></div><div class="preview-content"><span/><div><i/><i/><i/></div><b/></div><span class="theme-check" v-if="selected===t.id">✓</span></div>
        <div class="theme-option-label"><strong>{{t.name}}</strong><span class="theme-swatches" aria-hidden="true"><i class="swatch-accent"/><i class="swatch-soft"/><i class="swatch-page"/></span></div><small :title="t.note">{{t.note}}</small>
      </AppCard>
    </div>
    <template #footer><el-button type="primary" @click="themeOpen=false">完成</el-button></template>
  </AppDialog>
  <SettingsDialog v-model="settingsOpen" />
</template>
