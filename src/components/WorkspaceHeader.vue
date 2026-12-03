<script setup>
import { useRoute } from 'vue-router'
import { ref, reactive, watch, computed } from 'vue'
import BackupSettings from './settings/BackupSettings.vue'
import EngineSettings from './settings/EngineSettings.vue'
import VaultSettings from './settings/VaultSettings.vue'
import ReminderSettings from './settings/ReminderSettings.vue'
import IslandSettings from './settings/IslandSettings.vue'
import PetSettings from './settings/PetSettings.vue'
import WallpaperSettings from './settings/WallpaperSettings.vue'
import ModelSettings from './settings/ModelSettings.vue'
import { settingsRequest } from '../state/ui.js'
import { ElMessage, ElTooltip } from 'element-plus'
import AppDialog from './AppDialog.vue'
import { branding, DEFAULT_BRAND_LOGO } from '../state/branding.js'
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
const settingsTab=ref('basic'), modelFocus=ref(null), basic=reactive({name:'',logo:''}), basicError=ref(''), logoInput=ref(null)
const settingsDirection=ref('forward')
const settingsTabs=[['basic','基础配置'],['models','模型配置'],['wallpaper','壁纸'],['backup','数据备份'],['engines','转换引擎'],['vault','密码加密'],['reminders','提醒'],...(window.__WORKBENCH_DESKTOP__?[['island','灵动岛'],['pet','桌宠']]:[])]
const tabOrder=settingsTabs.map(t=>t[0]), formTabs=['basic']
function selectSettings(value){if(value===settingsTab.value)return;settingsDirection.value=tabOrder.indexOf(value)>tabOrder.indexOf(settingsTab.value)?'forward':'back';settingsTab.value=value}
// 从设置里点链接跳到别的页面时，顺手把设置收起来
const route = useRoute()
watch(()=>route.path,()=>{settingsOpen.value=false})
// 'api' 是旧名字，指向模型配置；focus 是要直接展开的那一行（chat / image / video）
watch(settingsRequest,request=>{if(request){openSettings();const tab=request.tab==='api'?'models':request.tab;settingsTab.value=tabOrder.includes(tab)?tab:'basic';modelFocus.value=request.focus?{kind:request.focus,at:request.at}:null}})
function uploadLogo(event){const file=event.target.files?.[0];event.target.value='';if(!file)return;basicError.value='';if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>2*1024*1024){basicError.value='请选择 2MB 以内的 PNG、JPG 或 WebP 图片';return}const reader=new FileReader();reader.onload=()=>{basic.logo=String(reader.result)};reader.onerror=()=>{basicError.value='图片读取失败'};reader.readAsDataURL(file)}
function saveBasic(){const name=basic.name.trim();if(!name){basicError.value='请填写工作台名称';return}try{localStorage.setItem('workbench-branding',JSON.stringify({name,logo:basic.logo}));Object.assign(branding,{name,logo:basic.logo});settingsOpen.value=false;ElMessage.success('基础配置已保存')}catch{basicError.value='保存失败，浏览器存储空间可能不足'}}
function choose(id) { try { setTheme(id) } catch { ElMessage.error('主题已切换，但无法保存，请检查浏览器存储权限') } }
function openSettings() { Object.assign(basic,branding);settingsTab.value='basic';modelFocus.value=null;basicError.value=''; settingsOpen.value=true }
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
  <AppDialog v-model="settingsOpen" title="设置" :width="700" class="workspace-settings-dialog">
    <div class="settings-layout"><nav class="settings-menu" aria-label="设置分类"><el-menu :default-active="settingsTab" @select="selectSettings"><el-menu-item v-for="t in settingsTabs" :key="t[0]" :index="t[0]">{{t[1]}}</el-menu-item></el-menu></nav>
    <div class="settings-viewport"><Transition :name="'settings-'+settingsDirection" mode="out-in"><section :key="settingsTab" class="settings-content">
    <el-form v-if="settingsTab==='basic'" label-position="top" @submit.prevent="saveBasic">
      <el-form-item label="工作台 Logo"><div class="settings-logo-row"><div class="settings-logo-preview"><img v-if="basic.logo" :src="basic.logo" alt="Logo 预览"/><span v-else>{{basic.name.trim().slice(0,1)||'磨'}}</span></div><div><el-button @click="logoInput.click()">上传图片</el-button><el-button v-if="basic.logo!==DEFAULT_BRAND_LOGO" text @click="basic.logo=DEFAULT_BRAND_LOGO">恢复默认</el-button><p class="config-hint">PNG、JPG、WebP，最大 2MB</p></div><input ref="logoInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="uploadLogo"/></div></el-form-item>
      <el-form-item label="工作台名称"><el-input v-model="basic.name" maxlength="16" show-word-limit placeholder="输入工作台名称"/></el-form-item><el-alert v-if="basicError" :title="basicError" type="error" :closable="false" show-icon/>
    </el-form>
    <BackupSettings v-else-if="settingsTab==='backup'"/><EngineSettings v-else-if="settingsTab==='engines'"/><VaultSettings v-else-if="settingsTab==='vault'"/><ReminderSettings v-else-if="settingsTab==='reminders'"/><IslandSettings v-else-if="settingsTab==='island'"/><PetSettings v-else-if="settingsTab==='pet'"/><WallpaperSettings v-else-if="settingsTab==='wallpaper'"/><ModelSettings v-else-if="settingsTab==='models'" :focus="modelFocus"/>
    </section></Transition></div></div>
    <template #footer><template v-if="formTabs.includes(settingsTab)"><el-button @click="settingsOpen=false">取消</el-button><el-button type="primary" @click="saveBasic">保存配置</el-button></template><el-button v-else type="primary" @click="settingsOpen=false">完成</el-button></template>
  </AppDialog>
</template>
